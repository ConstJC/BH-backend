import { Prisma } from '../../generated/prisma/client';

/**
 * Pure allocation of metered consumption to lease occupancy.
 *
 * No Prisma client, no clock, no I/O: the same input always gives the same
 * output, which is what lets a finalize re-run the calculation and refuse a
 * draft whose inputs have changed underneath it.
 *
 * Scope (U2): TARIFF pricing of submetered rooms. Provider bills, residual
 * splits and estimates are U3.
 */

const Decimal = Prisma.Decimal;
type Dec = Prisma.Decimal;

/** 'YYYY-MM-DD', already in the organization's calendar. */
export type LocalDate = string;

export type ShareDispositionValue =
  'BILL_TENANT' | 'DEPOSIT_DEDUCTION' | 'OWNER_ABSORBS';

export type CostSplitValue =
  'WHOLE_UNIT' | 'PER_OCCUPIED_SLOT' | 'PER_CAPACITY';

export type IntervalInput = {
  readingId: string;
  /** Date of the previous reading. The interval covers the days AFTER it. */
  after: LocalDate;
  /** Date of this reading, inclusive. */
  until: LocalDate;
  previous: string;
  current: string;
};

export type MeterInput = {
  meterId: string;
  unitId: string;
  unitName: string;
  multiplier: string;
  slotted: boolean;
  capacity: number;
  costSplitMode: CostSplitValue;
  /** The room's utility is covered by rent: never charged to a tenant. */
  included: boolean;
  intervals: IntervalInput[];
};

export type SegmentInput = {
  leaseId: string;
  unitId: string;
  slotId: string | null;
  from: LocalDate;
  to: LocalDate | null;
  /** LIVE leases get invoices; ENDED and CLOSED ones do not. */
  state: 'LIVE' | 'ENDED' | 'CLOSED';
};

export type AllocationInput = {
  policy: {
    rate: string;
    departedSharePolicy: ShareDispositionValue;
    departedAbsorbBelow: string;
  };
  meters: MeterInput[];
  segments: SegmentInput[];
};

export type ShareDraft = {
  unitId: string;
  leaseId: string | null;
  unitSlotId: string | null;
  meterId: string;
  readingId: string;
  segmentStart: LocalDate;
  segmentEnd: LocalDate;
  quantity: Dec;
  unitRate: Dec;
  amount: Dec;
  disposition: ShareDispositionValue;
  computation: {
    previous: string;
    current: string;
    multiplier: string;
    consumption: string;
    intervalDays: number;
    yourDays: string;
    rate: string;
    exact: string;
    billed: string;
  };
};

export type RunAlert = {
  code: 'VACANT_CONSUMPTION' | 'DEPARTED_UNBILLED' | 'READING_NEEDED';
  severity: 'INFO' | 'WARN' | 'BLOCK';
  subject: string;
};

export type AllocationResult = {
  shares: ShareDraft[];
  tenantBilled: Dec;
  ownerAbsorbed: Dec;
  alerts: RunAlert[];
};

export class AllocationInvariantError extends Error {}

const DAY_MS = 86_400_000;
const toDay = (date: LocalDate): number =>
  Date.parse(`${date}T00:00:00.000Z`) / DAY_MS;
const fromDay = (day: number): LocalDate =>
  new Date(day * DAY_MS).toISOString().slice(0, 10);

const byKey =
  <T>(key: (value: T) => string) =>
  (a: T, b: T) =>
    key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;

type Portion = {
  segment: SegmentInput | null;
  weight: Dec;
  first: number;
  last: number;
};

/**
 * Splits one reading interval into day-weighted portions: one per lease, plus
 * one for whatever nobody occupied.
 */
function portionsFor(
  meter: MeterInput,
  interval: IntervalInput,
  segments: SegmentInput[],
): { portions: Portion[]; days: number } {
  const start = toDay(interval.after) + 1;
  const end = toDay(interval.until);
  // A replacement can close and open a meter on one date; such an interval
  // still belongs to that day rather than to no day at all.
  const first = Math.min(start, end);
  const days = end - first + 1;

  const portions = new Map<string, Portion>();
  const give = (segment: SegmentInput | null, day: number, weight: Dec) => {
    const key = segment?.leaseId ?? '';
    const existing = portions.get(key);
    if (existing) {
      existing.weight = existing.weight.plus(weight);
      existing.last = day;
    } else {
      portions.set(key, { segment, weight, first: day, last: day });
    }
  };

  for (let day = first; day <= end; day += 1) {
    const present = segments.filter(
      (segment) =>
        toDay(segment.from) <= day &&
        (segment.to === null || toDay(segment.to) >= day),
    );
    const perCapacity = meter.slotted && meter.costSplitMode === 'PER_CAPACITY';
    const divisor = perCapacity
      ? Math.max(meter.capacity, present.length, 1)
      : Math.max(present.length, 1);
    const fraction = new Decimal(1).dividedBy(divisor);

    for (const segment of present) give(segment, day, fraction);

    const unclaimed = divisor - present.length;
    if (unclaimed > 0) give(null, day, fraction.times(unclaimed));
  }

  return {
    portions: [...portions.values()].sort(
      byKey((portion) => portion.segment?.leaseId ?? '~'),
    ),
    days,
  };
}

export function allocate(input: AllocationInput): AllocationResult {
  const rate = new Decimal(input.policy.rate);
  const absorbBelow = new Decimal(input.policy.departedAbsorbBelow);

  type Leaf = ShareDraft & { raw: Dec; tieKey: string };
  const leaves: Leaf[] = [];
  const alerts: RunAlert[] = [];

  const meters = [...input.meters].sort(
    byKey((meter) => `${meter.unitName}\u0000${meter.meterId}`),
  );

  for (const meter of meters) {
    const segments = input.segments
      .filter((segment) => segment.unitId === meter.unitId)
      .sort(byKey((segment) => segment.leaseId));

    for (const interval of [...meter.intervals].sort(byKey((i) => i.until))) {
      const consumption = new Decimal(interval.current)
        .minus(interval.previous)
        .times(meter.multiplier);
      if (consumption.isNegative()) {
        throw new AllocationInvariantError(
          `negative consumption on reading ${interval.readingId}`,
        );
      }
      if (consumption.isZero()) continue;

      const { portions, days } = portionsFor(meter, interval, segments);

      for (const portion of portions) {
        const quantity = consumption.times(portion.weight).dividedBy(days);
        // Ten places strips the noise of dividing by three without ever
        // being visible at centavo level.
        const raw = quantity.times(rate).toDecimalPlaces(10);
        const { segment } = portion;

        let disposition: ShareDispositionValue = 'BILL_TENANT';
        if (!segment || meter.included || segment.state === 'CLOSED') {
          disposition = 'OWNER_ABSORBS';
        } else if (segment.state === 'ENDED') {
          disposition = raw.lessThanOrEqualTo(absorbBelow)
            ? 'OWNER_ABSORBS'
            : input.policy.departedSharePolicy;
        }

        if (!segment && !meter.included) {
          alerts.push({
            code: 'VACANT_CONSUMPTION',
            severity: 'WARN',
            subject: `${meter.unitName}: ${quantity.toDecimalPlaces(4).toString()} used while vacant`,
          });
        }
        if (disposition === 'DEPOSIT_DEDUCTION') {
          alerts.push({
            code: 'DEPARTED_UNBILLED',
            severity: 'WARN',
            subject: `${meter.unitName}: ${raw.toFixed(2)} owed by a tenant whose lease ended; deduct it from the deposit by hand`,
          });
        }

        leaves.push({
          unitId: meter.unitId,
          leaseId: segment?.leaseId ?? null,
          unitSlotId: segment?.slotId ?? null,
          meterId: meter.meterId,
          readingId: interval.readingId,
          segmentStart: fromDay(portion.first),
          segmentEnd: fromDay(portion.last),
          quantity: quantity.toDecimalPlaces(4),
          unitRate: rate,
          amount: new Decimal(0),
          disposition,
          computation: {
            previous: interval.previous,
            current: interval.current,
            multiplier: meter.multiplier,
            consumption: consumption.toString(),
            intervalDays: days,
            yourDays: portion.weight.toDecimalPlaces(4).toString(),
            rate: rate.toFixed(4),
            exact: raw.toFixed(4),
            billed: '',
          },
          raw,
          tieKey: `${meter.unitName}\u0000${segment?.leaseId ?? '~'}\u0000${interval.until}\u0000${meter.meterId}`,
        });
      }
    }
  }

  roundLeaves(leaves);

  let tenantBilled = new Decimal(0);
  let ownerAbsorbed = new Decimal(0);
  // Working fields of the rounding pass stay out of the result.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const shares = leaves.map(({ raw: _raw, tieKey: _tieKey, ...share }) => {
    if (share.disposition === 'OWNER_ABSORBS') {
      ownerAbsorbed = ownerAbsorbed.plus(share.amount);
    } else {
      tenantBilled = tenantBilled.plus(share.amount);
    }
    share.computation.billed = share.amount.toFixed(2);
    return share;
  });

  return { shares, tenantBilled, ownerAbsorbed, alerts };
}

/**
 * Largest remainder, once, at the leaf: tenant shares add up to the rounded
 * total of their exact values, and none is more than a centavo from exact.
 */
function roundLeaves(
  leaves: { raw: Dec; tieKey: string; amount: Dec; disposition: string }[],
): void {
  const owed = leaves.filter((leaf) => leaf.disposition !== 'OWNER_ABSORBS');
  for (const leaf of leaves) {
    leaf.amount =
      leaf.disposition === 'OWNER_ABSORBS'
        ? leaf.raw.toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
        : leaf.raw.toDecimalPlaces(2, Decimal.ROUND_DOWN);
  }

  const target = owed
    .reduce((sum, leaf) => sum.plus(leaf.raw), new Decimal(0))
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const floored = owed.reduce(
    (sum, leaf) => sum.plus(leaf.amount),
    new Decimal(0),
  );
  let centavos = target.minus(floored).times(100).toNumber();

  const order = [...owed].sort((a, b) => {
    const remainder = b.raw.minus(b.amount).comparedTo(a.raw.minus(a.amount));
    if (remainder !== 0) return remainder;
    return a.tieKey < b.tieKey ? -1 : a.tieKey > b.tieKey ? 1 : 0;
  });

  for (const leaf of order) {
    if (centavos <= 0) break;
    leaf.amount = leaf.amount.plus('0.01');
    centavos -= 1;
  }

  if (centavos !== 0) {
    throw new AllocationInvariantError('rounding did not balance');
  }
}
