import {
  addDays,
  cutoffDateFor,
  daysBetweenInclusive,
  daysInMonth,
  dueDateFor,
  firstPeriod,
  invoiceDueDate,
  isOnOrAfter,
  isOnOrBefore,
  isSameDay,
  nextPeriod,
  overdueOnOrAfter,
  periodContaining,
  periodsThrough,
  resolveBillingDay,
  startOfDay,
  todayInTimezone,
  DEFAULT_TIME_ZONE,
  utcDate,
  upfrontInvoiceStart,
} from './billing-period.util';

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const iso = (date: Date) => date.toISOString().slice(0, 10);

describe('billing period arithmetic', () => {
  describe('resolveBillingDay', () => {
    it('clamps a 31st billing day to the last day of a short month', () => {
      // v2.1 capped billingDay at 28 to dodge this. v4 clamps instead, so
      // month-end billing is expressible.
      expect(iso(resolveBillingDay(2026, 1, 31))).toBe('2026-02-28'); // Feb
      expect(iso(resolveBillingDay(2026, 3, 31))).toBe('2026-04-30'); // Apr
      expect(iso(resolveBillingDay(2026, 2, 31))).toBe('2026-03-31'); // Mar
    });

    it('handles February in a leap year', () => {
      expect(daysInMonth(2028, 1)).toBe(29);
      expect(iso(resolveBillingDay(2028, 1, 30))).toBe('2028-02-29');
    });

    it('clamps out-of-range input rather than producing a wild date', () => {
      expect(iso(resolveBillingDay(2026, 0, 0))).toBe('2026-01-01');
      expect(iso(resolveBillingDay(2026, 0, 99))).toBe('2026-01-31');
    });
  });

  describe('periodContaining', () => {
    it('runs from one anchor to the day before the next', () => {
      const period = periodContaining(d('2026-09-20'), 15);
      expect(iso(period.periodStart)).toBe('2026-09-15');
      expect(iso(period.periodEnd)).toBe('2026-10-14');
    });

    it('falls back to the previous month before this month’s anchor', () => {
      const period = periodContaining(d('2026-09-03'), 15);
      expect(iso(period.periodStart)).toBe('2026-08-15');
      expect(iso(period.periodEnd)).toBe('2026-09-14');
    });

    it('treats the anchor day itself as the start of the new period', () => {
      const period = periodContaining(d('2026-09-15'), 15);
      expect(iso(period.periodStart)).toBe('2026-09-15');
    });

    it('gives a first-of-month lease a calendar month', () => {
      const period = periodContaining(d('2026-09-10'), 1);
      expect(iso(period.periodStart)).toBe('2026-09-01');
      expect(iso(period.periodEnd)).toBe('2026-09-30');
    });

    it('rolls a January anchor back into the previous year', () => {
      const period = periodContaining(d('2026-01-05'), 15);
      expect(iso(period.periodStart)).toBe('2025-12-15');
      expect(iso(period.periodEnd)).toBe('2026-01-14');
    });
  });

  describe('nextPeriod', () => {
    it('advances a month-end lease across a short month without drifting', () => {
      // The trap: clamping to Feb 28 must not pin every later period to the
      // 28th. The anchor stays 31 and re-resolves each month.
      let period = periodContaining(d('2026-01-31'), 31);
      expect(iso(period.periodStart)).toBe('2026-01-31');
      expect(iso(period.periodEnd)).toBe('2026-02-27');

      period = nextPeriod(period, 31);
      expect(iso(period.periodStart)).toBe('2026-02-28');
      expect(iso(period.periodEnd)).toBe('2026-03-30');

      period = nextPeriod(period, 31);
      expect(iso(period.periodStart)).toBe('2026-03-31');
      expect(iso(period.periodEnd)).toBe('2026-04-29');
    });

    it('advances across a year boundary', () => {
      const period = nextPeriod(periodContaining(d('2026-12-01'), 1), 1);
      expect(iso(period.periodStart)).toBe('2027-01-01');
      expect(iso(period.periodEnd)).toBe('2027-01-31');
    });
  });

  describe('firstPeriod', () => {
    it('is the full cycle containing the move-in, not a stub', () => {
      // A stub period would make the daily rate rent ÷ 17 and bill a full
      // month's rent for half a month. Proration belongs on the line.
      const partial = firstPeriod(d('2026-07-20'), 1);
      expect(iso(partial.periodStart)).toBe('2026-07-01');
      expect(iso(partial.periodEnd)).toBe('2026-07-31');
    });

    it('handles a move-in on the billing anchor', () => {
      const aligned = firstPeriod(d('2026-07-15'), 15);
      expect(iso(aligned.periodStart)).toBe('2026-07-15');
      expect(iso(aligned.periodEnd)).toBe('2026-08-14');
    });
  });

  describe('periodsThrough', () => {
    it('backfills every missed period rather than skipping to today', () => {
      // This is what makes a worker that missed its window recoverable.
      const periods = periodsThrough(d('2026-06-01'), 1, d('2026-09-15'));
      expect(periods.map((p) => iso(p.periodStart))).toEqual([
        '2026-06-01',
        '2026-07-01',
        '2026-08-01',
        '2026-09-01',
      ]);
    });

    it('anchors periods on the billing day even for a mid-cycle move-in', () => {
      // Re-running the worker must produce the same periodStart values, or
      // UNIQUE(leaseId, periodStart) stops being an idempotency guard.
      const periods = periodsThrough(d('2026-06-20'), 1, d('2026-08-05'));
      expect(periods.map((p) => iso(p.periodStart))).toEqual([
        '2026-06-01',
        '2026-07-01',
        '2026-08-01',
      ]);
    });

    it('returns one period when the lease started this cycle', () => {
      const periods = periodsThrough(d('2026-09-01'), 1, d('2026-09-15'));
      expect(periods).toHaveLength(1);
    });

    it('returns nothing for a lease that has not started', () => {
      expect(periodsThrough(d('2026-12-01'), 1, d('2026-09-15'))).toEqual([]);
    });

    it('stops at the guard rail instead of looping forever', () => {
      const periods = periodsThrough(d('1990-01-01'), 1, d('2026-09-15'), 12);
      expect(periods).toHaveLength(12);
    });
  });

  describe('due, grace and cutoff dates', () => {
    it('defaults the due date to the day the period opens', () => {
      const period = periodContaining(d('2026-09-10'), 1);
      expect(iso(dueDateFor(period))).toBe('2026-09-01');
      expect(iso(dueDateFor(period, 4))).toBe('2026-09-05');
    });

    it('is due on move-in when the first cycle opened before the tenant arrived', () => {
      // Moves in 25 Nov; the first invoice covers the whole November cycle.
      const period = periodContaining(d('2026-11-25'), 1);
      expect(iso(invoiceDueDate(period, d('2026-11-25')))).toBe('2026-11-25');
    });

    it('keeps the period start when the move-in is on or before it', () => {
      const period = periodContaining(d('2026-11-25'), 1);
      expect(iso(invoiceDueDate(period, d('2026-11-01')))).toBe('2026-11-01');
      expect(iso(invoiceDueDate(period, d('2026-10-20')))).toBe('2026-11-01');
      expect(iso(invoiceDueDate(period, null))).toBe('2026-11-01');
    });

    it('keeps grace separate from the due date the tenant is shown', () => {
      // Rent due on the 1st, late from the 5th with three grace days. Folding
      // grace into dueDate would show a due date the lease does not state.
      const period = periodContaining(d('2026-09-10'), 1);
      const dueDate = dueDateFor(period);
      expect(iso(overdueOnOrAfter(dueDate, 3))).toBe('2026-09-05');
      expect(iso(overdueOnOrAfter(dueDate, 0))).toBe('2026-09-02');
    });

    it('sets the cutoff so metered readings have a window to land', () => {
      const period = periodContaining(d('2026-09-10'), 1);
      expect(iso(cutoffDateFor(period, 3))).toBe('2026-09-04');
    });
  });

  describe('day helpers', () => {
    it('counts inclusive days, so one date twice is one day', () => {
      expect(daysBetweenInclusive(d('2026-09-01'), d('2026-09-01'))).toBe(1);
      expect(daysBetweenInclusive(d('2026-09-01'), d('2026-09-30'))).toBe(30);
      expect(daysBetweenInclusive(d('2026-02-01'), d('2026-02-28'))).toBe(28);
    });

    it('adds and subtracts days across month boundaries', () => {
      expect(iso(addDays(d('2026-08-31'), 1))).toBe('2026-09-01');
      expect(iso(addDays(d('2026-09-01'), -1))).toBe('2026-08-31');
    });

    it('strips a time component so a Date round-trips a date column', () => {
      expect(
        startOfDay(new Date('2026-09-15T23:45:00.000Z')).toISOString(),
      ).toBe('2026-09-15T00:00:00.000Z');
    });

    it('compares calendar dates, ignoring time', () => {
      expect(isSameDay(new Date('2026-09-15T01:00:00Z'), d('2026-09-15'))).toBe(
        true,
      );
      expect(isOnOrBefore(d('2026-09-15'), d('2026-09-15'))).toBe(true);
      expect(isOnOrAfter(d('2026-09-15'), d('2026-09-15'))).toBe(true);
      expect(isOnOrBefore(d('2026-09-16'), d('2026-09-15'))).toBe(false);
    });

    it('builds a UTC calendar date', () => {
      expect(utcDate(2026, 8, 15).toISOString()).toBe(
        '2026-09-15T00:00:00.000Z',
      );
    });
  });

  describe('todayInTimezone', () => {
    it('uses the organization’s local date, not the server’s', () => {
      // 15 Sep 23:30 UTC is already 16 Sep in Manila (UTC+8). Billing in
      // server time would fire a day early for every Philippine landlord.
      const instant = new Date('2026-09-15T23:30:00.000Z');
      expect(iso(todayInTimezone('Asia/Manila', instant))).toBe('2026-09-16');
      expect(iso(todayInTimezone('UTC', instant))).toBe('2026-09-15');
    });

    it('handles a timezone behind UTC', () => {
      const instant = new Date('2026-09-16T02:00:00.000Z');
      expect(iso(todayInTimezone('America/Los_Angeles', instant))).toBe(
        '2026-09-15',
      );
    });

    it('defaults to the organization default zone, not UTC', () => {
      // The bug this guards: a lease committed at 00:40 Manila on 9 September
      // produced an invoice dated the 8th and already past due, because the
      // caller reached for startOfDay(new Date()) instead of this.
      const instant = new Date('2026-09-08T16:40:00.000Z');
      expect(iso(todayInTimezone(undefined, instant))).toBe('2026-09-09');
      expect(iso(startOfDay(instant))).toBe('2026-09-08');
      expect(DEFAULT_TIME_ZONE).toBe('Asia/Manila');
    });

    it('defaults to the current instant when none is given', () => {
      // The worker calls this with no argument on every tick.
      const today = todayInTimezone('Asia/Manila');
      expect(today.toISOString()).toMatch(/T00:00:00\.000Z$/);
    });
  });
});

describe('upfrontInvoiceStart', () => {
  const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

  it('keeps the commit date when it is not a billing anchor', () => {
    expect(upfrontInvoiceStart(d('2026-10-25'), 1).toISOString()).toBe(
      '2026-10-25T00:00:00.000Z',
    );
  });

  it('steps back a day when the commit date is a billing anchor', () => {
    // Committing on the first of a billing-day-1 cycle would otherwise take the
    // slot of that month's rent invoice.
    expect(upfrontInvoiceStart(d('2026-11-01'), 1).toISOString()).toBe(
      '2026-10-31T00:00:00.000Z',
    );
  });

  it('follows a clamped anchor, such as billing day 31 in February', () => {
    expect(upfrontInvoiceStart(d('2027-02-28'), 31).toISOString()).toBe(
      '2027-02-27T00:00:00.000Z',
    );
  });

  it('never lands on a rent period start for any day of the month', () => {
    for (const billingDay of [1, 15, 28, 31]) {
      const starts = new Set(
        periodsThrough(d('2026-11-01'), billingDay, d('2027-03-31')).map((p) =>
          p.periodStart.toISOString(),
        ),
      );
      for (let day = 0; day < 120; day++) {
        const committed = new Date(
          d('2026-10-20').getTime() + day * 86_400_000,
        );
        expect(
          starts.has(upfrontInvoiceStart(committed, billingDay).toISOString()),
        ).toBe(false);
      }
    }
  });
});
