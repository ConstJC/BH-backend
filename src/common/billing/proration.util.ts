import { ProrationMethod } from '../../generated/prisma/client';
import {
  type BillingPeriod,
  daysBetweenInclusive,
  isOnOrAfter,
  isOnOrBefore,
  startOfDay,
} from './billing-period.util';
import { divide, lineAmount, type Money, money, round } from '../money/money.util';

/**
 * Proration for partial billing periods.
 *
 * v4 §Roadmap lists "Proration and late fees are modeled, not deferred to a
 * phase after OVERDUE ships" — v2.1 never mentioned proration at all, so a
 * tenant moving in on the 20th was billed a full month, and a lease ending
 * mid-period was billed for days after the tenant had gone.
 */
export type ProratedRent = {
  /** Days actually occupied within the period. */
  billableDays: number;
  /** Days in the full period, the denominator. */
  periodDays: number;
  /** Rent ÷ periodDays, at rate precision. This is the line's unitRate. */
  dailyRate: Money;
  /** billableDays × dailyRate, rounded once. */
  amount: Money;
  /** True when the whole period is billable, so the line is RENT not PRORATED_RENT. */
  isFullPeriod: boolean;
  /** The window actually billed, for the invoice line. */
  from: Date;
  to: Date;
};

/**
 * Prorates `monthlyRent` across the part of `period` between `occupiedFrom` and
 * `occupiedTo`.
 *
 * The daily rate is the period's own rent divided by the period's own length,
 * not by a fixed 30 — a 28-day February and a 31-day March each divide by
 * themselves, so twelve consecutive full periods sum to exactly twelve months
 * of rent.
 */
export function prorateRent(params: {
  monthlyRent: Money | number | string;
  period: BillingPeriod;
  /** Lease move-in, or the day rent starts accruing. */
  occupiedFrom?: Date | null;
  /** Lease move-out or termination date, inclusive. */
  occupiedTo?: Date | null;
  method?: ProrationMethod;
}): ProratedRent {
  const { period, method = ProrationMethod.DAILY } = params;
  const rent = money(params.monthlyRent as never);

  const periodStart = startOfDay(period.periodStart);
  const periodEnd = startOfDay(period.periodEnd);
  const periodDays = daysBetweenInclusive(periodStart, periodEnd);

  // Clip the occupancy window to the period.
  const from =
    params.occupiedFrom && isOnOrAfter(params.occupiedFrom, periodStart)
      ? startOfDay(params.occupiedFrom)
      : periodStart;
  const to =
    params.occupiedTo && isOnOrBefore(params.occupiedTo, periodEnd)
      ? startOfDay(params.occupiedTo)
      : periodEnd;

  // Occupancy that misses the period entirely bills nothing.
  if (!isOnOrBefore(from, to)) {
    return {
      billableDays: 0,
      periodDays,
      dailyRate: divide(rent, periodDays),
      amount: round(money(0)),
      isFullPeriod: false,
      from,
      to,
    };
  }

  const billableDays = daysBetweenInclusive(from, to);
  const isFullPeriod = billableDays === periodDays;
  const dailyRate = divide(rent, periodDays);

  // NONE means partial periods are billed in full — some landlords contract
  // that way, and the spec makes it an explicit choice rather than an accident.
  if (method === ProrationMethod.NONE || isFullPeriod) {
    return {
      billableDays,
      periodDays,
      dailyRate,
      amount: round(rent),
      isFullPeriod,
      from,
      to,
    };
  }

  return {
    billableDays,
    periodDays,
    dailyRate,
    amount: lineAmount(billableDays, dailyRate),
    isFullPeriod,
    from,
    to,
  };
}

/**
 * The late fee for an overdue balance, per the lease's terms.
 *
 * FLAT is a fixed amount; PERCENT is a percentage of what is still owed. A
 * zero or negative balance yields no fee, so a fully-settled invoice that
 * merely passed its due date is never charged.
 */
export function lateFee(params: {
  overdueBalance: Money | number | string;
  lateFeeType?: 'FLAT' | 'PERCENT' | null;
  lateFeeValue?: Money | number | string | null;
}): Money {
  const { lateFeeType, lateFeeValue } = params;
  if (!lateFeeType || lateFeeValue == null) {
    return round(money(0));
  }

  const balance = money(params.overdueBalance as never);
  if (balance.lessThanOrEqualTo(0)) {
    return round(money(0));
  }

  return lateFeeType === 'FLAT'
    ? round(money(lateFeeValue as never))
    : lineAmount(balance, divide(money(lateFeeValue as never), 100));
}
