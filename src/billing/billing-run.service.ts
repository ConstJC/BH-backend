import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  InvoiceLineType,
  InvoiceStatus,
  LeaseStatus,
  NotificationType,
  Prisma,
} from '../generated/prisma/client';
import { money } from '../common/money/money.util';
import { lateFee } from '../common/billing/proration.util';
import {
  cutoffDateFor,
  isOnOrAfter,
  invoiceDueDate,
  isOnOrBefore,
  overdueOnOrAfter,
  periodsThrough,
  startOfDay,
  todayInTimezone,
} from '../common/billing/billing-period.util';
import { InvoiceAssemblyService } from './invoice-assembly.service';
import { leaseSelectForBilling } from './invoices.service';
import { InvoiceNumberService } from './invoice-number.service';
import { RunsService } from '../utilities/runs.service';
import { bindShares } from '../utilities/share-binding';

export type BillingRunReport = {
  propertyGroupId: string;
  /** The organization's local date the run was evaluated against. */
  asOf: string;
  leasesActivated: number;
  leasesExpired: number;
  invoicesCreated: number;
  invoicesRefreshed: number;
  invoicesIssued: number;
  invoicesMarkedOverdue: number;
  lateFeesApplied: number;
  utilityRunsFinalized: number;
  utilityRunsNeedingReview: number;
  skipped: string[];
};

/**
 * One billing cycle for one organization.
 *
 * This is the worker's code path, exposed as POST /billing/run so it can be
 * triggered by hand and — crucially — re-run safely. Everything in it is
 * idempotent:
 *
 * - lease state advancement only ever moves a lease forward through a legal
 *   transition, so a second run is a no-op;
 * - invoice assembly is guarded by UNIQUE(leaseId, periodStart);
 * - the overdue scan looks at every unpaid issued invoice past due + grace,
 *   not only leases whose billing day happens to be today — v2.1 scanned by
 *   billing day, so an invoice missed on its due date was never picked up;
 * - the late fee is keyed on sourceType/sourceId, so it is applied once per
 *   invoice rather than once per run.
 *
 * All date arithmetic runs in the organization's timezone. Queue transport,
 * the advisory lock across replicas and cross-org fan-out are the remaining
 * Phase 1 worker items; this service is the unit they will wrap.
 */
@Injectable()
export class BillingRunService {
  private readonly logger = new Logger(BillingRunService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly assembly: InvoiceAssemblyService,
    private readonly numbers: InvoiceNumberService,
    private readonly utilityRuns: RunsService,
  ) {}

  async runForOrg(
    propertyGroupId: string,
    options: { asOf?: Date } = {},
  ): Promise<BillingRunReport> {
    const org = await this.prisma.propertyGroup.findUniqueOrThrow({
      where: { id: propertyGroupId },
      select: { timezone: true, currencyCode: true },
    });

    const today = options.asOf
      ? startOfDay(options.asOf)
      : todayInTimezone(org.timezone);

    const report: BillingRunReport = {
      propertyGroupId,
      asOf: today.toISOString().slice(0, 10),
      leasesActivated: 0,
      leasesExpired: 0,
      invoicesCreated: 0,
      invoicesRefreshed: 0,
      invoicesIssued: 0,
      invoicesMarkedOverdue: 0,
      lateFeesApplied: 0,
      utilityRunsFinalized: 0,
      utilityRunsNeedingReview: 0,
      skipped: [],
    };

    await this.advanceLeaseStates(today, report);
    // Before assembly, so charges finalized now land on this cycle's drafts.
    const utilities = await this.utilityRuns.prepareForBilling(
      propertyGroupId,
      today,
    );
    report.utilityRunsFinalized = utilities.finalized;
    report.utilityRunsNeedingReview = utilities.needsReview;
    report.skipped.push(...utilities.skipped);
    await this.assembleDueInvoices(today, org.currencyCode, report);
    await this.issueAtCutoff(today, report);
    await this.scanOverdue(today, report);

    this.logger.log(
      `Billing run for ${propertyGroupId} as of ${report.asOf}: ` +
        `${report.leasesActivated} activated, ${report.leasesExpired} expired, ` +
        `${report.invoicesCreated} created, ${report.invoicesIssued} issued, ` +
        `${report.invoicesMarkedOverdue} overdue`,
    );

    return report;
  }

  /**
   * PENDING_MOVE_IN → ACTIVE on the move-in day, and ACTIVE → EXPIRED once the
   * end date has passed.
   *
   * The EXPIRED half is what v2.1 could not do at all: with no end date on the
   * lease there was nothing to compare, so leases billed forever and units
   * were never freed.
   */
  private async advanceLeaseStates(today: Date, report: BillingRunReport) {
    const toActivate = await this.prisma.lease.findMany({
      where: {
        status: LeaseStatus.PENDING_MOVE_IN,
        moveInDate: { lte: today },
      },
      select: {
        id: true,
        moveInDate: true,
        rentAmount: true,
        unitSlotId: true,
        unitId: true,
      },
    });

    for (const lease of toActivate) {
      await this.prisma.$transaction(async (tx) => {
        await tx.lease.update({
          where: { id: lease.id },
          data: { status: LeaseStatus.ACTIVE, version: { increment: 1 } },
        });

        // Seed the rent schedule if activation did not already do it. Rent is
        // resolved from the schedule from here on, never from lease.rentAmount.
        const existing = await tx.leaseRentSchedule.count({
          where: { leaseId: lease.id },
        });
        if (existing === 0) {
          await tx.leaseRentSchedule.create({
            data: {
              leaseId: lease.id,
              rentAmount: lease.rentAmount,
              effectiveFrom: lease.moveInDate,
              reason: 'Opening rent',
            } as never,
          });
        }

        if (lease.unitSlotId) {
          await tx.unitSlot.update({
            where: { id: lease.unitSlotId },
            data: { status: 'OCCUPIED' },
          });
        }
        await syncUnitStatus(tx, lease.unitId);
      });
      report.leasesActivated += 1;
    }

    const toExpire = await this.prisma.lease.findMany({
      where: {
        status: LeaseStatus.ACTIVE,
        endDate: { not: null, lt: today },
      },
      select: {
        id: true,
        endDate: true,
        moveOutDate: true,
        unitSlotId: true,
        unitId: true,
      },
    });

    for (const lease of toExpire) {
      await this.prisma.$transaction(async (tx) => {
        await tx.lease.update({
          where: { id: lease.id },
          data: {
            status: LeaseStatus.EXPIRED,
            // Occupancy and accounting are decoupled: if no move-out date was
            // recorded, the term's end is when the tenant is presumed to leave.
            moveOutDate: lease.moveOutDate ?? lease.endDate,
            version: { increment: 1 },
          },
        });

        // The slot frees when the tenant physically leaves, not when the books
        // close — so a deposit dispute no longer keeps a bed unrentable.
        const moveOut = lease.moveOutDate ?? lease.endDate;
        if (moveOut && isOnOrBefore(moveOut, today) && lease.unitSlotId) {
          await tx.unitSlot.update({
            where: { id: lease.unitSlotId },
            data: { status: 'AVAILABLE' },
          });
        }
        await syncUnitStatus(tx, lease.unitId);
      });
      report.leasesExpired += 1;
    }
  }

  /** Opens or refreshes the DRAFT invoice for every period now due. */
  private async assembleDueInvoices(
    today: Date,
    currencyCode: string,
    report: BillingRunReport,
  ) {
    const leases = await this.prisma.lease.findMany({
      where: { status: LeaseStatus.ACTIVE },
      select: leaseSelectForBilling,
    });

    for (const lease of leases) {
      // Every period from the lease's first through today, so a missed window
      // is backfilled rather than skipped.
      const periods = periodsThrough(lease.moveInDate, lease.billingDay, today);

      for (const period of periods) {
        await this.prisma.$transaction(async (tx) => {
          const result = await this.assembly.assemble({
            tx,
            lease,
            period,
            currencyCode,
          });
          if (result.skipped) {
            report.skipped.push(`lease ${lease.id}: ${result.skipped}`);
          } else if (result.created) {
            report.invoicesCreated += 1;
          } else {
            report.invoicesRefreshed += 1;
          }
        });
      }
    }
  }

  /**
   * DRAFT → ISSUED once the billing cutoff has passed.
   *
   * The cutoff is what gives metered readings a window to land before the
   * invoice freezes — without it, a cutoff passing with utilities unbilled is
   * silent, and the charge has to become an adjustment next month.
   */
  private async issueAtCutoff(today: Date, report: BillingRunReport) {
    const drafts = await this.prisma.invoice.findMany({
      where: { status: InvoiceStatus.DRAFT },
      select: {
        id: true,
        periodStart: true,
        periodEnd: true,
        version: true,
        propertyGroupId: true,
        total: true,
        lease: {
          select: {
            billingCutoffDays: true,
            leaseNumber: true,
            moveInDate: true,
            tenant: { select: { userId: true } },
          },
        },
        _count: { select: { lines: true } },
      },
    });

    for (const draft of drafts) {
      const cutoff = cutoffDateFor(
        { periodStart: draft.periodStart, periodEnd: draft.periodEnd },
        draft.lease.billingCutoffDays,
      );
      if (!isOnOrAfter(today, cutoff)) continue;
      if (draft._count.lines === 0) {
        report.skipped.push(`invoice ${draft.id}: no lines to issue`);
        continue;
      }

      await this.prisma.$transaction(async (tx) => {
        const invoiceNumber = await this.numbers.allocate(
          tx,
          draft.propertyGroupId,
          today,
        );
        await tx.invoice.update({
          where: { id: draft.id, version: draft.version },
          data: {
            // Rent fully covered by advance rent leaves nothing to pay.
            status: draft.total.lessThanOrEqualTo(0)
              ? InvoiceStatus.PAID
              : InvoiceStatus.ISSUED,
            invoiceNumber,
            issuedAt: new Date(),
            // Due when the period opens, but never before the tenant moves in.
            dueDate: invoiceDueDate(
              { periodStart: draft.periodStart, periodEnd: draft.periodEnd },
              draft.lease.moveInDate,
            ),
            version: { increment: 1 },
          },
        });
        await bindShares(tx, draft.id);

        if (draft.lease.tenant.userId) {
          await tx.notification.create({
            data: {
              userId: draft.lease.tenant.userId,
              propertyGroupId: draft.propertyGroupId,
              type: NotificationType.INVOICE_ISSUED,
              channel: 'EMAIL',
              title: `Invoice ${invoiceNumber} issued`,
              body: `Your bill for lease ${draft.lease.leaseNumber} is ready.`,
              actionUrl: `/portal/invoices/${draft.id}`,
            },
          });
        }
      });
      report.invoicesIssued += 1;
    }
  }

  /**
   * ISSUED | PARTIAL → OVERDUE once due + grace has elapsed, with the lease's
   * late fee applied.
   *
   * Scans every unpaid issued invoice, not just leases billing today. Late fees
   * ship here alongside OVERDUE rather than two phases later.
   */
  private async scanOverdue(today: Date, report: BillingRunReport) {
    const unpaid = await this.prisma.invoice.findMany({
      where: {
        status: { in: [InvoiceStatus.ISSUED, InvoiceStatus.PARTIAL] },
        dueDate: { not: null },
      },
      select: {
        id: true,
        dueDate: true,
        version: true,
        propertyGroupId: true,
        lease: {
          select: {
            id: true,
            gracePeriodDays: true,
            lateFeeType: true,
            lateFeeValue: true,
            tenant: { select: { userId: true } },
          },
        },
      },
    });

    for (const invoice of unpaid) {
      if (!invoice.dueDate) continue;
      const overdueFrom = overdueOnOrAfter(
        invoice.dueDate,
        invoice.lease.gracePeriodDays,
      );
      if (!isOnOrAfter(today, overdueFrom)) continue;

      // Outstanding balance is the generated column, read through the view.
      const balanceRow = await this.prisma.invoiceBalanceView.findFirst({
        where: { id: invoice.id },
        select: { balance: true },
      });
      const balance = money(balanceRow?.balance ?? 0);
      if (balance.lessThanOrEqualTo(0)) continue;

      const fee = lateFee({
        overdueBalance: balance,
        lateFeeType: invoice.lease.lateFeeType,
        lateFeeValue: invoice.lease.lateFeeValue,
      });

      await this.prisma.$transaction(async (tx) => {
        await tx.invoice.update({
          where: { id: invoice.id, version: invoice.version },
          data: { status: InvoiceStatus.OVERDUE, version: { increment: 1 } },
        });

        // Applied once per invoice: the sourceId makes a re-run a no-op rather
        // than stacking a fee on every pass.
        if (fee.greaterThan(0)) {
          const alreadyApplied = await tx.invoiceLine.count({
            where: {
              invoiceId: invoice.id,
              lineType: InvoiceLineType.LATE_FEE,
              sourceType: 'lease_late_fee',
            },
          });
          if (alreadyApplied === 0) {
            await tx.invoiceLine.create({
              data: {
                invoiceId: invoice.id,
                propertyGroupId: invoice.propertyGroupId,
                lineType: InvoiceLineType.LATE_FEE,
                description:
                  invoice.lease.lateFeeType === 'FLAT'
                    ? 'Late fee'
                    : `Late fee — ${String(invoice.lease.lateFeeValue)}% of the overdue balance`,
                quantity: money(1),
                unitRate: fee,
                amount: fee,
                sourceType: 'lease_late_fee',
                sourceId: invoice.lease.id,
              },
            });
            // A late fee changes what is owed, so the header must follow.
            await tx.invoice.update({
              where: { id: invoice.id },
              data: {
                subtotal: { increment: fee },
                total: { increment: fee },
              },
            });
            report.lateFeesApplied += 1;
          }
        }

        if (invoice.lease.tenant.userId) {
          await tx.notification.create({
            data: {
              userId: invoice.lease.tenant.userId,
              propertyGroupId: invoice.propertyGroupId,
              type: NotificationType.OVERDUE_ALERT,
              channel: 'EMAIL',
              title: 'Your rent is overdue',
              body: `An invoice of ${balance.toFixed(2)} is past its due date.`,
              actionUrl: `/portal/invoices/${invoice.id}`,
            },
          });
        }
      });

      report.invoicesMarkedOverdue += 1;
    }
  }
}

/**
 * Recomputes a unit's status from its slots.
 *
 * UnitStatus is derived, never written by hand — the spec is explicit about it,
 * and a SLOTTED unit's status is a function of its beds. MAINTENANCE and
 * NOT_AVAILABLE are deliberate manual states and are left alone.
 */
export async function syncUnitStatus(
  tx: Prisma.TransactionClient,
  unitId: string,
): Promise<void> {
  const unit = await tx.unit.findUnique({
    where: { id: unitId },
    select: {
      id: true,
      occupancyMode: true,
      status: true,
      slots: { select: { status: true } },
    },
  });
  if (!unit) return;
  if (unit.status === 'MAINTENANCE' || unit.status === 'NOT_AVAILABLE') return;

  if (unit.occupancyMode === 'WHOLE') {
    const live = await tx.lease.count({
      where: {
        unitId,
        status: { in: [LeaseStatus.PENDING_MOVE_IN, LeaseStatus.ACTIVE] },
      },
    });
    const active = await tx.lease.count({
      where: { unitId, status: LeaseStatus.ACTIVE },
    });
    const status =
      active > 0 ? 'OCCUPIED' : live > 0 ? 'RESERVED' : 'AVAILABLE';
    if (status !== unit.status) {
      await tx.unit.update({ where: { id: unitId }, data: { status } });
    }
    return;
  }

  const slots = unit.slots;
  const occupied = slots.filter((slot) => slot.status === 'OCCUPIED').length;
  const reserved = slots.filter((slot) => slot.status === 'RESERVED').length;
  const bookable = slots.filter((slot) => slot.status !== 'MAINTENANCE').length;

  const status =
    bookable === 0
      ? 'NOT_AVAILABLE'
      : occupied >= bookable
        ? 'OCCUPIED'
        : occupied > 0
          ? 'PARTIALLY_OCCUPIED'
          : reserved > 0
            ? 'RESERVED'
            : 'AVAILABLE';

  if (status !== unit.status) {
    await tx.unit.update({ where: { id: unitId }, data: { status } });
  }
}
