import type { Prisma } from '../../generated/prisma/client';

/**
 * One trial per organization, ever.
 *
 * `PropertyGroup.trialConsumedAt` is the durable record. A subscription's own
 * `trialEndsAt` cannot serve, because the subscription row is replaced or
 * moved to another plan over an organization's life, and the event log is not
 * written for every path.
 *
 * The claim is a single conditional UPDATE, so two requests arriving together
 * cannot both win: Postgres re-checks `trialConsumedAt IS NULL` on the row the
 * first one just changed, and the second finds nothing to update.
 */
export async function claimTrial(
  db: Prisma.TransactionClient,
  propertyGroupId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const { count } = await db.propertyGroup.updateMany({
    where: { id: propertyGroupId, trialConsumedAt: null },
    data: { trialConsumedAt: now },
  });
  return count === 1;
}

/** When a trial that starts at `from` ends. */
export function trialEndFrom(from: Date, trialDays: number): Date {
  const days = trialDays > 0 ? trialDays : 30;
  return new Date(from.getTime() + days * 86_400_000);
}
