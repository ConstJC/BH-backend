import {
  assertAllowed,
  type AllowedProperties,
} from '../common/helpers/property-access.helper';
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import {
  AllocationRunStatus,
  AuditAction,
  InvoiceStatus,
  LeaseStatus,
  NotificationType,
  Prisma,
  ReadingKind,
  ReadingStatus,
} from '../generated/prisma/client';
import { createAuditTrail } from '../common/helpers/audit.helper';
import { todayInTimezone } from '../common/billing/billing-period.util';
import {
  allocate,
  type AllocationInput,
  type MeterInput,
  type RunAlert,
  type SegmentInput,
} from './engine/utility-allocation.engine';
import { removeDraftShareLines } from './share-binding';
import { addDays, isoDay, parseDay } from './utility-dates';

type Tx = Prisma.TransactionClient;

export type SettleResult = {
  accountId: string;
  name: string;
  /**
   * FINALIZED: billed to tenants' next invoices. REVIEW: has warnings or waits
   * for an owner. INCOMPLETE: some rooms are not read yet. RATE_NEEDED: no rate
   * set. NOTHING_TO_CHARGE: no unbilled readings.
   */
  status:
    | 'FINALIZED'
    | 'REVIEW'
    | 'INCOMPLETE'
    | 'RATE_NEEDED'
    | 'NOTHING_TO_CHARGE'
    | 'ERROR';
  runId?: string;
};

type Resolved = {
  input: AllocationInput;
  alerts: RunAlert[];
  readingIds: string[];
  hash: string;
};

/**
 * The lifecycle of an allocation run: compute a DRAFT from unbilled readings,
 * review it, finalize it. Only finalized runs reach an invoice.
 */
@Injectable()
export class RunsService {
  private readonly logger = new Logger(RunsService.name);

  constructor(private readonly prisma: PrismaService) {}

  async list(accountId: string, allowed: AllowedProperties = null) {
    await assertAllowed.utilityAccount(this.prisma, allowed, accountId);
    await this.requireAccount(accountId);
    return this.prisma.allocationRun.findMany({
      where: { accountId },
      orderBy: [{ computedAt: 'desc' }],
      take: 50,
    });
  }

  async findOne(runId: string, allowed: AllowedProperties = null) {
    await assertAllowed.allocationRun(this.prisma, allowed, runId);
    const run = await this.prisma.allocationRun.findFirst({
      where: { id: runId },
      include: {
        account: {
          select: {
            id: true,
            name: true,
            addonCatalog: { select: { name: true, unitOfMeasure: true } },
          },
        },
        shares: {
          include: {
            lease: {
              select: {
                id: true,
                leaseNumber: true,
                tenant: { select: { firstName: true, lastName: true } },
              },
            },
          },
        },
      },
    });
    if (!run) throw new NotFoundException('Allocation run not found');
    const units = await this.prisma.unit.findMany({
      where: { id: { in: run.shares.map((share) => share.unitId) } },
      select: { id: true, unitName: true },
    });
    const names = new Map(units.map((unit) => [unit.id, unit.unitName]));
    return {
      ...run,
      shares: run.shares
        .map((share) => ({
          ...share,
          unitName: names.get(share.unitId) ?? '',
        }))
        .sort((a, b) =>
          a.unitName.localeCompare(b.unitName, undefined, { numeric: true }),
        ),
    };
  }

  /**
   * Creates or refreshes the account's draft. Returns null when there is
   * nothing unbilled to allocate.
   */
  async compute(pgId: string, accountId: string, upTo?: string) {
    const runId = await this.prisma.$transaction(async (tx) => {
      await lockAccount(tx, accountId);
      const account = await this.requireAccount(accountId, tx);
      if (!account.isActive) {
        throw new ConflictException('This utility account is inactive');
      }
      const org = await tx.propertyGroup.findUniqueOrThrow({
        where: { id: pgId },
        select: { timezone: true },
      });
      const limit = upTo ? parseDay(upTo) : todayInTimezone(org.timezone);

      const draft = await tx.allocationRun.findFirst({
        where: { accountId, status: AllocationRunStatus.DRAFT },
      });
      const resolved = await this.resolve(tx, account, limit);

      if (resolved.readingIds.length === 0) {
        if (draft) {
          await tx.allocationShare.deleteMany({ where: { runId: draft.id } });
          await tx.allocationRun.update({
            where: { id: draft.id },
            data: { status: AllocationRunStatus.VOID },
          });
        }
        return null;
      }

      // Same inputs: leave the draft and its version alone.
      if (draft && draft.inputHash === resolved.hash) return draft.id;

      const result = allocate(resolved.input);
      const meters = resolved.input.meters;
      const data = {
        periodStart: parseDay(
          meters
            .flatMap((m) => m.intervals.map((i) => i.after))
            .sort()
            .map((after) => isoDay(addDays(parseDay(after), 1)))[0],
        ),
        periodEnd: parseDay(
          meters
            .flatMap((m) => m.intervals.map((i) => i.until))
            .sort()
            .at(-1)!,
        ),
        effectiveRate: resolved.input.policy.rate,
        tenantBilledAmount: result.tenantBilled,
        ownerAbsorbedAmount: result.ownerAbsorbed,
        alerts: [...resolved.alerts, ...result.alerts],
        policySnapshot: resolved.input.policy,
        inputHash: resolved.hash,
        computedAt: new Date(),
      };
      // A period that starts after it ends can only come from same-day
      // replacement readings.
      if (data.periodStart > data.periodEnd) data.periodStart = data.periodEnd;

      const run = draft
        ? await tx.allocationRun.update({
            where: { id: draft.id },
            data: { ...data, version: { increment: 1 } },
          })
        : await tx.allocationRun.create({
            data: { ...data, propertyGroupId: pgId, accountId },
          });

      await tx.allocationShare.deleteMany({ where: { runId: run.id } });
      if (result.shares.length > 0) {
        await tx.allocationShare.createMany({
          // The reading id is not a column on the share.
          // eslint-disable-next-line @typescript-eslint/no-unused-vars
          data: result.shares.map(({ readingId: _readingId, ...share }) => ({
            ...share,
            runId: run.id,
            propertyGroupId: pgId,
            component: 'METERED' as const,
            segmentStart: parseDay(share.segmentStart),
            segmentEnd: parseDay(share.segmentEnd),
          })),
        });
      }
      return run.id;
    });

    return runId ? this.findOne(runId) : null;
  }

  async finalize(pgId: string, runId: string, userId: string | null) {
    const found = await this.prisma.allocationRun.findFirst({
      where: { id: runId },
    });
    if (!found) throw new NotFoundException('Allocation run not found');

    await this.prisma.$transaction(async (tx) => {
      await lockAccount(tx, found.accountId);
      const run = await tx.allocationRun.findFirstOrThrow({
        where: { id: runId },
      });
      if (run.status !== AllocationRunStatus.DRAFT) {
        throw new ConflictException({
          code: 'RUN_NOT_DRAFT',
          message: `Only a DRAFT run can be finalized; this one is ${run.status}`,
        });
      }
      const alerts = run.alerts as unknown as RunAlert[];
      if (alerts.some((alert) => alert.severity === 'BLOCK')) {
        throw new UnprocessableEntityException({
          code: 'RUN_BLOCKED',
          message: 'Resolve the blocking alerts before finalizing',
        });
      }

      // What is finalized must be what was reviewed.
      const account = await this.requireAccount(run.accountId, tx);
      const resolved = await this.resolve(tx, account, run.periodEnd);
      if (resolved.hash !== run.inputHash) {
        throw new ConflictException({
          code: 'RUN_STALE',
          message:
            'Readings, leases or settings changed since this run was computed. Recompute it.',
        });
      }

      await tx.utilityReading.updateMany({
        where: { id: { in: resolved.readingIds }, allocationRunId: null },
        data: { allocationRunId: run.id },
      });
      await tx.allocationRun.update({
        where: { id: run.id },
        data: {
          status: AllocationRunStatus.FINALIZED,
          finalizedAt: new Date(),
          finalizedBy: userId,
          version: { increment: 1 },
        },
      });
      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.UPDATE,
        tableName: 'allocation_runs',
        recordId: run.id,
        oldValues: { status: 'DRAFT' } as never,
        newValues: {
          status: 'FINALIZED',
          tenantBilledAmount: run.tenantBilledAmount.toString(),
          organization: pgId,
        } as never,
      });
    });

    return this.findOne(runId);
  }

  /** Releases the readings. Refused once any share is on an issued invoice. */
  async void(runId: string, userId: string) {
    const found = await this.prisma.allocationRun.findFirst({
      where: { id: runId },
    });
    if (!found) throw new NotFoundException('Allocation run not found');

    await this.prisma.$transaction(async (tx) => {
      await lockAccount(tx, found.accountId);
      const run = await tx.allocationRun.findFirstOrThrow({
        where: { id: runId },
      });
      if (run.status === AllocationRunStatus.VOID) {
        throw new ConflictException('Run is already void');
      }
      const billed = await tx.allocationShare.count({
        where: {
          runId,
          invoiceLine: { invoice: { status: { not: InvoiceStatus.VOID } } },
        },
      });
      if (billed > 0) {
        throw new ConflictException({
          code: 'RUN_BILLED',
          message:
            'Some of this run is on an issued invoice. Correct it with a credit on the next invoice.',
        });
      }
      await removeDraftShareLines(tx, runId);
      await tx.utilityReading.updateMany({
        where: { allocationRunId: runId },
        data: { allocationRunId: null },
      });
      await tx.allocationRun.update({
        where: { id: runId },
        data: {
          status: AllocationRunStatus.VOID,
          version: { increment: 1 },
        },
      });
      await createAuditTrail(tx as never, {
        userId,
        action: AuditAction.UPDATE,
        tableName: 'allocation_runs',
        recordId: runId,
        oldValues: { status: run.status } as never,
        newValues: { status: 'VOID' } as never,
      });
    });

    return this.findOne(runId);
  }

  /**
   * The billing run's utility step: draft every active account, finalize the
   * clean ones that opted in, and flag the rest for review. One failing
   * account must not stop rent from being billed.
   */
  async prepareForBilling(pgId: string, upTo: Date) {
    const report = { finalized: 0, needsReview: 0, skipped: [] as string[] };
    const accounts = await this.prisma.utilityAccount.findMany({
      where: { isActive: true },
      orderBy: { id: 'asc' },
    });

    for (const account of accounts) {
      try {
        const before = await this.prisma.allocationRun.findFirst({
          where: { accountId: account.id, status: AllocationRunStatus.DRAFT },
          select: { id: true },
        });
        const run = await this.compute(pgId, account.id, isoDay(upTo));
        if (!run) continue;
        const alerts = run.alerts as unknown as RunAlert[];
        if (
          account.autoFinalize &&
          !alerts.some((alert) => alert.severity !== 'INFO')
        ) {
          await this.finalize(pgId, run.id, null);
          report.finalized += 1;
        } else {
          report.needsReview += 1;
          if (!before) await this.notifyReview(pgId, account.name);
        }
      } catch (error) {
        this.logger.error(
          `Utility account ${account.id} failed`,
          error as Error,
        );
        report.skipped.push(
          `utility account ${account.name}: ${(error as Error).message}`,
        );
      }
    }
    return report;
  }

  /**
   * Called after readings are saved: refreshes the draft charges for the
   * utilities that were read, and finalizes a run by itself when the account's
   * auto-finalize is on and nothing needs a look. A run that is still missing a
   * room's reading stays a draft, so a half-read month is never billed early.
   * Finalized by the system (no user), the same as the billing run does.
   */
  async settleAfterReadings(
    pgId: string,
    propertyId: string,
    addonCatalogIds: string[],
  ): Promise<SettleResult[]> {
    const accounts = await this.prisma.utilityAccount.findMany({
      where: {
        propertyId,
        isActive: true,
        addonCatalogId: { in: addonCatalogIds },
      },
      orderBy: { name: 'asc' },
    });

    const results: SettleResult[] = [];
    for (const account of accounts) {
      const base = { accountId: account.id, name: account.name };
      try {
        const run = await this.compute(pgId, account.id);
        if (!run) {
          results.push({ ...base, status: 'NOTHING_TO_CHARGE' });
          continue;
        }
        const alerts = run.alerts as unknown as RunAlert[];
        const warned = alerts.some((alert) => alert.severity !== 'INFO');
        const incomplete = alerts.some(
          (alert) => alert.code === 'READING_NEEDED',
        );
        if (warned) {
          results.push({ ...base, status: 'REVIEW', runId: run.id });
        } else if (incomplete) {
          results.push({ ...base, status: 'INCOMPLETE', runId: run.id });
        } else if (account.autoFinalize) {
          await this.finalize(pgId, run.id, null);
          results.push({ ...base, status: 'FINALIZED', runId: run.id });
        } else {
          results.push({ ...base, status: 'REVIEW', runId: run.id });
        }
      } catch (error) {
        const code = (
          error instanceof UnprocessableEntityException
            ? (error.getResponse() as { code?: string })
            : {}
        ).code;
        if (code === 'RATE_NEEDED') {
          results.push({ ...base, status: 'RATE_NEEDED' });
          continue;
        }
        this.logger.error(
          `Utility account ${account.id} could not be settled`,
          error as Error,
        );
        results.push({ ...base, status: 'ERROR' });
      }
    }
    return results;
  }

  private async notifyReview(pgId: string, accountName: string) {
    const managers = await this.prisma.propertyGroupMember.findMany({
      where: {
        acceptedAt: { not: null },
        role: { code: { in: ['OWNER', 'ADMIN'] } },
      },
      select: { userId: true },
    });
    for (const manager of managers) {
      await this.prisma.notification.create({
        data: {
          userId: manager.userId,
          propertyGroupId: pgId,
          type: NotificationType.UTILITY_RUN_REVIEW,
          channel: 'EMAIL',
          title: 'Utility charges need review',
          body: `Review and finalize the draft charges for ${accountName}.`,
        },
      });
    }
  }

  /** Loads everything the engine needs, in a stable order, and hashes it. */
  private async resolve(
    tx: Tx,
    account: Awaited<ReturnType<RunsService['requireAccount']>>,
    upTo: Date,
  ): Promise<Resolved> {
    if (account.pricingMode !== 'TARIFF') {
      throw new UnprocessableEntityException(
        'Only fixed-rate accounts can be computed',
      );
    }
    if (!account.tariffRate) {
      throw new UnprocessableEntityException({
        code: 'RATE_NEEDED',
        message: `Set the rate for ${account.name} before computing its charges`,
      });
    }

    const members = await tx.utilityAccountMember.findMany({
      where: {
        accountId: account.id,
        role: { in: ['METERED', 'INCLUDED'] },
      },
      orderBy: [{ unitId: 'asc' }, { effectiveFrom: 'asc' }],
    });
    const unitIds = [...new Set(members.map((member) => member.unitId))];

    const units = await tx.unit.findMany({
      where: { id: { in: unitIds } },
      select: {
        id: true,
        unitName: true,
        occupancyMode: true,
        capacity: true,
      },
    });
    const unitById = new Map(units.map((unit) => [unit.id, unit]));

    const meters = await tx.meter.findMany({
      where: {
        unitId: { in: unitIds },
        addonCatalogId: account.addonCatalogId,
        kind: 'SUBMETER',
      },
      orderBy: { id: 'asc' },
      include: {
        readings: {
          where: { status: { not: ReadingStatus.VOIDED }, deletedAt: null },
          orderBy: [{ readingDate: 'asc' }, { createdAt: 'asc' }],
        },
      },
    });

    const meterInputs: MeterInput[] = [];
    const readingIds: string[] = [];
    const readUnits = new Set<string>();

    for (const meter of meters) {
      const unit = unitById.get(meter.unitId!);
      if (!unit) continue;
      const byRole = new Map<string, MeterInput>();

      let previousDate = addDays(meter.installedAt, -1);
      for (const reading of meter.readings) {
        const after = previousDate;
        previousDate = reading.readingDate;
        if (
          reading.kind === ReadingKind.INITIAL ||
          reading.status !== ReadingStatus.RECORDED ||
          reading.allocationRunId ||
          reading.invoiceLineId ||
          reading.readingDate > upTo
        ) {
          continue;
        }
        const member = members.find(
          (candidate) =>
            candidate.unitId === meter.unitId &&
            candidate.effectiveFrom <= reading.readingDate &&
            (!candidate.effectiveUntil ||
              candidate.effectiveUntil >= reading.readingDate),
        );
        if (!member) continue;

        let entry = byRole.get(member.id);
        if (!entry) {
          entry = {
            meterId: meter.id,
            unitId: unit.id,
            unitName: unit.unitName,
            multiplier: meter.multiplier.toString(),
            slotted: unit.occupancyMode === 'SLOTTED',
            capacity: unit.capacity,
            costSplitMode: member.costSplitMode,
            included: member.role === 'INCLUDED',
            intervals: [],
          };
          byRole.set(member.id, entry);
          meterInputs.push(entry);
        }
        entry.intervals.push({
          readingId: reading.id,
          after: isoDay(after),
          until: isoDay(reading.readingDate),
          previous: reading.previousReading.toString(),
          current: reading.currentReading.toString(),
        });
        readingIds.push(reading.id);
        readUnits.add(unit.id);
      }
    }

    const leases = await tx.lease.findMany({
      where: {
        unitId: { in: unitIds },
        status: { notIn: [LeaseStatus.DRAFT, LeaseStatus.CANCELLED] },
      },
      orderBy: { id: 'asc' },
    });
    const segments: SegmentInput[] = leases.map((lease) => {
      const ends = [
        lease.moveOutDate,
        lease.terminatedAt ? parseDay(isoDay(lease.terminatedAt)) : null,
        lease.endDate,
      ].filter((date): date is Date => date != null);
      const to = ends.sort((a, b) => a.getTime() - b.getTime())[0];
      return {
        leaseId: lease.id,
        unitId: lease.unitId,
        slotId: lease.unitSlotId,
        from: isoDay(lease.moveInDate),
        to: to ? isoDay(to) : null,
        state:
          lease.status === LeaseStatus.ACTIVE ||
          lease.status === LeaseStatus.PENDING_MOVE_IN
            ? 'LIVE'
            : lease.status === LeaseStatus.CLOSED
              ? 'CLOSED'
              : 'ENDED',
      };
    });

    const input: AllocationInput = {
      policy: {
        rate: account.tariffRate.toString(),
        departedSharePolicy: account.departedSharePolicy,
        departedAbsorbBelow: account.departedAbsorbBelow.toString(),
      },
      meters: meterInputs,
      segments,
    };

    const alerts: RunAlert[] = units
      .filter(
        (unit) =>
          !readUnits.has(unit.id) &&
          members.some((m) => m.unitId === unit.id && !m.effectiveUntil),
      )
      .map((unit) => unit.unitName)
      .sort()
      .map((unitName) => ({
        code: 'READING_NEEDED' as const,
        severity: 'INFO' as const,
        subject: `${unitName}: no new reading`,
      }));

    return {
      input,
      alerts,
      readingIds,
      hash: createHash('sha256').update(JSON.stringify(input)).digest('hex'),
    };
  }

  private async requireAccount(accountId: string, tx?: Tx) {
    const account = await (tx ?? this.prisma).utilityAccount.findFirst({
      where: { id: accountId },
    });
    if (!account) throw new NotFoundException('Utility account not found');
    return account;
  }
}

async function lockAccount(tx: Tx, accountId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${accountId}))`;
}
