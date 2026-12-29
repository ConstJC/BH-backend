import {
  assertAllowed,
  leaseIdFilter,
  type AllowedProperties,
} from '../common/helpers/property-access.helper';
import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  AuditAction,
  InvoiceLineType,
  InvoiceStatus,
  NotificationType,
  Prisma,
} from '../generated/prisma/client';
import { createAuditTrail } from '../common/helpers/audit.helper';
import type { PaginationMeta } from '../common/dto/pagination.dto';
import {
  add,
  lineAmount,
  money,
  subtract,
  ZERO,
} from '../common/money/money.util';
import {
  invoiceDueDate,
  periodContaining,
  startOfDay,
  todayInTimezone,
} from '../common/billing/billing-period.util';
import {
  InvoiceAssemblyService,
  recomputeTotals,
} from './invoice-assembly.service';
import { InvoiceNumberService } from './invoice-number.service';
import { bindShares, unbindShares } from '../utilities/share-binding';
import type { AddInvoiceLineDto } from './dto/add-invoice-line.dto';
import type { CreateInvoiceDto } from './dto/create-invoice.dto';
import type { CreditInvoiceDto } from './dto/credit-invoice.dto';
import type { ListInvoicesQueryDto } from './dto/list-invoices-query.dto';
import type { VoidInvoiceDto } from './dto/void-invoice.dto';

/** Statuses whose lines are frozen. */
const IMMUTABLE_STATUSES: InvoiceStatus[] = [
  InvoiceStatus.ISSUED,
  InvoiceStatus.PARTIAL,
  InvoiceStatus.PAID,
  InvoiceStatus.OVERDUE,
  InvoiceStatus.VOID,
];

@Injectable()
export class InvoicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly assembly: InvoiceAssemblyService,
    private readonly numbers: InvoiceNumberService,
  ) {}

  async findAll(
    query: ListInvoicesQueryDto,
    allowed: AllowedProperties = null,
  ) {
    const { page = 1, limit = 20 } = query;
    const skip = (page - 1) * limit;
    const leaseId = await leaseIdFilter(this.prisma, allowed, query.leaseId);

    const where: Prisma.InvoiceWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(leaseId !== undefined ? { leaseId } : {}),
      ...(query.overdueOnly ? { status: InvoiceStatus.OVERDUE } : {}),
      ...(query.periodStartFrom || query.periodStartTo
        ? {
            periodStart: {
              ...(query.periodStartFrom
                ? { gte: new Date(query.periodStartFrom) }
                : {}),
              ...(query.periodStartTo
                ? { lte: new Date(query.periodStartTo) }
                : {}),
            },
          }
        : {}),
    };

    const [total, invoices, totals] = await Promise.all([
      this.prisma.invoice.count({ where }),
      this.prisma.invoice.findMany({
        where,
        orderBy: [{ periodStart: 'desc' }, { createdAt: 'desc' }],
        skip,
        take: limit,
        include: {
          lines: { orderBy: { createdAt: 'asc' } },
          lease: {
            select: {
              id: true,
              leaseNumber: true,
              tenant: { select: { id: true, firstName: true, lastName: true } },
              unit: {
                select: {
                  id: true,
                  unitName: true,
                  property: { select: { id: true, propertyName: true } },
                },
              },
              unitSlot: { select: { id: true, slotLabel: true } },
            },
          },
        },
      }),
      // Totals in meta, per the spec's list contract — computed over the whole
      // filtered set, not just the page.
      this.prisma.invoiceBalanceView.aggregate({
        where: where as Prisma.InvoiceBalanceViewWhereInput,
        _sum: { total: true, amountPaid: true, balance: true },
      }),
    ]);

    const meta: PaginationMeta & Record<string, unknown> = {
      page,
      limit,
      total,
      totals: {
        billed: Number(totals._sum.total ?? 0),
        paid: Number(totals._sum.amountPaid ?? 0),
        outstanding: Number(totals._sum.balance ?? 0),
      },
    };

    return { data: invoices, meta };
  }

  async findOne(invoiceId: string, allowed: AllowedProperties = null) {
    await assertAllowed.invoice(this.prisma, allowed, invoiceId);
    const invoice = await this.prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: {
        lines: { orderBy: { createdAt: 'asc' } },
        allocations: {
          include: {
            payment: {
              select: {
                id: true,
                amount: true,
                method: true,
                receivedAt: true,
                reference: true,
                status: true,
              },
            },
          },
        },
        lease: {
          include: {
            tenant: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
              },
            },
            unit: {
              select: {
                id: true,
                unitName: true,
                property: { select: { id: true, propertyName: true } },
              },
            },
            unitSlot: { select: { id: true, slotLabel: true } },
          },
        },
      },
    });

    if (!invoice) {
      throw new NotFoundException('Invoice not found');
    }

    // balance is a generated column, so it is read through the view.
    const balanceRow = await this.prisma.invoiceBalanceView.findFirst({
      where: { id: invoiceId },
      select: { balance: true },
    });

    return { ...invoice, balance: balanceRow?.balance ?? ZERO };
  }

  /**
   * Manually opens a DRAFT invoice for a lease and period — an off-cycle or
   * catch-up bill. Runs the same assembly path as the worker, so a manual bill
   * and a generated one are the same shape.
   */
  async create(pgId: string, userId: string, dto: CreateInvoiceDto) {
    const lease = await this.prisma.lease.findUnique({
      where: { id: dto.leaseId },
      select: leaseSelectForBilling,
    });
    if (!lease) {
      throw new NotFoundException('Lease not found');
    }

    const org = await this.prisma.propertyGroup.findUniqueOrThrow({
      where: { id: pgId },
      select: { currencyCode: true, timezone: true },
    });

    const period = dto.periodStart
      ? periodContaining(new Date(dto.periodStart), lease.billingDay)
      : // Which cycle "now" falls in depends on the organization's calendar day,
        // not the server's: in Manila the first eight hours of a new month are
        // still the previous month in UTC.
        periodContaining(todayInTimezone(org.timezone), lease.billingDay);

    const result = await this.prisma.$transaction(async (tx) => {
      const assembled = await this.assembly.assemble({
        tx,
        lease,
        period,
        currencyCode: org.currencyCode,
      });

      if (assembled.skipped) {
        throw new ConflictException(
          `An invoice for this period already exists and ${assembled.skipped}`,
        );
      }

      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.INSERT,
        tableName: 'invoices',
        recordId: assembled.invoice.id,
        newValues: assembled.invoice as never,
      });

      return assembled.invoice;
    });

    return this.findOne(result.id);
  }

  /** Adds a line to a DRAFT. 409 once the invoice is issued. */
  async addLine(invoiceId: string, userId: string, dto: AddInvoiceLineDto) {
    const invoice = await this.requireDraft(invoiceId);

    const quantity = money(dto.quantity ?? 1);
    const unitRate = money(dto.unitRate);
    const amount = lineAmount(quantity, unitRate);

    const line = await this.prisma.$transaction(async (tx) => {
      const created = await tx.invoiceLine.create({
        data: {
          invoiceId,
          propertyGroupId: invoice.propertyGroupId,
          lineType: dto.lineType,
          description: dto.description,
          quantity,
          unitRate,
          amount,
          // Manual lines carry no sourceType, which is what keeps assembly
          // from replacing them on the next run.
          sourceType: null,
          periodStart: dto.periodStart ? new Date(dto.periodStart) : null,
          periodEnd: dto.periodEnd ? new Date(dto.periodEnd) : null,
        },
      });
      await recomputeTotals(tx, invoiceId);
      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.INSERT,
        tableName: 'invoice_lines',
        recordId: created.id,
        newValues: created as never,
      });
      return created;
    });

    return { line, invoice: await this.findOne(invoiceId) };
  }

  async removeLine(invoiceId: string, lineId: string, userId: string) {
    await this.requireDraft(invoiceId);

    const line = await this.prisma.invoiceLine.findFirst({
      where: { id: lineId, invoiceId },
    });
    if (!line) {
      throw new NotFoundException('Invoice line not found');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.invoiceLine.update({
        where: { id: lineId },
        data: { deletedAt: new Date() },
      });
      await recomputeTotals(tx, invoiceId);
      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.DELETE,
        tableName: 'invoice_lines',
        recordId: lineId,
        oldValues: line as never,
      });
    });

    return this.findOne(invoiceId);
  }

  /**
   * DRAFT → ISSUED. Assigns the number, freezes the lines, sets the due date
   * and notifies the tenant.
   *
   * After this the invoice is immutable: a later correction becomes a credit or
   * adjustment line on the next invoice, not an edit to this one.
   */
  async issue(invoiceId: string, userId: string) {
    const invoice = await this.requireDraft(invoiceId);

    const lines = await this.prisma.invoiceLine.count({ where: { invoiceId } });
    if (lines === 0) {
      throw new UnprocessableEntityException(
        'Cannot issue an invoice with no lines',
      );
    }

    const lease = await this.prisma.lease.findUniqueOrThrow({
      where: { id: invoice.leaseId },
      select: {
        leaseNumber: true,
        moveInDate: true,
        tenant: { select: { userId: true, firstName: true } },
      },
    });

    const org = await this.prisma.propertyGroup.findUniqueOrThrow({
      where: { id: invoice.propertyGroupId },
      select: { currencyCode: true, timezone: true },
    });

    const issued = await this.prisma.$transaction(async (tx) => {
      // The number carries a year, so it must come from the organization's
      // calendar date rather than the server's.
      const invoiceNumber = await this.numbers.allocate(
        tx,
        invoice.propertyGroupId,
        todayInTimezone(org.timezone),
      );

      const updated = await tx.invoice.update({
        where: { id: invoiceId, version: invoice.version },
        data: {
          status: InvoiceStatus.ISSUED,
          invoiceNumber,
          issuedAt: new Date(),
          // Due when the period opens. gracePeriodDays is applied by the
          // overdue scan, not folded into the date the tenant is shown.
          dueDate: invoiceDueDate(
            {
              periodStart: invoice.periodStart,
              periodEnd: invoice.periodEnd,
            },
            lease.moveInDate,
          ),
          // Snapshotted at issue, so a later currency change cannot
          // reinterpret this invoice.
          currencyCode: org.currencyCode,
          version: { increment: 1 },
        },
      });

      await bindShares(tx, invoiceId);

      // The outbox row is written here in Phase 1 — it is cheap. The read API
      // and the dispatch workers are Phase 2.
      if (lease.tenant.userId) {
        await tx.notification.create({
          data: {
            userId: lease.tenant.userId,
            propertyGroupId: invoice.propertyGroupId,
            type: NotificationType.INVOICE_ISSUED,
            channel: 'EMAIL',
            title: `Invoice ${invoiceNumber} issued`,
            body:
              `Your bill for ${formatPeriod(invoice.periodStart, invoice.periodEnd)} ` +
              `is ${org.currencyCode} ${updated.total.toFixed(2)}, due ` +
              `${updated.dueDate?.toISOString().slice(0, 10)}.`,
            actionUrl: `/portal/invoices/${invoiceId}`,
          },
        });
      }

      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.UPDATE,
        tableName: 'invoices',
        recordId: invoiceId,
        oldValues: { status: invoice.status } as never,
        newValues: { status: updated.status, invoiceNumber } as never,
      });

      return updated;
    });

    return this.findOne(issued.id);
  }

  /**
   * Voids an invoice. Only permitted while nothing is allocated to it —
   * otherwise the money would point at a bill that no longer exists, and the
   * correction path is a credit instead.
   */
  async void(invoiceId: string, userId: string, dto: VoidInvoiceDto) {
    const invoice = await this.prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: { allocations: { select: { id: true } } },
    });
    if (!invoice) {
      throw new NotFoundException('Invoice not found');
    }
    if (invoice.status === InvoiceStatus.VOID) {
      throw new ConflictException('Invoice is already void');
    }
    if (invoice.allocations.length > 0) {
      throw new UnprocessableEntityException({
        code: 'INVOICE_HAS_ALLOCATIONS',
        message:
          'Cannot void an invoice with payments allocated to it. Issue a credit ' +
          'on the next invoice, or re-allocate the payment first.',
        details: { allocations: invoice.allocations.length },
      });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.invoice.update({
        where: { id: invoiceId, version: invoice.version },
        data: {
          status: InvoiceStatus.VOID,
          voidReason: dto.reason,
          version: { increment: 1 },
        },
      });
      await unbindShares(tx, invoiceId);
      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.UPDATE,
        tableName: 'invoices',
        recordId: invoiceId,
        oldValues: { status: invoice.status } as never,
        newValues: {
          status: InvoiceStatus.VOID,
          voidReason: dto.reason,
        } as never,
      });
    });

    return this.findOne(invoiceId);
  }

  /**
   * Issues a CREDIT line against an already-issued invoice.
   *
   * The credit lands on the next open DRAFT for the same lease — creating one
   * if none is open — because an ISSUED invoice is immutable. This is the
   * correction path the spec specifies, and the reason an issued invoice never
   * needs to be edited.
   */
  async credit(
    pgId: string,
    invoiceId: string,
    userId: string,
    dto: CreditInvoiceDto,
  ) {
    const invoice = await this.prisma.invoice.findUnique({
      where: { id: invoiceId },
      select: {
        id: true,
        leaseId: true,
        invoiceNumber: true,
        status: true,
        total: true,
        propertyGroupId: true,
      },
    });
    if (!invoice) {
      throw new NotFoundException('Invoice not found');
    }
    if (invoice.status === InvoiceStatus.DRAFT) {
      throw new ConflictException(
        'This invoice is still a draft — edit or remove its lines instead of crediting it',
      );
    }

    const amount = money(dto.amount);
    if (amount.lessThanOrEqualTo(0)) {
      throw new UnprocessableEntityException(
        'A credit must be a positive amount',
      );
    }
    if (amount.greaterThan(invoice.total)) {
      throw new UnprocessableEntityException({
        code: 'CREDIT_EXCEEDS_INVOICE',
        message: 'A credit cannot exceed the invoice it corrects',
        details: {
          invoiceTotal: Number(invoice.total),
          requested: Number(amount),
        },
      });
    }

    const lease = await this.prisma.lease.findUniqueOrThrow({
      where: { id: invoice.leaseId },
      select: leaseSelectForBilling,
    });
    const org = await this.prisma.propertyGroup.findUniqueOrThrow({
      where: { id: pgId },
      select: { currencyCode: true, timezone: true },
    });

    const target = await this.prisma.$transaction(async (tx) => {
      // Reuse the lease's open draft if there is one; otherwise open the next
      // period's draft to carry the credit.
      const openDraft = await tx.invoice.findFirst({
        where: { leaseId: invoice.leaseId, status: InvoiceStatus.DRAFT },
        orderBy: { periodStart: 'asc' },
      });

      const carrier =
        openDraft ??
        (
          await this.assembly.assemble({
            tx,
            lease,
            period: periodContaining(
              todayInTimezone(org.timezone),
              lease.billingDay,
            ),
            currencyCode: org.currencyCode,
          })
        ).invoice;

      // Stored negative, so the invoice total sums to the net amount owed.
      await tx.invoiceLine.create({
        data: {
          invoiceId: carrier.id,
          propertyGroupId: invoice.propertyGroupId,
          lineType: InvoiceLineType.CREDIT,
          description: `Credit against ${invoice.invoiceNumber ?? 'earlier invoice'}: ${dto.reason}`,
          quantity: money(1),
          unitRate: amount.negated(),
          amount: amount.negated(),
          sourceType: 'invoice_credit',
          sourceId: invoice.id,
        },
      });

      await recomputeTotals(tx, carrier.id);
      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.INSERT,
        tableName: 'invoice_lines',
        recordId: carrier.id,
        newValues: {
          creditFor: invoice.id,
          amount: amount.negated().toString(),
          reason: dto.reason,
        } as never,
      });

      return carrier;
    });

    return this.findOne(target.id);
  }

  /**
   * Recomputes a single invoice's status from its allocations.
   *
   * Called after any money movement. amountPaid is the sum of confirmed
   * allocations, and the generated `balance` column follows from it — so status
   * is derived, never set by hand.
   */
  static async refreshStatus(
    tx: Prisma.TransactionClient,
    invoiceId: string,
    today: Date = todayInTimezone(),
  ) {
    const invoice = await tx.invoice.findUniqueOrThrow({
      where: { id: invoiceId },
      select: {
        id: true,
        status: true,
        total: true,
        dueDate: true,
        allocations: {
          where: { payment: { status: 'CONFIRMED' } },
          select: { amount: true },
        },
      },
    });

    // A void invoice stays void; a draft has nothing to recompute.
    if (
      invoice.status === InvoiceStatus.VOID ||
      invoice.status === InvoiceStatus.DRAFT
    ) {
      return invoice;
    }

    const amountPaid = add(...invoice.allocations.map((a) => a.amount));
    const balance = subtract(invoice.total, amountPaid);

    const isOverdue =
      invoice.dueDate != null &&
      startOfDay(today).getTime() > startOfDay(invoice.dueDate).getTime();

    const status: InvoiceStatus = balance.lessThanOrEqualTo(0)
      ? InvoiceStatus.PAID
      : isOverdue
        ? InvoiceStatus.OVERDUE
        : amountPaid.greaterThan(0)
          ? InvoiceStatus.PARTIAL
          : InvoiceStatus.ISSUED;

    return tx.invoice.update({
      where: { id: invoiceId },
      data: { amountPaid, status, version: { increment: 1 } },
    });
  }

  private async requireDraft(invoiceId: string) {
    const invoice = await this.prisma.invoice.findUnique({
      where: { id: invoiceId },
    });
    if (!invoice) {
      throw new NotFoundException('Invoice not found');
    }
    if (IMMUTABLE_STATUSES.includes(invoice.status)) {
      throw new ConflictException({
        code: 'INVOICE_IMMUTABLE',
        message:
          `Invoice ${invoice.invoiceNumber ?? invoice.id} is ${invoice.status} and ` +
          'its lines are frozen. Corrections become a credit or adjustment line ' +
          'on the next invoice.',
        details: { status: invoice.status },
      });
    }
    return invoice;
  }
}

/** The lease shape the assembly path and its contributors rely on. */
export const leaseSelectForBilling = {
  id: true,
  propertyGroupId: true,
  unitId: true,
  unitSlotId: true,
  startDate: true,
  endDate: true,
  moveInDate: true,
  moveOutDate: true,
  billingDay: true,
  prorationMethod: true,
  rentAmount: true,
  terminatedAt: true,
} as const;

function formatPeriod(start: Date, end: Date): string {
  const format = (date: Date) =>
    date.toLocaleDateString('en-PH', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
  return `${format(start)} – ${format(end)}`;
}
