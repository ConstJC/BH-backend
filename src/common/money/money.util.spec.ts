import {
  add,
  compare,
  divide,
  isNegative,
  isZero,
  lineAmount,
  max,
  min,
  money,
  multiply,
  round,
  splitEvenly,
  subtract,
  toNumber,
  ZERO,
} from './money.util';

/**
 * Gate 1: "100% on money arithmetic." These are the cases that actually go
 * wrong in a rent ledger, not a tour of the Decimal API.
 */
describe('money arithmetic', () => {
  describe('add', () => {
    it('does not drift the way float addition does', () => {
      // The canonical float failure: 0.1 + 0.2 === 0.30000000000000004
      expect(add('0.1', '0.2').toString()).toBe('0.3');
    });

    it('sums invoice lines to exactly the invoice total', () => {
      // The August invoice from the seed: rent + electricity + water + wifi + fee
      const lines = ['11500.00', '1633.00', '294.00', '500.00', '200.00'];
      expect(add(...lines).toString()).toBe('14127');
    });

    it('sums a long tail of centavos without accumulating error', () => {
      const lines = Array.from({ length: 1000 }, () => '0.01');
      expect(add(...lines).toString()).toBe('10');
    });

    it('returns zero for no arguments', () => {
      expect(add().toString()).toBe('0');
      expect(ZERO.toString()).toBe('0');
    });
  });

  it('subtracts to the invoice balance the database computes', () => {
    // total 14127.00 - amountPaid 7000.00, matching invoices.balance
    expect(subtract('14127.00', '7000.00').toString()).toBe('7127');
  });

  it('multiplies a percentage without float error', () => {
    // 2% late fee on 12500 — 12500 * 0.02 in floats is 250.00000000000003
    expect(multiply('12500.00', '0.02').toString()).toBe('250');
  });

  describe('lineAmount', () => {
    it('rounds once at the end, not on the rate first', () => {
      // 142 kWh at 11.505: rounding the rate to 11.51 first gives 1634.42,
      // which is 71 centavos more than the meter actually read.
      expect(lineAmount(142, '11.505').toString()).toBe('1633.71');
    });

    it('computes the seeded electricity line', () => {
      expect(lineAmount(142, '11.5').toString()).toBe('1633');
    });

    it('handles a prorated line at full rate precision', () => {
      // 17 days at 3500/31 per day
      const dailyRate = divide('3500', 31);
      expect(dailyRate.toString()).toBe('112.9032');
      expect(lineAmount(17, dailyRate).toString()).toBe('1919.35');
    });
  });

  describe('divide', () => {
    it('keeps four decimal places for a daily rate', () => {
      expect(divide('12000', 31).toString()).toBe('387.0968');
    });

    it('refuses to divide by zero rather than returning Infinity', () => {
      expect(() => divide('100', 0)).toThrow(/Division by zero/);
    });
  });

  describe('splitEvenly', () => {
    it('splits a shared meter so the shares sum to exactly the reading', () => {
      // Naive division gives 333.33 x 3 = 999.99 and loses a centavo.
      const shares = splitEvenly('1000.00', 3);
      expect(shares.map((s) => s.toString())).toEqual([
        '333.34',
        '333.33',
        '333.33',
      ]);
      expect(add(...shares).toString()).toBe('1000');
    });

    it('splits evenly when it divides exactly', () => {
      const shares = splitEvenly('1200.00', 4);
      expect(shares.map((s) => s.toString())).toEqual([
        '300',
        '300',
        '300',
        '300',
      ]);
    });

    it('splits the seeded dorm electricity across two occupied beds', () => {
      // 212 kWh x 11.50 = 2438.00 across Bed 1 and Bed 2
      const total = lineAmount(212, '11.5');
      expect(total.toString()).toBe('2438');
      const shares = splitEvenly(total, 2);
      expect(shares.map((s) => s.toString())).toEqual(['1219', '1219']);
    });

    it('never invents money when splitting an odd centavo across many parts', () => {
      const shares = splitEvenly('0.05', 4);
      expect(add(...shares).toString()).toBe('0.05');
      expect(shares).toHaveLength(4);
    });

    it('preserves sign when splitting a credit', () => {
      const shares = splitEvenly('-100.00', 3);
      expect(add(...shares).toString()).toBe('-100');
    });

    it('rejects a nonsensical number of parts', () => {
      expect(() => splitEvenly('100', 0)).toThrow(/Cannot split money/);
      expect(() => splitEvenly('100', -2)).toThrow(/Cannot split money/);
      expect(() => splitEvenly('100', 1.5)).toThrow(/Cannot split money/);
    });

    it('returns the whole amount for a single part', () => {
      expect(splitEvenly('999.99', 1).map((s) => s.toString())).toEqual([
        '999.99',
      ]);
    });
  });

  describe('round', () => {
    it('rounds half away from zero, the receipt convention', () => {
      expect(round(money('0.005')).toString()).toBe('0.01');
      expect(round(money('2.345')).toString()).toBe('2.35');
    });

    it('rounds a rate to four places when asked', () => {
      expect(round(money('11.50505'), 4).toString()).toBe('11.5051');
    });
  });

  describe('comparisons', () => {
    it('recognises a zero balance, which is what gates closing a lease', () => {
      expect(isZero('0.00')).toBe(true);
      expect(isZero(add('8500.00', '-1500.00', '-7000.00'))).toBe(true);
      expect(isZero(add('9000.00', '-2500.00'))).toBe(false);
    });

    it('recognises a negative amount, which is what a deduction is', () => {
      expect(isNegative('-2500.00')).toBe(true);
      expect(isNegative('0.00')).toBe(false);
    });

    it('orders amounts', () => {
      expect(compare('100.00', '99.99')).toBe(1);
      expect(compare('99.99', '100.00')).toBe(-1);
      expect(compare('100.00', '100.000')).toBe(0);
    });

    it('caps an allocation at the smaller of payment and balance', () => {
      // Allocation is min(remaining payment, invoice balance) in both
      // directions, so both arms of the comparison have to be right.
      expect(min('7000.00', '14127.00').toString()).toBe('7000');
      expect(min('14127.00', '7000.00').toString()).toBe('7000');
      expect(max('7000.00', '14127.00').toString()).toBe('14127');
      expect(max('14127.00', '7000.00').toString()).toBe('14127');
      // Equal amounts — a payment that settles an invoice exactly.
      expect(min('7000.00', '7000.00').toString()).toBe('7000');
      expect(max('7000.00', '7000.00').toString()).toBe('7000');
    });
  });

  it('converts to a number only at the API boundary', () => {
    expect(toNumber('14127.00')).toBe(14127);
  });
});
