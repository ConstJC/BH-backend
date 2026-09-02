import { Prisma } from '../../generated/prisma/client';

/**
 * Converts Prisma Decimal values into plain JSON numbers.
 *
 * `JSON.stringify` on a Decimal emits Decimal.js internals — a rent of ₱3,500
 * goes out as `{"s":1,"e":3,"d":[3500]}`, which no client can read. Every
 * money and rate column in this schema is a Decimal, so without this every
 * amount in every response is unusable.
 *
 * Numbers, not strings: the frontend formats currency and needs to compare and
 * sum these values. DECIMAL(12,2) tops out at 10 digits before the point,
 * which is far inside the 2^53 range a double represents exactly, so the
 * conversion is lossless for every amount this schema can hold. The database
 * remains the arithmetic authority — nothing computes money from these.
 */
export function serializeDecimals<T>(value: T): T {
  return transform(value) as T;
}

function transform(value: unknown): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (Prisma.Decimal.isDecimal(value)) {
    return (value as Prisma.Decimal).toNumber();
  }

  // BigInt (audit_trail.id) is likewise not JSON-serializable.
  if (typeof value === 'bigint') {
    return value.toString();
  }

  if (value instanceof Date) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map(transform);
  }

  // Plain objects only. Anything with a custom prototype — a Buffer, a class
  // instance — is left alone rather than being flattened into an object
  // literal, which would silently change the response shape.
  if (typeof value === 'object' && isPlainObject(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = transform(item);
    }
    return result;
  }

  return value;
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
