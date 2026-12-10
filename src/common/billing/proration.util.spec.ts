import { add, type Money } from '../money/money.util';
import {
  firstPeriod,
  nextPeriod,
  periodContaining,
} from './billing-period.util';
import { lateFee, prorateRent } from './proration.util';

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describe('proration', () => {
  describe('first period', () => {
    it('bills only the days occupied after a mid-month move-in', () => {
      // Bed 2 at ₱3,500/month, billingDay 1, moved in 15 July: the period is
      // the whole of July and the daily rate divides by 31, not by 17.
      const period = firstPeriod(d('2026-07-15'), 1);
      const result = prorateRent({
        monthlyRent: '3500.00',
        period,
        occupiedFrom: d('2026-07-15'),
      });

      expect(result.periodDays).toBe(31);
      expect(result.billableDays).toBe(17);
      expect(result.isFullPeriod).toBe(false);
      expect(result.dailyRate.toString()).toBe('112.9032');
      expect(result.amount.toString()).toBe('1919.35');
      // The line records the window actually billed.
      expect(result.from.toISOString().slice(0, 10)).toBe('2026-07-15');
      expect(result.to.toISOString().slice(0, 10)).toBe('2026-07-31');
    });

    it('never bills more than a full month for a short first period', () => {
      // The bug a stub period would cause: 17/17 days = a full month's rent
      // for 17 days of occupancy.
      const period = firstPeriod(d('2026-07-15'), 1);
      const prorated = prorateRent({
        monthlyRent: '3500.00',
        period,
        occupiedFrom: d('2026-07-15'),
      });
      expect(prorated.amount.lessThan('3500.00')).toBe(true);
    });

    it('bills a full period when move-in lands on the billing anchor', () => {
      const period = firstPeriod(d('2026-09-01'), 1);
      const result = prorateRent({
        monthlyRent: '12000.00',
        period,
        occupiedFrom: d('2026-09-01'),
      });

      expect(result.isFullPeriod).toBe(true);
      expect(result.amount.toString()).toBe('12000');
    });
  });

  describe('final period', () => {
    it('stops billing on the move-out date', () => {
      // Terminated 15 June: the tenant must not be billed to the 30th.
      const period = periodContaining(d('2026-06-10'), 1);
      const result = prorateRent({
        monthlyRent: '9500.00',
        period,
        occupiedTo: d('2026-06-15'),
      });

      expect(result.periodDays).toBe(30);
      expect(result.billableDays).toBe(15);
      expect(result.amount.toString()).toBe('4750');
    });

    it('bills nothing when the tenant left before the period opened', () => {
      const period = periodContaining(d('2026-07-10'), 1);
      const result = prorateRent({
        monthlyRent: '9500.00',
        period,
        occupiedTo: d('2026-06-15'),
      });

      expect(result.billableDays).toBe(0);
      expect(result.amount.toString()).toBe('0');
    });
  });

  it('bills a single day for a same-day move-in and move-out', () => {
    const period = periodContaining(d('2026-09-10'), 1);
    const result = prorateRent({
      monthlyRent: '3000.00',
      period,
      occupiedFrom: d('2026-09-10'),
      occupiedTo: d('2026-09-10'),
    });

    expect(result.billableDays).toBe(1);
    expect(result.amount.toString()).toBe('100');
  });

  it('divides by the period’s own length, not a fixed 30', () => {
    // February must divide by 28, or twelve full periods will not sum to a
    // year of rent.
    const february = periodContaining(d('2026-02-10'), 1);
    const result = prorateRent({
      monthlyRent: '2800.00',
      period: february,
      occupiedFrom: d('2026-02-15'),
    });

    expect(result.periodDays).toBe(28);
    expect(result.dailyRate.toString()).toBe('100');
    expect(result.amount.toString()).toBe('1400');
  });

  it('sums twelve full periods to exactly twelve months of rent', () => {
    let period = periodContaining(d('2026-01-01'), 1);
    const amounts: Money[] = [];
    for (let i = 0; i < 12; i += 1) {
      amounts.push(prorateRent({ monthlyRent: '12000.00', period }).amount);
      period = nextPeriod(period, 1);
    }
    expect(add(...amounts).toString()).toBe('144000');
  });

  it('bills a partial period in full when proration is NONE', () => {
    // Some landlords contract this way; v4 makes it an explicit choice.
    const period = periodContaining(d('2026-09-10'), 1);
    const result = prorateRent({
      monthlyRent: '12000.00',
      period,
      occupiedFrom: d('2026-09-20'),
      method: 'NONE',
    });

    expect(result.billableDays).toBe(11);
    expect(result.isFullPeriod).toBe(false);
    expect(result.amount.toString()).toBe('12000');
  });

  it('ignores an occupancy window wider than the period', () => {
    const period = periodContaining(d('2026-09-10'), 1);
    const result = prorateRent({
      monthlyRent: '12000.00',
      period,
      occupiedFrom: d('2026-01-01'),
      occupiedTo: d('2027-01-01'),
    });

    expect(result.isFullPeriod).toBe(true);
    expect(result.amount.toString()).toBe('12000');
  });
});

describe('late fee', () => {
  it('charges a flat fee per the lease terms', () => {
    // Jose's bed lease carries a ₱200 flat late fee.
    expect(
      lateFee({
        overdueBalance: '3800.00',
        lateFeeType: 'FLAT',
        lateFeeValue: 200,
      }).toString(),
    ).toBe('200');
  });

  it('charges a percentage of what is still owed', () => {
    // Ana's lease carries 2% of the overdue balance.
    expect(
      lateFee({
        overdueBalance: '12500.00',
        lateFeeType: 'PERCENT',
        lateFeeValue: 2,
      }).toString(),
    ).toBe('250');
  });

  it('charges nothing when the lease has no late-fee terms', () => {
    expect(lateFee({ overdueBalance: '12500.00' }).toString()).toBe('0');
    expect(
      lateFee({
        overdueBalance: '12500.00',
        lateFeeType: 'PERCENT',
        lateFeeValue: null,
      }).toString(),
    ).toBe('0');
  });

  it('charges nothing on a settled invoice that merely passed its due date', () => {
    expect(
      lateFee({
        overdueBalance: '0.00',
        lateFeeType: 'FLAT',
        lateFeeValue: 200,
      }).toString(),
    ).toBe('0');
    expect(
      lateFee({
        overdueBalance: '-50.00',
        lateFeeType: 'PERCENT',
        lateFeeValue: 2,
      }).toString(),
    ).toBe('0');
  });

  it('rounds a percentage fee to centavos', () => {
    expect(
      lateFee({
        overdueBalance: '7127.00',
        lateFeeType: 'PERCENT',
        lateFeeValue: '1.5',
      }).toString(),
    ).toBe('106.91');
  });
});
