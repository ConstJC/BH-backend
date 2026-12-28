import type { Prisma } from '../../generated/prisma/client';

/** Any client a capacity check can run on: the service client or a transaction. */
export type CapacityDb = Prisma.TransactionClient;

/**
 * Serializes capacity-changing writes for one organization.
 *
 * A limit check is "count, then create". Two requests that both count 19 of 20
 * spaces would both pass and both create, leaving 21. A transaction-scoped
 * advisory lock makes the second request wait until the first commits, so it
 * counts 20 and is refused. The lock is released automatically at commit or
 * rollback, so it must be taken inside the same transaction as the insert.
 */
export async function lockOrganizationCapacity(
  db: CapacityDb,
  propertyGroupId: string,
): Promise<void> {
  const key = `plan-capacity:${propertyGroupId}`;
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

/**
 * Rentable spaces: the number a plan's `unitLimit` is measured against.
 *
 * A whole unit is one space. A bed-slotted unit is not a space itself; each of
 * its live slots is. So an eight-bed dorm room costs eight, not one — selling
 * beds one by one is the same inventory as selling rooms one by one.
 *
 * Archived units, slots and properties count zero, and everything else counts
 * whatever its occupancy: vacant, occupied, leased or under maintenance. The
 * same formula serves the organization total and the per-property cap, so the
 * two limits cannot disagree.
 */
export async function countSpaces(
  db: CapacityDb,
  propertyGroupId: string,
  propertyId?: string,
): Promise<number> {
  const onProperty = propertyId ? { propertyId } : {};

  const [wholeUnits, slots] = await Promise.all([
    db.unit.count({
      where: {
        propertyGroupId,
        ...onProperty,
        occupancyMode: 'WHOLE',
        deletedAt: null,
        property: { deletedAt: null },
      },
    }),
    db.unitSlot.count({
      where: {
        propertyGroupId,
        deletedAt: null,
        unit: { deletedAt: null, ...onProperty, property: { deletedAt: null } },
      },
    }),
  ]);

  return wholeUnits + slots;
}
