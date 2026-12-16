import { Injectable } from '@nestjs/common';
import {
  InvoiceLineType,
  LeaseStatus,
  Prisma,
} from '../../generated/prisma/client';
import { money, round } from '../../common/money/money.util';
import { prorateRent } from '../../common/billing/proration.util';
import type {
  ContributionContext,
  InvoiceLineContributor,
  InvoiceLineDraft,
} from '../../billing/invoice-line-contributor';
import { addDays } from '../utility-dates';

export const ADDON_SOURCE_TYPE = 'unit_addon';

/** Monthly flat fees and amenities assigned to the lease's unit or bed. */
@Injectable()
export class AddonFlatContributor implements InvoiceLineContributor {
  readonly name = 'addon-flat';
  readonly sourceTypes = [ADDON_SOURCE_TYPE];

  async contribute({
    lease,
    period,
    tx,
  }: ContributionContext): Promise<InvoiceLineDraft[]> {
    const addons = await tx.unitAddon.findMany({
      where: {
        unitId: lease.unitId,
        isIncluded: false,
        OR: [{ unitSlotId: null }, { unitSlotId: lease.unitSlotId }],
        effectiveFrom: { lte: period.periodEnd },
        AND: [
          {
            OR: [
              { effectiveUntil: null },
              { effectiveUntil: { gte: period.periodStart } },
            ],
          },
        ],
        addonCatalog: {
          billingType: { in: ['FLAT_FEE', 'FIXED_AMENITY'] },
        },
      },
      orderBy: [{ effectiveFrom: 'asc' }, { id: 'asc' }],
      include: {
        addonCatalog: true,
        unit: { select: { occupancyMode: true, capacity: true } },
      },
    });
    if (addons.length === 0) return [];

    const leaseEnd = min(lease.moveOutDate, lease.terminatedAt, lease.endDate);
    const lines: InvoiceLineDraft[] = [];

    for (const addon of addons) {
      const frequency = addon.addonCatalog.billingFrequency;
      if (frequency && frequency !== 'MONTHLY') continue;
      const rate = addon.rate ?? addon.addonCatalog.defaultRate;
      if (!rate || rate.lessThanOrEqualTo(0)) continue;

      const from = max(lease.moveInDate, addon.effectiveFrom)!;
      const to = min(leaseEnd, addon.effectiveUntil);
      const prorated = prorateRent({
        monthlyRent: rate,
        period,
        occupiedFrom: from,
        occupiedTo: to,
        method: lease.prorationMethod,
      });
      if (prorated.billableDays === 0) continue;

      let amount = prorated.amount;
      let detail = prorated.isFullPeriod
        ? ''
        : ` (${prorated.billableDays}/${prorated.periodDays} days)`;

      if (addon.chargeBasis === 'PER_OCCUPANT') {
        const counts = await tx.leaseOccupantCount.findMany({
          where: { leaseId: lease.id },
          orderBy: { effectiveFrom: 'asc' },
        });
        const countOn = (date: Date) =>
          counts.findLast((row) => row.effectiveFrom <= date)?.occupantCount ??
          1;
        if (lease.prorationMethod === 'NONE') {
          const count = countOn(prorated.from);
          amount = round(money(rate).times(count));
          detail = ` × ${count}`;
        } else {
          let personDays = 0;
          for (let d = prorated.from; d <= prorated.to; d = addDays(d, 1)) {
            personDays += countOn(d);
          }
          amount = round(
            money(rate).times(personDays).dividedBy(prorated.periodDays),
          );
          detail = ` (${personDays} person-days of ${prorated.periodDays})`;
        }
      } else if (addon.unit.occupancyMode === 'SLOTTED' && !addon.unitSlotId) {
        // One fee for the whole room, shared so it is collected once.
        const divisor =
          addon.costSplitMode === 'PER_CAPACITY'
            ? addon.unit.capacity
            : await tx.lease.count({
                where: { unitId: lease.unitId, status: LeaseStatus.ACTIVE },
              });
        const share = Math.max(divisor, 1);
        amount = amount
          .dividedBy(share)
          .toDecimalPlaces(2, Prisma.Decimal.ROUND_DOWN);
        detail += ` (1/${share} share)`;
      }

      if (amount.lessThanOrEqualTo(0)) continue;
      lines.push({
        lineType:
          addon.addonCatalog.billingType === 'FIXED_AMENITY'
            ? InvoiceLineType.ADDON_AMENITY
            : InvoiceLineType.ADDON_FLAT,
        description: `${addon.addonCatalog.name}${detail}`,
        quantity: money(1),
        unitRate: amount,
        amount,
        sourceType: ADDON_SOURCE_TYPE,
        sourceId: addon.id,
        periodStart: prorated.from,
        periodEnd: prorated.to,
      });
    }
    return lines;
  }
}

function min(...dates: (Date | null | undefined)[]): Date | null {
  const present = dates.filter((d): d is Date => d != null);
  return present.sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
}

function max(...dates: (Date | null | undefined)[]): Date | null {
  const present = dates.filter((d): d is Date => d != null);
  return present.sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
}
