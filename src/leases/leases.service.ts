import {
  assertAllowed,
  propertyWhere,
  type AllowedProperties,
} from '../common/helpers/property-access.helper';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  AuditAction,
  DepositEntryType,
  InvoiceLineType,
  InvoiceStatus,
  LeaseStatus,
  Prisma,
} from '../generated/prisma/client';
import { createAuditTrail } from '../common/helpers/audit.helper';
import { checkSubscriptionLimit } from '../common/helpers/subscription-limit.helper';
import { add, money, multiply, ZERO } from '../common/money/money.util';
import {
  isBefore,
  isOnOrBefore,
  periodContaining,
  startOfDay,
  todayInTimezone,
  upfrontInvoiceStart,
} from '../common/billing/billing-period.util';
import {
  InvoiceAssemblyService,
  recomputeTotals,
} from '../billing/invoice-assembly.service';
import { InvoiceNumberService } from '../billing/invoice-number.service';
import { leaseSelectForBilling } from '../billing/invoices.service';
import { syncUnitStatus } from '../billing/billing-run.service';
import { DepositsService } from '../deposits/deposits.service';
import type { PaginationMeta } from '../common/dto/pagination.dto';
import {
  assertTransition,
  availableTransitions,
  operatorTransitions,
  isFreelyEditable,
} from './lease-state-machine';
import type { CreateLeaseDto } from './dto/create-lease.dto';
import type { UpdateLeaseDto } from './dto/update-lease.dto';
import type { CommitLeaseDto } from './dto/commit-lease.dto';
import type { ActivateLeaseDto } from './dto/activate-lease.dto';
import type { TerminateLeaseDto } from './dto/terminate-lease.dto';
import type { CancelLeaseDto } from './dto/cancel-lease.dto';
import type { CloseLeaseDto } from './dto/close-lease.dto';
import type { RenewLeaseDto } from './dto/renew-lease.dto';
import type { AddRentScheduleDto } from './dto/add-rent-schedule.dto';
import type { ListLeasesQueryDto } from './dto/list-leases-query.dto';

@Injectable()
export class LeasesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly assembly: InvoiceAssemblyService,
    private readonly numbers: InvoiceNumberService,
    private readonly deposits: DepositsService,
  ) {}

  // ── Creation and editing ────────────────────────────────────────────────

  /**
   * Creates a lease as DRAFT.
   *
   * A draft reserves nothing and bills nothing, which is why several drafts may
   * target the same bed — the partial unique indexes only apply from
   * PENDING_MOVE_IN. v2.1 created leases straight into ACTIVE, so merely
   * preparing a lease occupied a unit and started billing.
   */
  async create(pgId: string, userId: string, dto: CreateLeaseDto) {
    await checkSubscriptionLimit(this.prisma, pgId, 'lease');

    const [unit, tenant] = await Promise.all([
      this.prisma.unit.findUnique({
        where: { id: dto.unitId },
        select: {
          id: true,
          propertyId: true,
          occupancyMode: true,
          monthlyRent: true,
          status: true,
        },
      }),
      this.prisma.tenant.findUnique({
        where: { id: dto.tenantId },
        select: { id: true, status: true },
      }),
    ]);

    if (!unit) throw new NotFoundException('Unit not found');
    if (!tenant) throw new NotFoundException('Tenant not found');

    // Validate the slot requirement here for a clear 400, even though the
    // database trigger is the actual guarantee.
    const slot = await this.resolveSlot(unit, dto.unitSlotId);

    const org = await this.prisma.propertyGroup.findUniqueOrThrow({
      where: { id: pgId },
      select: {
        defaultBillingDay: true,
        defaultGraceDays: true,
        defaultBillingCutoffDays: true,
        defaultProrationMethod: true,
      },
    });

    const startDate = startOfDay(new Date(dto.startDate));
    const moveInDate = startOfDay(new Date(dto.moveInDate ?? dto.startDate));
    const endDate = dto.endDate ? startOfDay(new Date(dto.endDate)) : null;

    if (endDate && !isOnOrBefore(startDate, endDate)) {
      throw new BadRequestException('endDate must be on or after startDate');
    }

    const lease = await this.prisma.$transaction(async (tx) => {
      const leaseNumber = await this.numbers.allocateLeaseNumber(
        tx,
        pgId,
        startDate,
      );

      const created = await tx.lease.create({
        data: {
          propertyId: unit.propertyId,
          tenantId: dto.tenantId,
          unitId: dto.unitId,
          unitSlotId: slot?.id ?? null,
          leaseNumber,
          status: LeaseStatus.DRAFT,
          leaseType: dto.leaseType,
          startDate,
          endDate,
          moveInDate,
          // Org billing defaults apply to every new lease so each one need not
          // re-specify them.
          billingDay: dto.billingDay ?? org.defaultBillingDay,
          billingCutoffDays:
            dto.billingCutoffDays ?? org.defaultBillingCutoffDays,
          gracePeriodDays: dto.gracePeriodDays ?? org.defaultGraceDays,
          prorationMethod: dto.prorationMethod ?? org.defaultProrationMethod,
          rentAmount: dto.rentAmount ?? slot?.monthlyRent ?? unit.monthlyRent,
          securityDeposit: dto.securityDeposit ?? 0,
          advanceMonths: dto.advanceMonths ?? 1,
          lateFeeType: dto.lateFeeType ?? null,
          lateFeeValue: dto.lateFeeValue ?? null,
        } as never,
      });

      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.INSERT,
        tableName: 'leases',
        recordId: created.id,
        newValues: created as never,
      });

      return created;
    });

    return this.findOne(lease.id);
  }

  async findAll(query: ListLeasesQueryDto, allowed: AllowedProperties = null) {
    const { page = 1, limit = 20 } = query;
    const skip = (page - 1) * limit;

    const where: Prisma.LeaseWhereInput = {
      ...propertyWhere.lease(allowed),
      ...(query.status ? { status: query.status } : {}),
      ...(query.unitId ? { unitId: query.unitId } : {}),
      ...(query.unitSlotId ? { unitSlotId: query.unitSlotId } : {}),
      ...(query.tenantId ? { tenantId: query.tenantId } : {}),
      ...(query.expiringBefore
        ? {
            status: LeaseStatus.ACTIVE,
            endDate: { not: null, lte: new Date(query.expiringBefore) },
          }
        : {}),
    };

    const [total, leases] = await Promise.all([
      this.prisma.lease.count({ where }),
      this.prisma.lease.findMany({
        where,
        orderBy: [{ startDate: 'desc' }],
        skip,
        take: limit,
        include: {
          tenant: { select: { id: true, firstName: true, lastName: true } },
          unit: {
            select: {
              id: true,
              unitName: true,
              occupancyMode: true,
              property: { select: { id: true, propertyName: true } },
            },
          },
          unitSlot: { select: { id: true, slotLabel: true } },
        },
      }),
    ]);

    // One aggregate per page rather than a query per lease: v2.1 issued two
    // queries per row, so a 20-row page cost 41 round trips.
    const leaseIds = leases.map((lease) => lease.id);
    const [billed, outstanding, overdue] = await Promise.all([
      this.prisma.invoice.groupBy({
        by: ['leaseId'],
        where: {
          leaseId: { in: leaseIds },
          status: { not: InvoiceStatus.VOID },
        },
        _sum: { total: true, amountPaid: true },
      }),
      this.prisma.invoiceBalanceView.groupBy({
        by: ['leaseId'],
        where: {
          leaseId: { in: leaseIds },
          status: {
            in: [
              InvoiceStatus.ISSUED,
              InvoiceStatus.PARTIAL,
              InvoiceStatus.OVERDUE,
            ],
          },
        },
        _sum: { balance: true },
      }),
      this.prisma.invoice.groupBy({
        by: ['leaseId'],
        where: { leaseId: { in: leaseIds }, status: InvoiceStatus.OVERDUE },
        _count: { _all: true },
      }),
    ]);

    const billedBy = new Map(billed.map((row) => [row.leaseId, row._sum]));
    const outstandingBy = new Map(
      outstanding.map((row) => [row.leaseId, row._sum]),
    );
    const overdueBy = new Map(
      overdue.map((row) => [row.leaseId, row._count._all]),
    );

    const data = leases.map((lease) => ({
      ...lease,
      availableTransitions: availableTransitions(lease.status),
      // The buttons a UI may render. `expire` is legal from ACTIVE but only
      // the worker performs it, so it is absent here.
      operatorTransitions: operatorTransitions(lease.status),
      invoiceSummary: {
        totalBilled: Number(billedBy.get(lease.id)?.total ?? 0),
        totalPaid: Number(billedBy.get(lease.id)?.amountPaid ?? 0),
        outstanding: Number(outstandingBy.get(lease.id)?.balance ?? 0),
        overdueCount: overdueBy.get(lease.id) ?? 0,
      },
    }));

    const meta: PaginationMeta = { page, limit, total };
    return { data, meta };
  }

  async findOne(leaseId: string, allowed: AllowedProperties = null) {
    await assertAllowed.lease(this.prisma, allowed, leaseId);
    const lease = await this.prisma.lease.findUnique({
      where: { id: leaseId },
      include: {
        tenant: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            phone: true,
            email: true,
            status: true,
          },
        },
        unit: {
          select: {
            id: true,
            unitName: true,
            occupancyMode: true,
            capacity: true,
            status: true,
            property: {
              select: { id: true, propertyName: true, addressLine: true },
            },
          },
        },
        unitSlot: { select: { id: true, slotLabel: true, status: true } },
        rentSchedule: { orderBy: { effectiveFrom: 'asc' } },
        documents: { orderBy: { createdAt: 'desc' } },
        invoices: {
          orderBy: { periodStart: 'desc' },
          include: { lines: { orderBy: { createdAt: 'asc' } } },
        },
        depositLedger: { orderBy: { createdAt: 'asc' } },
        moveOutInspections: { orderBy: { inspectedAt: 'desc' } },
        renewedFrom: { select: { id: true, leaseNumber: true, endDate: true } },
        renewedTo: {
          select: {
            id: true,
            leaseNumber: true,
            startDate: true,
            status: true,
          },
        },
      },
    });

    if (!lease) {
      throw new NotFoundException('Lease not found');
    }

    return {
      ...lease,
      availableTransitions: availableTransitions(lease.status),
      operatorTransitions: operatorTransitions(lease.status),
      depositBalance: Number(add(...lease.depositLedger.map((e) => e.amount))),
    };
  }

  /**
   * Edits a lease.
   *
   * A DRAFT is freely editable. Once committed, only dates, grace and late-fee
   * terms are mutable — a rent change goes through the rent schedule, so
   * history is never destroyed.
   */
  async update(leaseId: string, userId: string, dto: UpdateLeaseDto) {
    const lease = await this.requireLease(leaseId);

    if (!isFreelyEditable(lease.status)) {
      if (dto.rentAmount != null) {
        throw new ConflictException({
          code: 'RENT_CHANGE_REQUIRES_SCHEDULE',
          message:
            'Rent on a committed lease changes through POST /leases/:id/rent-schedule, ' +
            'which is effective-dated. Editing rentAmount here would rewrite what ' +
            'was already billed.',
        });
      }
      if (
        dto.unitId != null ||
        dto.unitSlotId != null ||
        dto.tenantId != null
      ) {
        throw new ConflictException(
          'The unit, slot and tenant of a committed lease cannot be changed. ' +
            'Cancel or terminate it and create a new lease.',
        );
      }
    }

    const data: Prisma.LeaseUpdateInput = {
      ...(dto.leaseType != null && { leaseType: dto.leaseType }),
      ...(dto.startDate != null && {
        startDate: startOfDay(new Date(dto.startDate)),
      }),
      ...(dto.endDate !== undefined && {
        endDate: dto.endDate ? startOfDay(new Date(dto.endDate)) : null,
      }),
      ...(dto.moveInDate != null && {
        moveInDate: startOfDay(new Date(dto.moveInDate)),
      }),
      ...(dto.moveOutDate !== undefined && {
        moveOutDate: dto.moveOutDate
          ? startOfDay(new Date(dto.moveOutDate))
          : null,
      }),
      ...(dto.billingDay != null && { billingDay: dto.billingDay }),
      ...(dto.billingCutoffDays != null && {
        billingCutoffDays: dto.billingCutoffDays,
      }),
      ...(dto.gracePeriodDays != null && {
        gracePeriodDays: dto.gracePeriodDays,
      }),
      ...(dto.prorationMethod != null && {
        prorationMethod: dto.prorationMethod,
      }),
      ...(dto.lateFeeType !== undefined && { lateFeeType: dto.lateFeeType }),
      ...(dto.lateFeeValue !== undefined && { lateFeeValue: dto.lateFeeValue }),
      ...(isFreelyEditable(lease.status) && {
        ...(dto.rentAmount != null && { rentAmount: dto.rentAmount }),
        ...(dto.securityDeposit != null && {
          securityDeposit: dto.securityDeposit,
        }),
        ...(dto.advanceMonths != null && { advanceMonths: dto.advanceMonths }),
        ...(dto.unitId != null && { unit: { connect: { id: dto.unitId } } }),
        ...(dto.tenantId != null && {
          tenant: { connect: { id: dto.tenantId } },
        }),
        ...(dto.unitSlotId !== undefined && {
          unitSlot: dto.unitSlotId
            ? { connect: { id: dto.unitSlotId } }
            : { disconnect: true },
        }),
      }),
      version: { increment: 1 },
    };

    await this.prisma.$transaction(async (tx) => {
      // Optimistic lock: a stale write is rejected rather than silently
      // overwriting a concurrent edit.
      const result = await tx.lease.updateMany({
        where: { id: leaseId, version: lease.version },
        data: data as Prisma.LeaseUpdateManyMutationInput,
      });
      if (result.count === 0) {
        throw new ConflictException({
          code: 'STALE_VERSION',
          message:
            'This lease was changed by someone else. Reload and try again.',
        });
      }
      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.UPDATE,
        tableName: 'leases',
        recordId: leaseId,
        oldValues: lease as never,
        newValues: data as never,
      });
    });

    return this.findOne(leaseId);
  }

  // ── Transitions ─────────────────────────────────────────────────────────

  /**
   * DRAFT → PENDING_MOVE_IN.
   *
   * Reserves the slot (or unit) *inside* the transaction and issues the deposit
   * and advance invoice. No rent accrues yet — this is what lets a lease be
   * signed today for a move-in next month.
   *
   * The exclusivity guarantee is the partial unique index, not a prior read:
   * v2.1 checked for a conflicting lease in application code outside its own
   * transaction, leaving a live race where two concurrent requests could both
   * put an active lease on the same unit. Here the second one loses to the
   * index and gets a 409.
   */
  async commit(
    pgId: string,
    leaseId: string,
    userId: string,
    dto: CommitLeaseDto,
  ) {
    const lease = await this.requireLease(leaseId);
    const to = assertTransition(lease.status, 'commit');

    const org = await this.prisma.propertyGroup.findUniqueOrThrow({
      where: { id: pgId },
      // timezone decides which calendar day "today" is. Without it the invoice
      // dates fall a day early for the first eight hours of every Manila day.
      select: { currencyCode: true, timezone: true },
    });

    try {
      await this.prisma.$transaction(async (tx) => {
        const updated = await tx.lease.updateMany({
          where: { id: leaseId, version: lease.version },
          data: { status: to, version: { increment: 1 } },
        });
        if (updated.count === 0) {
          throw new ConflictException({
            code: 'STALE_VERSION',
            message:
              'This lease was changed by someone else. Reload and try again.',
          });
        }

        if (lease.unitSlotId) {
          await tx.unitSlot.update({
            where: { id: lease.unitSlotId },
            data: { status: 'RESERVED' },
          });
        }
        await syncUnitStatus(tx, lease.unitId);

        // Deposit + advance invoice, issued immediately so the tenant has
        // something to pay before moving in.
        const deposit = money(lease.securityDeposit);
        const advance = multiply(lease.rentAmount, lease.advanceMonths);

        if (deposit.greaterThan(0) || advance.greaterThan(0)) {
          const committedOn = dto.committedAt
            ? startOfDay(new Date(dto.committedAt))
            : todayInTimezone(org.timezone);
          // The org's calendar date, not the server's: the number carries a
          // year, and for the first eight hours of 1 January in Manila the
          // UTC year is still the old one.
          const invoiceNumber = await this.numbers.allocate(
            tx,
            pgId,
            committedOn,
          );
          const dueDate = dto.dueDate
            ? startOfDay(new Date(dto.dueDate))
            : committedOn;

          const invoice = await tx.invoice.create({
            data: {
              leaseId,
              // Not on a billing anchor, or this invoice would take the slot of
              // that cycle's rent invoice.
              periodStart: upfrontInvoiceStart(committedOn, lease.billingDay),
              periodEnd: lease.moveInDate,
              invoiceNumber,
              issuedAt: new Date(),
              dueDate,
              status: InvoiceStatus.ISSUED,
              currencyCode: org.currencyCode,
              subtotal: ZERO,
              total: ZERO,
            } as never,
          });

          const lines: Prisma.InvoiceLineCreateManyInput[] = [];
          if (deposit.greaterThan(0)) {
            lines.push({
              invoiceId: invoice.id,
              propertyGroupId: pgId,
              lineType: InvoiceLineType.SECURITY_DEPOSIT,
              description: 'Security deposit',
              quantity: money(1),
              unitRate: deposit,
              amount: deposit,
              sourceType: 'lease_commit',
              sourceId: leaseId,
            });
          }
          if (advance.greaterThan(0)) {
            lines.push({
              invoiceId: invoice.id,
              propertyGroupId: pgId,
              lineType: InvoiceLineType.ADVANCE_RENT,
              description: `Advance rent — ${lease.advanceMonths} month(s)`,
              quantity: money(lease.advanceMonths),
              unitRate: money(lease.rentAmount),
              amount: advance,
              sourceType: 'lease_commit',
              sourceId: leaseId,
            });
          }
          await tx.invoiceLine.createMany({ data: lines });
          await recomputeTotals(tx, invoice.id);
        }

        await createAuditTrail(tx as never, {
          userId,
          action: AuditAction.UPDATE,
          tableName: 'leases',
          recordId: leaseId,
          oldValues: { status: lease.status } as never,
          newValues: { status: to } as never,
        });
      });
    } catch (error) {
      throw this.translateOccupancyConflict(error, lease.unitSlotId != null);
    }

    return this.findOne(leaseId);
  }

  /**
   * PENDING_MOVE_IN → ACTIVE.
   *
   * Seeds the rent schedule and assembles the first invoice, prorated from the
   * move-in day. The worker does this on the move-in date; this endpoint is the
   * manual early activation.
   */
  async activate(
    pgId: string,
    leaseId: string,
    userId: string,
    dto: ActivateLeaseDto,
  ) {
    const lease = await this.requireLease(leaseId);
    const to = assertTransition(lease.status, 'activate');

    const org = await this.prisma.propertyGroup.findUniqueOrThrow({
      where: { id: pgId },
      select: { currencyCode: true, timezone: true },
    });

    const requestedDate = dto.activatedOn
      ? startOfDay(new Date(dto.activatedOn))
      : todayInTimezone(org.timezone);

    // Occupancy cannot begin before the lease does. Without this an activation
    // on the lease's own start date could land a day earlier and prorate rent
    // for a day the tenancy did not exist.
    if (isBefore(requestedDate, lease.startDate)) {
      throw new ConflictException({
        code: 'ACTIVATION_BEFORE_START',
        message:
          `Cannot activate on ${requestedDate.toISOString().slice(0, 10)}: the ` +
          `lease starts on ${lease.startDate.toISOString().slice(0, 10)}.`,
      });
    }

    const activationDate = requestedDate;

    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.lease.updateMany({
        where: { id: leaseId, version: lease.version },
        data: {
          status: to,
          // Activating early moves the move-in day with it, so proration and
          // the rent schedule agree with when the tenant actually arrived.
          moveInDate: activationDate,
          version: { increment: 1 },
        },
      });
      if (updated.count === 0) {
        throw new ConflictException({
          code: 'STALE_VERSION',
          message:
            'This lease was changed by someone else. Reload and try again.',
        });
      }

      // Rent is resolved from the schedule from here on. leases.rentAmount is
      // the opening rent only and is never the billing source again.
      const existing = await tx.leaseRentSchedule.count({ where: { leaseId } });
      if (existing === 0) {
        await tx.leaseRentSchedule.create({
          data: {
            leaseId,
            rentAmount: lease.rentAmount,
            effectiveFrom: activationDate,
            reason: 'Opening rent',
            changedBy: userId,
          } as never,
        });
      }

      if (lease.unitSlotId) {
        await tx.unitSlot.update({
          where: { id: lease.unitSlotId },
          data: { status: 'OCCUPIED' },
        });
      }
      await tx.tenant.update({
        where: { id: lease.tenantId },
        data: { status: 'ACTIVE' },
      });
      await syncUnitStatus(tx, lease.unitId);

      // First invoice, prorated from the move-in day.
      const forBilling = await tx.lease.findUniqueOrThrow({
        where: { id: leaseId },
        select: leaseSelectForBilling,
      });
      await this.assembly.assemble({
        tx,
        lease: forBilling,
        period: periodContaining(activationDate, lease.billingDay),
        currencyCode: org.currencyCode,
      });

      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.UPDATE,
        tableName: 'leases',
        recordId: leaseId,
        oldValues: { status: lease.status } as never,
        newValues: { status: to, moveInDate: activationDate } as never,
      });
    });

    return this.findOne(leaseId);
  }

  /**
   * ACTIVE → TERMINATED.
   *
   * Records the reason and effective date, prorates the final period so the
   * tenant is not billed for days after they left, and adds an optional
   * TERMINATION_FEE line. Distinguishing this from a term running out is what
   * makes early-exit fees and eviction records possible at all — v2.1 had one
   * `close` for every ending.
   */
  async terminate(
    pgId: string,
    leaseId: string,
    userId: string,
    dto: TerminateLeaseDto,
  ) {
    const lease = await this.requireLease(leaseId);
    const to = assertTransition(lease.status, 'terminate');

    const effectiveDate = startOfDay(new Date(dto.effectiveDate));
    if (!isOnOrBefore(lease.startDate, effectiveDate)) {
      throw new BadRequestException(
        'The termination date cannot fall before the lease started',
      );
    }

    const org = await this.prisma.propertyGroup.findUniqueOrThrow({
      where: { id: pgId },
      select: { currencyCode: true },
    });

    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.lease.updateMany({
        where: { id: leaseId, version: lease.version },
        data: {
          status: to,
          terminationReason: dto.terminationReason,
          terminatedAt: effectiveDate,
          moveOutDate: effectiveDate,
          terminationFee: dto.terminationFee ?? null,
          version: { increment: 1 },
        },
      });
      if (updated.count === 0) {
        throw new ConflictException({
          code: 'STALE_VERSION',
          message:
            'This lease was changed by someone else. Reload and try again.',
        });
      }

      // Close the rent schedule so nothing bills past the effective date.
      await tx.leaseRentSchedule.updateMany({
        where: { leaseId, effectiveUntil: null },
        data: { effectiveUntil: effectiveDate },
      });

      // Re-run the final period so its rent line is prorated to the day the
      // tenant actually left.
      const forBilling = await tx.lease.findUniqueOrThrow({
        where: { id: leaseId },
        select: leaseSelectForBilling,
      });
      const finalPeriod = periodContaining(effectiveDate, lease.billingDay);
      const assembled = await this.assembly.assemble({
        tx,
        lease: forBilling,
        period: finalPeriod,
        currencyCode: org.currencyCode,
      });

      const fee = money(dto.terminationFee ?? 0);
      if (fee.greaterThan(0) && !assembled.skipped) {
        await tx.invoiceLine.create({
          data: {
            invoiceId: assembled.invoice.id,
            propertyGroupId: pgId,
            lineType: InvoiceLineType.TERMINATION_FEE,
            description: `Early termination fee (${dto.terminationReason})`,
            quantity: money(1),
            unitRate: fee,
            amount: fee,
            sourceType: 'lease_termination',
            sourceId: leaseId,
          },
        });
        await recomputeTotals(tx, assembled.invoice.id);
      }

      // Occupancy and accounting are decoupled: the bed frees when the tenant
      // leaves, not when the books close.
      if (lease.unitSlotId && isOnOrBefore(effectiveDate, todayInTimezone())) {
        await tx.unitSlot.update({
          where: { id: lease.unitSlotId },
          data: { status: 'AVAILABLE' },
        });
      }
      await syncUnitStatus(tx, lease.unitId);

      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.UPDATE,
        tableName: 'leases',
        recordId: leaseId,
        oldValues: { status: lease.status } as never,
        newValues: {
          status: to,
          terminationReason: dto.terminationReason,
          terminatedAt: effectiveDate,
        } as never,
      });
    });

    return this.findOne(leaseId);
  }

  /**
   * DRAFT | PENDING_MOVE_IN → CANCELLED.
   *
   * Releases the slot and voids any issued deposit or advance invoice. If money
   * was already received against it, the refund goes through the deposit ledger
   * rather than by deleting the invoice.
   */
  async cancel(leaseId: string, userId: string, dto: CancelLeaseDto) {
    const lease = await this.requireLease(leaseId);
    const to = assertTransition(lease.status, 'cancel');

    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.lease.updateMany({
        where: { id: leaseId, version: lease.version },
        data: { status: to, version: { increment: 1 } },
      });
      if (updated.count === 0) {
        throw new ConflictException({
          code: 'STALE_VERSION',
          message:
            'This lease was changed by someone else. Reload and try again.',
        });
      }

      // Void only what nothing has been paid against; an invoice with an
      // allocation stays, and the money is returned through the ledger.
      const invoices = await tx.invoice.findMany({
        where: { leaseId, status: { not: InvoiceStatus.VOID } },
        select: { id: true, _count: { select: { allocations: true } } },
      });
      const voidable = invoices
        .filter((i) => i._count.allocations === 0)
        .map((i) => i.id);
      if (voidable.length > 0) {
        await tx.invoice.updateMany({
          where: { id: { in: voidable } },
          data: {
            status: InvoiceStatus.VOID,
            voidReason: `Lease cancelled: ${dto.reason}`,
          },
        });
      }

      if (lease.unitSlotId) {
        await tx.unitSlot.update({
          where: { id: lease.unitSlotId },
          data: { status: 'AVAILABLE' },
        });
      }
      await syncUnitStatus(tx, lease.unitId);

      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.UPDATE,
        tableName: 'leases',
        recordId: leaseId,
        oldValues: { status: lease.status } as never,
        newValues: {
          status: to,
          reason: dto.reason,
          voidedInvoices: voidable.length,
          settledInvoicesLeftForRefund: invoices.length - voidable.length,
        } as never,
      });
    });

    return this.findOne(leaseId);
  }

  /**
   * EXPIRED | TERMINATED → CLOSED.
   *
   * Gated on the deposit ledger resolving to zero. This is the fix for v2.1
   * accepting a `depositDisposition` and discarding it: the money must have
   * been refunded, forfeited, applied to rent or carried forward before the
   * books can close, and the endpoint returns 422 with the outstanding balance
   * if it has not.
   */
  async close(leaseId: string, userId: string, dto: CloseLeaseDto) {
    const lease = await this.requireLease(leaseId);
    const to = assertTransition(lease.status, 'close');

    await this.prisma.$transaction(async (tx) => {
      await DepositsService.assertResolvedForClose(tx, leaseId);

      const updated = await tx.lease.updateMany({
        where: { id: leaseId, version: lease.version },
        data: { status: to, version: { increment: 1 } },
      });
      if (updated.count === 0) {
        throw new ConflictException({
          code: 'STALE_VERSION',
          message:
            'This lease was changed by someone else. Reload and try again.',
        });
      }

      // The tenant is only MOVED_OUT if they have no other live lease — a
      // tenant renting two beds keeps their status when one ends.
      const otherLive = await tx.lease.count({
        where: {
          tenantId: lease.tenantId,
          id: { not: leaseId },
          status: { in: [LeaseStatus.PENDING_MOVE_IN, LeaseStatus.ACTIVE] },
        },
      });
      if (otherLive === 0) {
        await tx.tenant.update({
          where: { id: lease.tenantId },
          data: { status: 'MOVED_OUT' },
        });
      }

      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.UPDATE,
        tableName: 'leases',
        recordId: leaseId,
        oldValues: { status: lease.status } as never,
        newValues: {
          status: to,
          ...(dto.notes && { notes: dto.notes }),
        } as never,
      });
    });

    return this.findOne(leaseId);
  }

  /**
   * Creates a successor lease in DRAFT with renewedFromLeaseId set.
   *
   * The deposit balance is carried forward through a CARRIED_FORWARD ledger
   * entry rather than re-collected. v2.1 had no renewal path, so the only
   * option was close-and-recreate — which lost deposit continuity and tenure
   * history, the two things renewal exists to preserve.
   */
  async renew(
    pgId: string,
    leaseId: string,
    userId: string,
    dto: RenewLeaseDto,
  ) {
    const lease = await this.requireLease(leaseId);

    if (
      lease.status !== LeaseStatus.ACTIVE &&
      lease.status !== LeaseStatus.EXPIRED
    ) {
      throw new ConflictException({
        code: 'LEASE_NOT_RENEWABLE',
        message: `Only an ACTIVE or EXPIRED lease can be renewed; this one is ${lease.status}.`,
      });
    }

    const existingSuccessor = await this.prisma.lease.findFirst({
      where: { renewedFromLeaseId: leaseId },
      select: { id: true, leaseNumber: true },
    });
    if (existingSuccessor) {
      throw new ConflictException({
        code: 'LEASE_ALREADY_RENEWED',
        message: `This lease was already renewed as ${existingSuccessor.leaseNumber}.`,
        details: { successorLeaseId: existingSuccessor.id },
      });
    }

    const startDate = startOfDay(new Date(dto.startDate));
    const endDate = dto.endDate ? startOfDay(new Date(dto.endDate)) : null;

    const successor = await this.prisma.$transaction(async (tx) => {
      const leaseNumber = await this.numbers.allocateLeaseNumber(
        tx,
        pgId,
        startDate,
      );

      const created = await tx.lease.create({
        data: {
          propertyId: lease.propertyId,
          tenantId: lease.tenantId,
          unitId: lease.unitId,
          unitSlotId: lease.unitSlotId,
          leaseNumber,
          status: LeaseStatus.DRAFT,
          leaseType: lease.leaseType,
          startDate,
          endDate,
          moveInDate: startDate,
          billingDay: dto.billingDay ?? lease.billingDay,
          billingCutoffDays: lease.billingCutoffDays,
          gracePeriodDays: lease.gracePeriodDays,
          prorationMethod: lease.prorationMethod,
          rentAmount: dto.rentAmount ?? lease.rentAmount,
          // Not re-collected: the balance moves across on the ledger.
          securityDeposit: 0,
          advanceMonths: 0,
          lateFeeType: lease.lateFeeType,
          lateFeeValue: lease.lateFeeValue,
          renewedFromLeaseId: leaseId,
        } as never,
      });

      const entries = await tx.depositLedger.findMany({
        where: { leaseId },
        select: { amount: true },
      });
      const balance = add(...entries.map((entry) => entry.amount));

      if (balance.greaterThan(0)) {
        // Two entries, so both ledgers balance: out of the predecessor and
        // into the successor, with each pointing at the other.
        await tx.depositLedger.create({
          data: {
            leaseId,
            entryType: DepositEntryType.CARRIED_FORWARD,
            amount: balance.negated(),
            reason: `Carried forward to renewal ${leaseNumber}`,
            relatedLeaseId: created.id,
            createdBy: userId,
          } as never,
        });
        await tx.depositLedger.create({
          data: {
            leaseId: created.id,
            entryType: DepositEntryType.COLLECTED,
            amount: balance,
            reason: `Carried forward from ${lease.leaseNumber}`,
            relatedLeaseId: leaseId,
            createdBy: userId,
          } as never,
        });
        await tx.lease.update({
          where: { id: created.id },
          data: { securityDeposit: balance },
        });
      }

      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.INSERT,
        tableName: 'leases',
        recordId: created.id,
        newValues: {
          renewedFromLeaseId: leaseId,
          depositCarriedForward: balance.toString(),
        } as never,
      });

      return created;
    });

    return this.findOne(successor.id);
  }

  /**
   * Adds an effective-dated rent change.
   *
   * Never mutates history: the current schedule row is closed off the day
   * before the new one takes effect, so an invoice already issued at the old
   * rent stays correct.
   */
  async addRentSchedule(
    leaseId: string,
    userId: string,
    dto: AddRentScheduleDto,
  ) {
    const lease = await this.requireLease(leaseId);

    if (
      lease.status !== LeaseStatus.ACTIVE &&
      lease.status !== LeaseStatus.PENDING_MOVE_IN
    ) {
      throw new ConflictException(
        `Rent changes apply to a live lease; this one is ${lease.status}.`,
      );
    }

    const effectiveFrom = startOfDay(new Date(dto.effectiveFrom));

    const created = await this.prisma.$transaction(async (tx) => {
      const current = await tx.leaseRentSchedule.findFirst({
        where: { leaseId, effectiveUntil: null },
        orderBy: { effectiveFrom: 'desc' },
      });

      if (current && !isOnOrBefore(current.effectiveFrom, effectiveFrom)) {
        throw new UnprocessableEntityException(
          `The new rent must take effect on or after the current rent's start date ` +
            `(${current.effectiveFrom.toISOString().slice(0, 10)}).`,
        );
      }

      if (current) {
        const dayBefore = new Date(effectiveFrom.getTime() - 86_400_000);
        await tx.leaseRentSchedule.update({
          where: { id: current.id },
          data: { effectiveUntil: dayBefore },
        });
      }

      const row = await tx.leaseRentSchedule.create({
        data: {
          leaseId,
          rentAmount: dto.rentAmount,
          effectiveFrom,
          reason: dto.reason,
          changedBy: userId,
        } as never,
      });

      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.INSERT,
        tableName: 'lease_rent_schedule',
        recordId: row.id,
        newValues: row as never,
      });

      return row;
    });

    return { rentSchedule: created, lease: await this.findOne(leaseId) };
  }

  // ── Internals ───────────────────────────────────────────────────────────

  private async requireLease(leaseId: string) {
    const lease = await this.prisma.lease.findUnique({
      where: { id: leaseId },
    });
    if (!lease) {
      throw new NotFoundException('Lease not found');
    }
    return lease;
  }

  /**
   * Validates the slot requirement against the unit's occupancy mode.
   *
   * The database trigger is the guarantee; this exists so the caller gets a
   * clear 400 rather than a raw constraint error.
   */
  private async resolveSlot(
    unit: { id: string; occupancyMode: 'WHOLE' | 'SLOTTED' },
    unitSlotId?: string | null,
  ) {
    if (unit.occupancyMode === 'WHOLE') {
      if (unitSlotId) {
        throw new BadRequestException(
          'This unit is leased whole, so a lease on it must not name a bed slot.',
        );
      }
      return null;
    }

    if (!unitSlotId) {
      throw new BadRequestException(
        'This unit is slotted, so a lease on it must name which bed slot it covers.',
      );
    }

    const slot = await this.prisma.unitSlot.findFirst({
      where: { id: unitSlotId, unitId: unit.id },
      select: { id: true, monthlyRent: true, status: true },
    });
    if (!slot) {
      throw new BadRequestException(
        'That bed slot does not belong to this unit.',
      );
    }
    return slot;
  }

  /**
   * Turns the partial unique index violation into the 409 the API contract
   * promises.
   *
   * This is the concurrency guarantee: two simultaneous commits on one bed both
   * reach the database, one wins, and the loser lands here.
   */
  private translateOccupancyConflict(error: unknown, isSlot: boolean): unknown {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      return new ConflictException({
        code: isSlot ? 'SLOT_ALREADY_TAKEN' : 'UNIT_ALREADY_LEASED',
        message: isSlot
          ? 'That bed slot already has a live lease. Someone committed to it first.'
          : 'That unit already has a live lease. Someone committed to it first.',
      });
    }
    return error;
  }
}
