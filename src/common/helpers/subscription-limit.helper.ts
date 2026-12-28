import { HttpException, HttpStatus } from '@nestjs/common';
import { countSpaces, type CapacityDb } from './space-usage.helper';
import { resolveEntitlements } from '../entitlements/entitlement-resolver';
import { syncOverLimitFlag } from '../entitlements/plan-fit';

/**
 * Plan-limit enforcement on resource creation.
 *
 * Three v2.1 defects are fixed here:
 *
 * 1. Only an ACTIVE subscription was accepted, so an organization still in its
 *    trial could not create anything at all.
 * 2. The 402 body was a bare code. The spec requires the offending limit, the
 *    current usage and an upgrade target, because the client has to render the
 *    refusal in place — v2.1's implementation hard-redirected to a route that
 *    did not exist.
 * 3. The tenant count was derived from LEASES with a `distinct` in memory, so a
 *    tenant with no lease was invisible to the limit as well as to the list.
 *    It now counts TENANTS by its scope column.
 */

/**
 * `space` and `space_per_property` count rentable spaces (whole units plus bed
 * slots), see `countSpaces`. They replace the old `unit` types, which counted
 * only unit rows and so let a dorm room with eight beds cost one.
 */
export type LimitedResource =
  'property' | 'space' | 'space_per_property' | 'seat' | 'tenant' | 'lease';

/**
 * `requested` is how many of the resource this write adds. A bed-slotted unit
 * with six beds adds six spaces at once, so checking "one more" would let it
 * straddle the limit.
 *
 * Call this inside the transaction that does the insert, after
 * `lockOrganizationCapacity`, or two concurrent requests can both pass.
 */
export async function checkSubscriptionLimit(
  prisma: CapacityDb,
  propertyGroupId: string,
  type: LimitedResource,
  options?: { propertyId?: string; requested?: number },
): Promise<void> {
  let entitlements = await resolveEntitlements(prisma, propertyGroupId);

  // A stale over-limit flag must not lock out an organization that has since
  // archived its way back under the plan. Re-measure, clear it if usage fits,
  // and look again. Only states that would otherwise allow growth qualify; a
  // nonpayment state stays blocked whatever the usage.
  if (
    entitlements.isOverLimit &&
    entitlements.subscription &&
    entitlements.plan &&
    ['TRIALING', 'ACTIVE', 'PAST_DUE', 'CANCELED_PAID_THROUGH'].includes(
      entitlements.state,
    )
  ) {
    const stillOver = await syncOverLimitFlag(
      prisma,
      entitlements.subscription,
      propertyGroupId,
      entitlements.plan,
    );
    if (!stillOver) {
      entitlements = await resolveEntitlements(prisma, propertyGroupId);
    }
  }

  // An administrator's hold stops everything, including the day-to-day work.
  if (entitlements.state === 'ADMIN_HOLD') {
    throw new HttpException(
      {
        error: {
          code: 'ORGANIZATION_ON_HOLD',
          message:
            'This organization is on hold. Contact support to have it reviewed.',
          details: { reason: entitlements.hold?.reason ?? null },
        },
      },
      HttpStatus.CONFLICT,
    );
  }

  // Only growth is gated by subscription state. A tenant or a lease is day-to-day
  // rental work: a landlord in grace or suspended for nonpayment must still be
  // able to take in a tenant and write a lease, or the platform stops them
  // earning the money they would pay with.
  const isExpansion =
    type === 'property' ||
    type === 'space' ||
    type === 'space_per_property' ||
    type === 'seat';

  if (isExpansion && !entitlements.canExpand) {
    const { state, isOverLimit } = entitlements;

    if (state === 'NO_PLAN') {
      throw new HttpException(
        {
          error: {
            code: 'NO_SUBSCRIPTION',
            message:
              'This organization has no plan to fall back to. Choose a plan to continue.',
          },
        },
        HttpStatus.PAYMENT_REQUIRED,
      );
    }

    if (state === 'GRACE' || state === 'SUSPENDED_NONPAYMENT') {
      throw new HttpException(
        {
          error: {
            code: 'SUBSCRIPTION_NOT_ACTIVE',
            message:
              'New properties and spaces are blocked until the outstanding ' +
              'balance is settled. Existing data and day-to-day work continue.',
            details: { status: state },
          },
        },
        HttpStatus.PAYMENT_REQUIRED,
      );
    }

    // Set when a downgrade left usage above the new plan's limits. Existing
    // data stays fully usable; only new resources are blocked, and nothing is
    // deleted.
    if (isOverLimit) {
      throw new HttpException(
        {
          error: {
            code: 'PLAN_LIMIT_EXCEEDED',
            message:
              'Current usage exceeds this plan after a downgrade. Existing ' +
              'data is untouched, but new resources are blocked until usage ' +
              'fits or the plan is upgraded.',
            details: {
              resource: type,
              reason: 'OVER_LIMIT_AFTER_DOWNGRADE',
              plan: entitlements.plan?.planName ?? null,
              upgradeTarget: entitlements.plan
                ? await nextPlanUp(prisma, entitlements.plan)
                : null,
            },
          },
        },
        HttpStatus.PAYMENT_REQUIRED,
      );
    }
  }

  // The effective plan: the subscribed one, or Free after a trial ends, a
  // cancellation's paid period runs out, or an organization never subscribed.
  const plan = entitlements.plan;
  if (!plan) return;
  const limit =
    type === 'property'
      ? plan.propertyLimit
      : type === 'space'
        ? plan.unitLimit
        : type === 'space_per_property'
          ? plan.unitLimitPerProperty
          : type === 'seat'
            ? plan.memberLimit
            : // A lease implies a tenant in occupancy, so it is bounded by the
              // same tenant allowance rather than a limit of its own.
              plan.tenantLimit;

  // 0 means unlimited.
  if (limit === 0) return;

  const requested = options?.requested ?? 1;
  const usage = await countUsage(prisma, propertyGroupId, type, options);
  if (usage + requested <= limit) return;

  throw new HttpException(
    {
      error: {
        code: 'PLAN_LIMIT_EXCEEDED',
        message:
          type === 'space_per_property'
            ? `This plan allows ${limit} spaces per property, and this property already has ${usage}.`
            : type === 'seat'
              ? `This plan includes ${limit} seats (the owner counts as one), and all ${usage} are taken or reserved by pending invitations.`
              : type === 'space'
                ? `This plan allows ${limit} spaces (units and bed slots), and this organization already has ${usage}.`
                : `This plan allows ${limit} ${type}s, and this organization already has ${usage}.`,
        details: {
          resource: type,
          limit,
          usage,
          requested,
          plan: plan.planName,
          upgradeTarget: await nextPlanUp(prisma, plan),
        },
      },
    },
    HttpStatus.PAYMENT_REQUIRED,
  );
}

async function countUsage(
  prisma: CapacityDb,
  propertyGroupId: string,
  type: LimitedResource,
  options?: { propertyId?: string },
): Promise<number> {
  switch (type) {
    case 'property':
      return prisma.property.count({ where: { propertyGroupId } });
    case 'space':
      return countSpaces(prisma, propertyGroupId);
    case 'space_per_property': {
      if (!options?.propertyId) {
        throw new HttpException(
          {
            error: {
              code: 'PLAN_LIMIT_CONFIG_ERROR',
              message:
                'propertyId is required for a unit-per-property limit check',
            },
          },
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }
      return countSpaces(prisma, propertyGroupId, options.propertyId);
    }
    case 'seat':
      // Accepted members and pending invitations both hold a seat, so an
      // invitation reserves it the moment it is sent and a burst of invites
      // cannot overshoot. Archived members hold none. The owner is a member.
      return prisma.propertyGroupMember.count({ where: { propertyGroupId } });
    case 'tenant':
      // Counted from TENANTS by scope column, not derived through leases.
      return prisma.tenant.count({
        where: { propertyGroupId, status: { not: 'MOVED_OUT' } },
      });
    case 'lease':
      return prisma.lease.count({
        where: {
          propertyGroupId,
          status: { in: ['DRAFT', 'PENDING_MOVE_IN', 'ACTIVE'] },
        },
      });
  }
}

/**
 * The cheapest public plan that would accommodate more of everything, so the
 * 402 can name a concrete upgrade rather than telling the client to go looking.
 */
async function nextPlanUp(
  prisma: CapacityDb,
  current: {
    id: string;
    sortOrder: number;
    billingInterval: string;
  },
): Promise<{ slug: string; planName: string; priceAmount: number } | null> {
  const candidate = await prisma.subscriptionPlan.findFirst({
    where: {
      isPublic: true,
      isActive: true,
      billingInterval: current.billingInterval as never,
      sortOrder: { gt: current.sortOrder },
    },
    orderBy: { sortOrder: 'asc' },
    select: { slug: true, planName: true, priceAmount: true },
  });

  return candidate
    ? {
        slug: candidate.slug,
        planName: candidate.planName,
        priceAmount: Number(candidate.priceAmount),
      }
    : null;
}
