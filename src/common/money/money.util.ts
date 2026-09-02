import { Prisma } from '../../generated/prisma/client';

/**
 * Money arithmetic. Every amount in this system is DECIMAL(12,2) in the
 * database and a Prisma Decimal in memory — never a JavaScript number.
 *
 * Gate 1 requires 100% coverage on money arithmetic, which is only meaningful
 * if the arithmetic lives in one place. `0.1 + 0.2` is the whole reason: a
 * float sum of invoice lines drifts from the invoice total, and once it drifts
 * the generated `balance` column disagrees with what the tenant is shown.
 */
export type Money = Prisma.Decimal;

const Decimal = Prisma.Decimal;

/** Amounts settle to 2 decimal places; rates carry 4. */
export const MONEY_SCALE = 2;
export const RATE_SCALE = 4;

export function money(value: Prisma.Decimal.Value): Money {
  return new Decimal(value);
}

export const ZERO: Money = new Decimal(0);

/** Rounds half-away-from-zero, the convention for currency on a receipt. */
export function round(value: Money, scale = MONEY_SCALE): Money {
  return value.toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
}

export function add(...values: Prisma.Decimal.Value[]): Money {
  return round(values.reduce<Money>((sum, v) => sum.plus(v), ZERO));
}

export function subtract(a: Prisma.Decimal.Value, b: Prisma.Decimal.Value): Money {
  return round(new Decimal(a).minus(b));
}

export function multiply(a: Prisma.Decimal.Value, b: Prisma.Decimal.Value): Money {
  return round(new Decimal(a).times(b));
}

/**
 * A line amount: quantity × rate, rounded once at the end.
 *
 * Rounding the rate first and multiplying second is how a metered charge ends
 * up a peso off — 142 kWh at ₱11.505 is ₱1633.71, not 142 × ₱11.51.
 */
export function lineAmount(
  quantity: Prisma.Decimal.Value,
  unitRate: Prisma.Decimal.Value,
): Money {
  return round(new Decimal(quantity).times(unitRate));
}

/** Divides, keeping rate precision — for per-day and per-slot splits. */
export function divide(
  a: Prisma.Decimal.Value,
  b: Prisma.Decimal.Value,
  scale = RATE_SCALE,
): Money {
  const divisor = new Decimal(b);
  if (divisor.isZero()) {
    throw new Error('Division by zero in money arithmetic');
  }
  return new Decimal(a).dividedBy(divisor).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP);
}

/**
 * Splits an amount into `parts` shares that sum back to exactly the original.
 *
 * Naive division loses or invents centavos: ₱1,000 across 3 beds is
 * 333.33 × 3 = ₱999.99. The remainder is distributed one centavo at a time to
 * the earliest shares, so a shared meter always bills exactly what it read.
 */
export function splitEvenly(total: Prisma.Decimal.Value, parts: number): Money[] {
  if (!Number.isInteger(parts) || parts < 1) {
    throw new Error(`Cannot split money into ${parts} parts`);
  }
  const amount = round(new Decimal(total));
  const base = amount.dividedBy(parts).toDecimalPlaces(MONEY_SCALE, Decimal.ROUND_DOWN);
  const shares = Array.from({ length: parts }, () => base);

  // Remainder in centavos, spread one at a time.
  const distributed = base.times(parts);
  const remainder = amount.minus(distributed);
  const centavos = remainder.times(100).toNumber();
  const step = new Decimal('0.01').times(amount.isNegative() ? -1 : 1);

  for (let i = 0; i < Math.abs(Math.round(centavos)); i += 1) {
    shares[i % parts] = shares[i % parts].plus(step);
  }

  return shares.map((share) => round(share));
}

export function isZero(value: Prisma.Decimal.Value): boolean {
  return new Decimal(value).isZero();
}

export function isNegative(value: Prisma.Decimal.Value): boolean {
  return new Decimal(value).isNegative();
}

export function compare(a: Prisma.Decimal.Value, b: Prisma.Decimal.Value): number {
  return new Decimal(a).comparedTo(b);
}

export function min(a: Prisma.Decimal.Value, b: Prisma.Decimal.Value): Money {
  return new Decimal(a).lessThan(b) ? new Decimal(a) : new Decimal(b);
}

export function max(a: Prisma.Decimal.Value, b: Prisma.Decimal.Value): Money {
  return new Decimal(a).greaterThan(b) ? new Decimal(a) : new Decimal(b);
}

/** For display and API responses; the database keeps the Decimal. */
export function toNumber(value: Prisma.Decimal.Value): number {
  return new Decimal(value).toNumber();
}
