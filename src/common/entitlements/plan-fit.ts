import { countSpaces, type CapacityDb } from '../helpers/space-usage.helper';

/**
 * Downgrade grandfathering.
 *
 * When an organization moves to a smaller plan, what it already has stays: no
 * property, unit or bed is archived or hidden. The only consequence is that it
 * cannot add more inventory until its usage fits the new plan. That consequence
 * is recorded in `Subscription.isOverLimit`, which the UI reads to explain why
 * "add property" is refused.
 *
 * The flag is a cache of a fact about usage, so it must be recomputed in both
 * directions. Set it on a plan change; clear it when usage fits again, or an
 * organization that tidied up would stay locked out of growing.
 */
export interface PlanLimits {
  propertyLimit: number;
  unitLimit: number;
  unitLimitPerProperty: number;
}

export interface Usage {
  properties: number;
  spaces: number;
  /** The most spaces any single property holds. */
  maxSpacesInOneProperty: number;
}

/** Pure. A limit of 0 is unlimited; sitting exactly at a limit is not over it. */
export function exceedsPlan(usage: Usage, plan: PlanLimits): boolean {
  return (
    (plan.propertyLimit > 0 && usage.properties > plan.propertyLimit) ||
    (plan.unitLimit > 0 && usage.spaces > plan.unitLimit) ||
    (plan.unitLimitPerProperty > 0 &&
      usage.maxSpacesInOneProperty > plan.unitLimitPerProperty)
  );
}

export async function measureUsage(
  db: CapacityDb,
  propertyGroupId: string,
): Promise<Usage> {
  const properties = await db.property.findMany({
    where: { propertyGroupId },
    select: { id: true },
  });
  const perProperty = await Promise.all(
    properties.map((p) => countSpaces(db, propertyGroupId, p.id)),
  );
  return {
    properties: properties.length,
    spaces: perProperty.reduce((sum, n) => sum + n, 0),
    maxSpacesInOneProperty: Math.max(0, ...perProperty),
  };
}

/**
 * Recomputes the flag against `plan` and writes it only if it changed.
 * Returns whether the organization is over the plan right now.
 */
export async function syncOverLimitFlag(
  db: CapacityDb,
  subscription: { id: string; isOverLimit: boolean },
  propertyGroupId: string,
  plan: PlanLimits,
): Promise<boolean> {
  const over = exceedsPlan(await measureUsage(db, propertyGroupId), plan);
  if (over !== subscription.isOverLimit) {
    await db.subscription.update({
      where: { id: subscription.id },
      data: { isOverLimit: over },
    });
  }
  return over;
}
