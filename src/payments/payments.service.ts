import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  AuditAction,
  NotificationType,
  PaymentStatus,
  Prisma,
} from '../generated/prisma/client';
import { createAuditTrail } from '../common/helpers/audit.helper';
import type { PaginationMeta } from '../common/dto/pagination.dto';
import { add, money, subtract } from '../common/money/money.util';
import { InvoicesService } from '../billing/invoices.service';
import {
  type AllocationPlan,
  planOldestFirst,
  unallocatedAmount,
  validatePlan,
} from './payment-allocation';
import type { RecordPaymentDto } from './dto/record-payment.dto';
import type { ReallocatePaymentDto } from './dto/reallocate-payment.dto';
import type { RejectPaymentDto } from './dto/reject-payment.dto';
import type { RefundPaymentDto } from './dto/refund-payment.dto';
import type { ListPaymentsQueryDto } from './dto/list-payments-query.dto';

/**
 * Payments are receipts, not bills.
 *
 * A Payment records money that actually arrived; what is owed lives on the
 * invoice, and PaymentAllocation decides which invoice each peso settles. That
 * separation is what makes partial payment, overpayment, refunds and a single
 * payment covering several invoices expressible — none of which v2.1 could do,
 * because a payments row was simultaneously the bill, the amount due, the
 * amount paid and the status.
 */
@Injectable()
export class PaymentsService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(query: ListPaymentsQueryDto) {
    const { page = 1, limit = 20 } = query;
    const skip = (page - 1) * limit;

    const where: Prisma.PaymentWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.method ? { method: query.method } : {}),
      ...(query.leaseId ? { leaseId: query.leaseId } : {}),
      ...(query.receivedFrom || query.receivedTo
        ? {
            receivedAt: {
              ...(query.receivedFrom
                ? { gte: new Date(query.receivedFrom) }
                : {}),
              ...(query.receivedTo ? { lte: new Date(query.receivedTo) } : {}),
            },
          }
        : {}),
    };

    const [total, payments, confirmed] = await Promise.all([
      this.prisma.payment.count({ where }),
      this.prisma.payment.findMany({
        where,
        orderBy: [{ receivedAt: 'desc' }, { createdAt: 'desc' }],
        skip,
        take: limit,
        include: {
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
          allocations: {
            select: {
              id: true,
              amount: true,
              invoice: {
                select: { id: true, invoiceNumber: true, periodStart: true },
              },
            },
          },
        },
      }),
      this.prisma.payment.aggregate({
        where: { ...where, status: PaymentStatus.CONFIRMED },
        _sum: { amount: true },
      }),
    ]);

    const data = payments.map((payment) => {
      const allocated = add(...payment.allocations.map((a) => a.amount));
      return {
        ...payment,
        allocatedAmount: Number(allocated),
        unallocatedAmount: Number(subtract(payment.amount, allocated)),
      };
    });

    const meta: PaginationMeta & Record<string, unknown> = {
      page,
      limit,
      total,
      totals: { confirmedReceived: Number(confirmed._sum.amount ?? 0) },
    };

    return { data, meta };
  }

  async findOne(paymentId: string) {
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      include: {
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
        allocations: {
          include: {
            invoice: {
              select: {
                id: true,
                invoiceNumber: true,
                periodStart: true,
                periodEnd: true,
                total: true,
                status: true,
              },
            },
          },
        },
        transactions: { orderBy: { createdAt: 'desc' } },
        recordedByUser: {
          select: { id: true, firstName: true, lastName: true },
        },
        confirmedByUser: {
          select: { id: true, firstName: true, lastName: true },
        },
      },
    });

    if (!payment) {
      throw new NotFoundException('Payment not found');
    }

    const allocated = add(...payment.allocations.map((a) => a.amount));
    return {
      ...payment,
      allocatedAmount: Number(allocated),
      unallocatedAmount: Number(subtract(payment.amount, allocated)),
    };
  }

  /**
   * Records money received and allocates it.
   *
   * Auto-allocates oldest-issued-invoice-first unless explicit allocations are
   * supplied. An Idempotency-Key makes a retry return the original receipt
   * rather than recording the money twice.
   */
  async record(
    pgId: string,
    userId: string,
    dto: RecordPaymentDto,
    idempotencyKey?: string,
  ) {
    if (idempotencyKey) {
      const existing = await this.prisma.payment.findFirst({
        where: { idempotencyKey },
        select: { id: true },
      });
      if (existing) {
        // A retry of a request that already succeeded is not an error.
        return this.findOne(existing.id);
      }
    }

    const lease = await this.prisma.lease.findUnique({
      where: { id: dto.leaseId },
      select: {
        id: true,
        leaseNumber: true,
        tenant: { select: { id: true, userId: true } },
      },
    });
    if (!lease) {
      throw new NotFoundException('Lease not found');
    }

    const org = await this.prisma.propertyGroup.findUniqueOrThrow({
      where: { id: pgId },
      select: { currencyCode: true },
    });

    const amount = money(dto.amount);
    if (amount.lessThanOrEqualTo(0)) {
      throw new UnprocessableEntityException(
        'A payment must be a positive amount',
      );
    }

    const payment = await this.prisma.$transaction(async (tx) => {
      const created = await tx.payment.create({
        data: {
          leaseId: dto.leaseId,
          amount,
          // Read from the organization, never hardcoded.
          currencyCode: org.currencyCode,
          method: dto.method,
          receivedAt: dto.receivedAt ? new Date(dto.receivedAt) : new Date(),
          reference: dto.reference ?? null,
          proofUrl: dto.proofUrl ?? null,
          // Staff recording a payment confirm it in the same act; a
          // tenant-uploaded proof arrives as PENDING_REVIEW instead.
          status: PaymentStatus.CONFIRMED,
          recordedBy: userId,
          confirmedBy: userId,
          idempotencyKey: idempotencyKey ?? null,
        } as never,
      });

      const plan: AllocationPlan[] = dto.allocations
        ? dto.allocations.map((entry) => ({
            invoiceId: entry.invoiceId,
            amount: money(entry.amount),
          }))
        : await planOldestFirst(tx, dto.leaseId, amount);

      if (dto.allocations) {
        const problem = await validatePlan(tx, {
          leaseId: dto.leaseId,
          available: amount,
          plan,
        });
        if (problem) {
          throw new UnprocessableEntityException({
            code: 'INVALID_ALLOCATION',
            message: problem,
          });
        }
      }

      await this.applyAllocations(tx, {
        paymentId: created.id,
        propertyGroupId: pgId,
        plan,
        userId,
      });

      if (lease.tenant.userId) {
        await tx.notification.create({
          data: {
            userId: lease.tenant.userId,
            propertyGroupId: pgId,
            type: NotificationType.PAYMENT_RECEIVED,
            channel: 'EMAIL',
            title: 'Payment received',
            body:
              `${org.currencyCode} ${amount.toFixed(2)} was received and applied to ` +
              `your account for lease ${lease.leaseNumber}.`,
            actionUrl: `/portal/payments/${created.id}`,
          },
        });
      }

      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.INSERT,
        tableName: 'payments',
        recordId: created.id,
        newValues: created as never,
      });

      return created;
    });

    return this.findOne(payment.id);
  }

  /**
   * Approves a tenant-submitted proof: PENDING_REVIEW → CONFIRMED, then
   * allocates. The money only counts once a human has accepted the proof.
   */
  async confirm(pgId: string, paymentId: string, userId: string) {
    const payment = await this.requirePayment(paymentId);

    if (payment.status !== PaymentStatus.PENDING_REVIEW) {
      throw new ConflictException({
        code: 'PAYMENT_NOT_PENDING',
        message: `Only a payment awaiting review can be confirmed; this one is ${payment.status}.`,
      });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.payment.update({
        where: { id: paymentId, version: payment.version },
        data: {
          status: PaymentStatus.CONFIRMED,
          confirmedBy: userId,
          version: { increment: 1 },
        },
      });

      const available = await unallocatedAmount(tx, paymentId);
      const plan = await planOldestFirst(tx, payment.leaseId, available);
      await this.applyAllocations(tx, {
        paymentId,
        propertyGroupId: pgId,
        plan,
        userId,
      });

      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.UPDATE,
        tableName: 'payments',
        recordId: paymentId,
        oldValues: { status: payment.status } as never,
        newValues: { status: PaymentStatus.CONFIRMED } as never,
      });
    });

    return this.findOne(paymentId);
  }

  /** Rejects a submitted proof, with a reason the tenant is told. */
  async reject(paymentId: string, userId: string, dto: RejectPaymentDto) {
    const payment = await this.requirePayment(paymentId);

    if (payment.status !== PaymentStatus.PENDING_REVIEW) {
      throw new ConflictException({
        code: 'PAYMENT_NOT_PENDING',
        message: `Only a payment awaiting review can be rejected; this one is ${payment.status}.`,
      });
    }

    const lease = await this.prisma.lease.findUniqueOrThrow({
      where: { id: payment.leaseId },
      select: { leaseNumber: true, tenant: { select: { userId: true } } },
    });

    await this.prisma.$transaction(async (tx) => {
      await tx.payment.update({
        where: { id: paymentId, version: payment.version },
        data: {
          status: PaymentStatus.REJECTED,
          rejectionReason: dto.reason,
          version: { increment: 1 },
        },
      });

      if (lease.tenant.userId) {
        await tx.notification.create({
          data: {
            userId: lease.tenant.userId,
            propertyGroupId: payment.propertyGroupId,
            type: NotificationType.GENERAL,
            channel: 'EMAIL',
            title: 'Payment proof could not be accepted',
            body: `Your submitted payment proof was not accepted: ${dto.reason}`,
            actionUrl: `/portal/payments/${paymentId}`,
          },
        });
      }

      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.UPDATE,
        tableName: 'payments',
        recordId: paymentId,
        oldValues: { status: payment.status } as never,
        newValues: {
          status: PaymentStatus.REJECTED,
          reason: dto.reason,
        } as never,
      });
    });

    return this.findOne(paymentId);
  }

  /**
   * Re-allocates a confirmed payment across invoices explicitly.
   *
   * Existing allocations are reversed and replaced in one transaction, and
   * every touched invoice's status is recomputed — so moving money between
   * invoices cannot leave one of them showing a stale balance.
   */
  async reallocate(
    pgId: string,
    paymentId: string,
    userId: string,
    dto: ReallocatePaymentDto,
  ) {
    const payment = await this.requirePayment(paymentId);

    if (payment.status !== PaymentStatus.CONFIRMED) {
      throw new ConflictException({
        code: 'PAYMENT_NOT_CONFIRMED',
        message: `Only a confirmed payment can be re-allocated; this one is ${payment.status}.`,
      });
    }

    const plan: AllocationPlan[] = dto.allocations.map((entry) => ({
      invoiceId: entry.invoiceId,
      amount: money(entry.amount),
    }));

    await this.prisma.$transaction(async (tx) => {
      const previous = await tx.paymentAllocation.findMany({
        where: { paymentId },
        select: { id: true, invoiceId: true },
      });

      // Clear first, so the over-allocation trigger evaluates the new plan on
      // its own rather than the sum of old and new.
      await tx.paymentAllocation.updateMany({
        where: { paymentId },
        data: { deletedAt: new Date() },
      });

      const problem = await validatePlan(tx, {
        leaseId: payment.leaseId,
        available: money(payment.amount),
        plan,
      });
      if (problem) {
        throw new UnprocessableEntityException({
          code: 'INVALID_ALLOCATION',
          message: problem,
        });
      }

      await this.applyAllocations(tx, {
        paymentId,
        propertyGroupId: pgId,
        plan,
        userId,
      });

      // Invoices that lost an allocation need recomputing too.
      const orphaned = previous
        .map((row) => row.invoiceId)
        .filter((id) => !plan.some((entry) => entry.invoiceId === id));
      for (const invoiceId of orphaned) {
        await InvoicesService.refreshStatus(tx, invoiceId);
      }

      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.UPDATE,
        tableName: 'payment_allocations',
        recordId: paymentId,
        oldValues: { allocations: previous } as never,
        newValues: {
          allocations: plan.map((entry) => ({
            invoiceId: entry.invoiceId,
            amount: entry.amount.toString(),
          })),
        } as never,
      });
    });

    return this.findOne(paymentId);
  }

  /**
   * Refunds a payment: reverses its allocations and marks it REFUNDED.
   *
   * The outbound money path v2.1 had no way to express — with a payment row
   * doubling as the bill, money could only ever flow one way. Reversing the
   * allocations is what puts the balance back on the invoices, so the debt is
   * owed again rather than the refund silently forgiving it.
   */
  async refund(paymentId: string, userId: string, dto: RefundPaymentDto) {
    const payment = await this.requirePayment(paymentId);

    if (payment.status !== PaymentStatus.CONFIRMED) {
      throw new ConflictException({
        code: 'PAYMENT_NOT_REFUNDABLE',
        message: `Only a confirmed payment can be refunded; this one is ${payment.status}.`,
      });
    }

    await this.prisma.$transaction(async (tx) => {
      const allocations = await tx.paymentAllocation.findMany({
        where: { paymentId },
        select: { id: true, invoiceId: true, amount: true },
      });

      await tx.paymentAllocation.updateMany({
        where: { paymentId },
        data: { deletedAt: new Date() },
      });

      await tx.payment.update({
        where: { id: paymentId, version: payment.version },
        data: {
          status: PaymentStatus.REFUNDED,
          rejectionReason: dto.reason,
          version: { increment: 1 },
        },
      });

      // Every invoice the money had settled goes back to owing it.
      for (const allocation of allocations) {
        await InvoicesService.refreshStatus(tx, allocation.invoiceId);
      }

      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.UPDATE,
        tableName: 'payments',
        recordId: paymentId,
        oldValues: {
          status: payment.status,
          allocations: allocations.map((a) => ({
            invoiceId: a.invoiceId,
            amount: a.amount.toString(),
          })),
        } as never,
        newValues: {
          status: PaymentStatus.REFUNDED,
          reason: dto.reason,
          reversedAllocations: allocations.length,
        } as never,
      });
    });

    return this.findOne(paymentId);
  }

  /**
   * Writes allocation rows and refreshes each invoice's status.
   *
   * The over-allocation guarantee is the database trigger
   * assert_allocation_within_payment — application code must not be the only
   * thing standing between two concurrent allocations and a double credit.
   */
  private async applyAllocations(
    tx: Prisma.TransactionClient,
    params: {
      paymentId: string;
      propertyGroupId: string;
      plan: AllocationPlan[];
      userId: string;
    },
  ) {
    const { paymentId, propertyGroupId, plan, userId } = params;

    for (const entry of plan) {
      await tx.paymentAllocation.create({
        data: {
          paymentId,
          invoiceId: entry.invoiceId,
          propertyGroupId,
          amount: entry.amount,
          allocatedBy: userId,
        } as never,
      });
      await InvoicesService.refreshStatus(tx, entry.invoiceId);
    }
  }

  private async requirePayment(paymentId: string) {
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
    });
    if (!payment) {
      throw new NotFoundException('Payment not found');
    }
    return payment;
  }
}
