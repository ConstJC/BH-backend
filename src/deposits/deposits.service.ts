import {
  assertAllowed,
  propertyWhere,
  type AllowedProperties,
} from '../common/helpers/property-access.helper';
import {
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  AuditAction,
  DepositEntryType,
  LeaseStatus,
  NotificationType,
  Prisma,
} from '../generated/prisma/client';
import { createAuditTrail } from '../common/helpers/audit.helper';
import { add, money, type Money } from '../common/money/money.util';
import type { AddDepositEntryDto } from './dto/add-deposit-entry.dto';
import type { RecordInspectionDto } from './dto/record-inspection.dto';

/** Entry types that reduce the balance and are therefore stored negative. */
const OUTFLOW_TYPES: DepositEntryType[] = [
  DepositEntryType.DEDUCTION,
  DepositEntryType.REFUND,
  DepositEntryType.FORFEITURE,
  DepositEntryType.APPLIED_TO_RENT,
  DepositEntryType.CARRIED_FORWARD,
];

/**
 * The deposit ledger.
 *
 * v2.1 compressed all of this into five words and had no refund primitive: it
 * accepted a `depositDisposition` on close and discarded it, so a deposit was
 * collected and then simply vanished from the model.
 *
 * Append-only signed entries, balance = SUM(amount). A correction is a new
 * opposing entry, never an update — which is what makes a disputed deduction
 * auditable rather than rewritten.
 */
@Injectable()
export class DepositsService {
  constructor(private readonly prisma: PrismaService) {}

  async getLedger(leaseId: string, allowed: AllowedProperties = null) {
    await assertAllowed.lease(this.prisma, allowed, leaseId);
    const lease = await this.prisma.lease.findUnique({
      where: { id: leaseId },
      select: {
        id: true,
        leaseNumber: true,
        status: true,
        securityDeposit: true,
        tenant: { select: { id: true, firstName: true, lastName: true } },
      },
    });
    if (!lease) {
      throw new NotFoundException('Lease not found');
    }

    const entries = await this.prisma.depositLedger.findMany({
      where: { leaseId },
      orderBy: { createdAt: 'asc' },
      include: {
        createdByUser: {
          select: { id: true, firstName: true, lastName: true },
        },
      },
    });

    const balance = add(...entries.map((entry) => entry.amount));

    return {
      lease,
      entries,
      balance: Number(balance),
      isResolved: balance.isZero(),
    };
  }

  /**
   * Appends a signed entry.
   *
   * The caller supplies a positive magnitude and an entry type; the sign is
   * applied here so a UI cannot accidentally book a deduction as a collection.
   * `createdBy` is always a real user — deposits are never moved by automation.
   */
  async addEntry(leaseId: string, userId: string, dto: AddDepositEntryDto) {
    const lease = await this.prisma.lease.findUnique({
      where: { id: leaseId },
      select: { id: true, propertyGroupId: true, leaseNumber: true },
    });
    if (!lease) {
      throw new NotFoundException('Lease not found');
    }

    const magnitude = money(dto.amount);
    if (magnitude.lessThanOrEqualTo(0)) {
      throw new UnprocessableEntityException(
        'Provide a positive amount and an entryType; the sign is derived from the type.',
      );
    }

    const isOutflow = OUTFLOW_TYPES.includes(dto.entryType);
    const amount = isOutflow ? magnitude.negated() : magnitude;

    // Never let the ledger go negative: the landlord cannot pay out or deduct
    // more than was collected.
    if (isOutflow) {
      const { balance } = await this.getLedger(leaseId);
      if (magnitude.greaterThan(money(balance))) {
        throw new UnprocessableEntityException({
          code: 'DEPOSIT_INSUFFICIENT_BALANCE',
          message:
            `Cannot ${dto.entryType} ${magnitude.toFixed(2)} — the deposit balance ` +
            `is ${balance.toFixed(2)}.`,
          details: { balance, requested: Number(magnitude) },
        });
      }
    }

    if (
      dto.entryType === DepositEntryType.CARRIED_FORWARD &&
      !dto.relatedLeaseId
    ) {
      throw new UnprocessableEntityException(
        'A CARRIED_FORWARD entry must name the successor lease it moves to.',
      );
    }
    if (
      dto.entryType === DepositEntryType.APPLIED_TO_RENT &&
      !dto.relatedInvoiceId
    ) {
      throw new UnprocessableEntityException(
        'An APPLIED_TO_RENT entry must name the invoice it settles.',
      );
    }

    const entry = await this.prisma.$transaction(async (tx) => {
      const created = await tx.depositLedger.create({
        data: {
          leaseId,
          entryType: dto.entryType,
          amount,
          reason: dto.reason,
          evidenceUrl: dto.evidenceUrl ?? null,
          relatedInvoiceId: dto.relatedInvoiceId ?? null,
          relatedLeaseId: dto.relatedLeaseId ?? null,
          createdBy: userId,
        } as never,
      });

      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.INSERT,
        tableName: 'deposit_ledger',
        recordId: created.id,
        newValues: created as never,
      });

      return created;
    });

    return { entry, ...(await this.getLedger(leaseId)) };
  }

  /**
   * Records a move-out inspection with itemized findings.
   *
   * The items are the documented basis for DEDUCTION entries — the reason a
   * deduction can be defended rather than asserted. Creating the inspection
   * does not itself move money; each deduction is an explicit ledger entry.
   */
  async recordInspection(
    leaseId: string,
    userId: string,
    dto: RecordInspectionDto,
  ) {
    const lease = await this.prisma.lease.findUnique({
      where: { id: leaseId },
      select: {
        id: true,
        status: true,
        propertyGroupId: true,
        tenant: { select: { userId: true } },
      },
    });
    if (!lease) {
      throw new NotFoundException('Lease not found');
    }
    if (
      lease.status !== LeaseStatus.EXPIRED &&
      lease.status !== LeaseStatus.TERMINATED &&
      lease.status !== LeaseStatus.ACTIVE
    ) {
      throw new UnprocessableEntityException(
        `A move-out inspection applies to a lease that is ending, not one in ${lease.status}.`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const inspection = await tx.moveOutInspection.create({
        data: {
          leaseId,
          inspectedAt: dto.inspectedAt ? new Date(dto.inspectedAt) : new Date(),
          inspectedBy: userId,
          items: dto.items as unknown as Prisma.InputJsonValue,
          photoUrls: dto.photoUrls ?? [],
        } as never,
      });

      // The tenant acknowledging findings through the portal is what materially
      // reduces deposit disputes, so they are told the moment it is recorded.
      if (lease.tenant.userId) {
        await tx.notification.create({
          data: {
            userId: lease.tenant.userId,
            propertyGroupId: lease.propertyGroupId,
            type: NotificationType.DEPOSIT_SETTLED,
            channel: 'EMAIL',
            title: 'Move-out inspection recorded',
            body:
              'Your move-out inspection has been recorded. Please review the ' +
              'findings and acknowledge them in your portal.',
            actionUrl: `/portal/inspections/${inspection.id}`,
          },
        });
      }

      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.INSERT,
        tableName: 'move_out_inspections',
        recordId: inspection.id,
        newValues: inspection as never,
      });

      return inspection;
    });
  }

  /**
   * Ended leases whose deposit is still unresolved.
   *
   * This is the worklist that makes the close gate actionable: without it, a
   * lease that cannot be closed is invisible until someone tries.
   */
  async pendingSettlements(allowed: AllowedProperties = null) {
    const leases = await this.prisma.lease.findMany({
      where: {
        status: { in: [LeaseStatus.EXPIRED, LeaseStatus.TERMINATED] },
        ...propertyWhere.lease(allowed),
      },
      orderBy: { moveOutDate: 'asc' },
      select: {
        id: true,
        leaseNumber: true,
        status: true,
        endDate: true,
        moveOutDate: true,
        terminationReason: true,
        tenant: { select: { id: true, firstName: true, lastName: true } },
        unit: { select: { id: true, unitName: true } },
        unitSlot: { select: { id: true, slotLabel: true } },
        depositLedger: { select: { amount: true } },
        moveOutInspections: {
          select: { id: true, tenantAcknowledgedAt: true },
        },
      },
    });

    return leases
      .map((lease) => {
        const { depositLedger, ...rest } = lease;
        const balance = add(...depositLedger.map((entry) => entry.amount));
        return {
          ...rest,
          depositBalance: Number(balance),
          hasInspection: lease.moveOutInspections.length > 0,
          canClose: balance.isZero(),
        };
      })
      .filter((lease) => !lease.canClose);
  }

  /**
   * The close gate: the deposit ledger must resolve to exactly zero.
   *
   * Called by the lease close transition. Every peso collected has to have been
   * refunded, forfeited, applied to rent or carried forward to a successor
   * lease — which is precisely what v2.1 accepted a disposition for and then
   * threw away.
   */
  static async assertResolvedForClose(
    tx: Prisma.TransactionClient,
    leaseId: string,
  ): Promise<Money> {
    const entries = await tx.depositLedger.findMany({
      where: { leaseId },
      select: { amount: true },
    });
    const balance = add(...entries.map((entry) => entry.amount));

    if (!balance.isZero()) {
      throw new UnprocessableEntityException({
        code: 'DEPOSIT_UNRESOLVED',
        message:
          `Cannot close this lease: the deposit ledger balance is ` +
          `${balance.toFixed(2)}, not zero. Refund, forfeit, apply to rent or ` +
          `carry the balance forward first.`,
        details: { depositBalance: Number(balance) },
      });
    }

    return balance;
  }
}
