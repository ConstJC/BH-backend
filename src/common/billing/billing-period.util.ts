/**
 * Billing-cycle date arithmetic, in the organization's timezone.
 *
 * Two v2.1 defects live here:
 *
 * 1. billingDay was capped at 28 "to avoid short months", which banned the
 *    30th, the 31st and month-end billing outright. v4 widens it to 1–31 and
 *    clamps to the month's last day instead, so a lease billed on the 31st
 *    bills on 28 February and on 31 March.
 * 2. All billing-day arithmetic ran in server time. An organization in
 *    Asia/Manila billing at 08:00 local would fire on the previous day for a
 *    UTC server, which silently shifts every due date by one.
 *
 * Dates here are calendar dates, held as UTC midnight so a Date round-trips
 * through a Postgres `date` column unchanged.
 */

/** A closed billing window: [start, end] inclusive, both calendar dates. */
export type BillingPeriod = {
  periodStart: Date;
  periodEnd: Date;
};

const MS_PER_DAY = 86_400_000;

export function utcDate(year: number, monthIndex: number, day: number): Date {
  return new Date(Date.UTC(year, monthIndex, day));
}

/** Strips any time component, keeping the calendar date in UTC. */
export function startOfDay(date: Date): Date {
  return utcDate(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

/**
 * The organization's default timezone, when a call site has no property group
 * to read one from. Matches property_groups.timezone's own default.
 */
export const DEFAULT_TIME_ZONE = 'Asia/Manila';

export function daysInMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

export function addDays(date: Date, days: number): Date {
  return new Date(startOfDay(date).getTime() + days * MS_PER_DAY);
}

/** Inclusive day count: the same date twice is one day, not zero. */
export function daysBetweenInclusive(from: Date, to: Date): number {
  const diff = startOfDay(to).getTime() - startOfDay(from).getTime();
  return Math.floor(diff / MS_PER_DAY) + 1;
}

export function isSameDay(a: Date, b: Date): boolean {
  return startOfDay(a).getTime() === startOfDay(b).getTime();
}

export function isOnOrBefore(a: Date, b: Date): boolean {
  return startOfDay(a).getTime() <= startOfDay(b).getTime();
}

/** Strictly before, by calendar date. */
export function isBefore(a: Date, b: Date): boolean {
  return startOfDay(a).getTime() < startOfDay(b).getTime();
}

export function isOnOrAfter(a: Date, b: Date): boolean {
  return startOfDay(a).getTime() >= startOfDay(b).getTime();
}

/**
 * The billing anchor for a given month, clamped to the month's length.
 *
 * billingDay 31 resolves to the 28th in February and the 30th in April, which
 * is what "bill on the last day" means for a month that has no 31st.
 */
export function resolveBillingDay(
  year: number,
  monthIndex: number,
  billingDay: number,
): Date {
  const clamped = Math.min(
    Math.max(billingDay, 1),
    daysInMonth(year, monthIndex),
  );
  return utcDate(year, monthIndex, clamped);
}

/**
 * The billing period containing `onDate` for a lease with this billing day.
 *
 * A cycle runs from one billing anchor to the day before the next, so a lease
 * billed on the 15th has periods 15 Jan – 14 Feb, 15 Feb – 14 Mar, and so on.
 */
export function periodContaining(
  onDate: Date,
  billingDay: number,
): BillingPeriod {
  const date = startOfDay(onDate);
  const anchorThisMonth = resolveBillingDay(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    billingDay,
  );

  const periodStart = isOnOrAfter(date, anchorThisMonth)
    ? anchorThisMonth
    : resolveBillingDay(
        date.getUTCFullYear(),
        date.getUTCMonth() - 1,
        billingDay,
      );

  return {
    periodStart,
    periodEnd: addDays(nextPeriodStart(periodStart, billingDay), -1),
  };
}

/**
 * The period start to store on the deposit-and-advance invoice written when a
 * lease is committed.
 *
 * That invoice shares the invoices table, and UNIQUE(leaseId, periodStart)
 * allows one invoice per start date. Committing on a day that is also a billing
 * anchor would take the slot of the rent invoice for that cycle, and assembly
 * would then skip the cycle (no rent, no add-ons). Stepping back one day cannot
 * collide: anchors are a month apart.
 */
export function upfrontInvoiceStart(
  committedOn: Date,
  billingDay: number,
): Date {
  const date = startOfDay(committedOn);
  const anchor = resolveBillingDay(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    billingDay,
  );
  return isSameDay(date, anchor) ? addDays(date, -1) : date;
}

/** The next cycle's anchor after `periodStart`. */
export function nextPeriodStart(periodStart: Date, billingDay: number): Date {
  return resolveBillingDay(
    periodStart.getUTCFullYear(),
    periodStart.getUTCMonth() + 1,
    billingDay,
  );
}

/** The cycle that follows `period`. */
export function nextPeriod(
  period: BillingPeriod,
  billingDay: number,
): BillingPeriod {
  const periodStart = nextPeriodStart(period.periodStart, billingDay);
  return {
    periodStart,
    periodEnd: addDays(nextPeriodStart(periodStart, billingDay), -1),
  };
}

/**
 * The first billing period of a lease: the full cycle containing the move-in.
 *
 * Deliberately the *whole* cycle, not a stub running from the move-in day.
 * Proration belongs on the invoice line, not in the period bounds — a period
 * truncated to the 17 days actually occupied would make the daily rate
 * rent ÷ 17 and bill a full month's rent for half a month. The period stays
 * 1–31 July, and the line reads "Rent 15–31 July 2026 (17/31 days)".
 *
 * Keeping periods anchored on billingDay is also what makes
 * UNIQUE(leaseId, periodStart) a reliable idempotency guard for the worker.
 */
export function firstPeriod(
  moveInDate: Date,
  billingDay: number,
): BillingPeriod {
  return periodContaining(moveInDate, billingDay);
}

/**
 * Every period from the lease's first up to and including the one containing
 * `throughDate`. Used by the billing worker to backfill a missed window rather
 * than skipping it.
 */
export function periodsThrough(
  moveInDate: Date,
  billingDay: number,
  throughDate: Date,
  maxPeriods = 240,
): BillingPeriod[] {
  const periods: BillingPeriod[] = [];
  let period = firstPeriod(moveInDate, billingDay);

  while (
    isOnOrBefore(period.periodStart, throughDate) &&
    periods.length < maxPeriods
  ) {
    periods.push(period);
    period = nextPeriod(period, billingDay);
  }

  return periods;
}

/**
 * When the invoice is due: the day the period opens, plus any agreed offset.
 *
 * Grace is deliberately *not* folded in here. The spec treats them as two
 * things — "set dueDate" happens at issue, and "grace period elapsed" is what
 * moves an invoice to OVERDUE — and the tenant needs to see both: rent due on
 * the 1st, late after the 4th. Folding grace into dueDate would show the
 * tenant a due date four days later than the lease says.
 */
export function dueDateFor(
  period: BillingPeriod,
  dueDaysAfterPeriodStart = 0,
): Date {
  return addDays(period.periodStart, dueDaysAfterPeriodStart);
}

/**
 * The due date to stamp on an invoice at issue.
 *
 * Normally the period's first day. The first cycle of a mid-cycle move-in
 * covers the whole month, so its first day can fall before the tenant moved
 * in; a bill cannot be due before the lease starts, so it is due on move-in.
 */
export function invoiceDueDate(
  period: BillingPeriod,
  moveInDate?: Date | null,
): Date {
  const due = dueDateFor(period);
  return moveInDate && moveInDate.getTime() > due.getTime() ? moveInDate : due;
}

/**
 * The first day an unpaid invoice counts as overdue: due date + grace days.
 *
 * The overdue scan compares against this, so it covers every unpaid issued
 * invoice rather than only those whose billing day happens to be today.
 */
export function overdueOnOrAfter(dueDate: Date, gracePeriodDays: number): Date {
  return addDays(dueDate, gracePeriodDays + 1);
}

/** The day a DRAFT invoice auto-issues, giving metered readings time to land. */
export function cutoffDateFor(
  period: BillingPeriod,
  billingCutoffDays: number,
): Date {
  return addDays(period.periodStart, billingCutoffDays);
}

/**
 * "Now" as a calendar date in an IANA timezone.
 *
 * Every billing decision must be made against the organization's local date.
 * `en-CA` formats as YYYY-MM-DD, which parses back as a UTC calendar date.
 */
export function todayInTimezone(
  timezone: string = DEFAULT_TIME_ZONE,
  now: Date = new Date(),
): Date {
  const formatted = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  return new Date(`${formatted}T00:00:00.000Z`);
}
