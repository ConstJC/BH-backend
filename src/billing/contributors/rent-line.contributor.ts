import { Injectable } from '@nestjs/common';
import { InvoiceLineType } from '../../generated/prisma/client';
import { money } from '../../common/money/money.util';
import { prorateRent } from '../../common/billing/proration.util';
import {
  isOnOrBefore,
  startOfDay,
} from '../../common/billing/billing-period.util';
import type {
  ContributionContext,
  InvoiceLineContributor,
  InvoiceLineDraft,
} from '../invoice-line-contributor';

export const RENT_SOURCE_TYPE = 'lease_rent_schedule';

/**
 * The only line contributor in Phase 1: rent, prorated where the period is
 * partly occupied.
 *
 * Rent is resolved from LEASE_RENT_SCHEDULE by date, never from
 * `leases.rentAmount`. That column is the opening rent only — reading it after
 * activation is what made a rent change silently rewrite history in v2.1,
 * because there was nowhere else for the old figure to live.
 */
@Injectable()
export class RentLineContributor implements InvoiceLineContributor {
  readonly name = 'rent';
  readonly sourceTypes = [RENT_SOURCE_TYPE];

  async contribute(context: ContributionContext): Promise<InvoiceLineDraft[]> {
    const { lease, period, tx } = context;

    // Rent in force during this period. Effective-dated, so a mid-period
    // increase does not retroactively change what was already billed.
    const schedule = await tx.leaseRentSchedule.findFirst({
      where: {
        leaseId: lease.id,
        effectiveFrom: { lte: period.periodEnd },
        OR: [
          { effectiveUntil: null },
          { effectiveUntil: { gte: period.periodStart } },
        ],
      },
      orderBy: { effectiveFrom: 'desc' },
    });

    // No schedule row means the lease was never activated, so no rent accrues.
    // Falling back to lease.rentAmount here would bill a lease that has not
    // started.
    if (!schedule) {
      return [];
    }

    // Rent stops on the day the tenant leaves — move-out or early termination,
    // whichever applies.
    const occupancyEnd = earliest(
      lease.moveOutDate,
      lease.terminatedAt ? startOfDay(lease.terminatedAt) : null,
      lease.endDate,
    );

    const prorated = prorateRent({
      monthlyRent: schedule.rentAmount,
      period,
      occupiedFrom: lease.moveInDate,
      occupiedTo: occupancyEnd,
      method: lease.prorationMethod,
    });

    if (prorated.billableDays === 0 || prorated.amount.isZero()) {
      return [];
    }

    const monthLabel = period.periodStart.toLocaleDateString('en-PH', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });

    if (prorated.isFullPeriod) {
      return [
        {
          lineType: InvoiceLineType.RENT,
          description: `Rent for ${monthLabel}`,
          quantity: money(1),
          unitRate: prorated.amount,
          amount: prorated.amount,
          sourceType: RENT_SOURCE_TYPE,
          sourceId: schedule.id,
        },
      ];
    }

    const from = formatDay(prorated.from);
    const to = formatDay(prorated.to);

    return [
      {
        lineType: InvoiceLineType.PRORATED_RENT,
        description:
          `Rent ${from}–${to} ` +
          `(${prorated.billableDays}/${prorated.periodDays} days)`,
        quantity: money(prorated.billableDays),
        unitRate: prorated.dailyRate,
        amount: prorated.amount,
        sourceType: RENT_SOURCE_TYPE,
        sourceId: schedule.id,
        periodStart: prorated.from,
        periodEnd: prorated.to,
      },
    ];
  }
}

function earliest(...dates: (Date | null | undefined)[]): Date | null {
  const present = dates.filter((date): date is Date => date != null);
  if (present.length === 0) return null;
  return present.reduce((soonest, date) =>
    isOnOrBefore(date, soonest) ? date : soonest,
  );
}

function formatDay(date: Date): string {
  return date.toLocaleDateString('en-PH', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}
