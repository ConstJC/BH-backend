import { HttpException, HttpStatus } from '@nestjs/common';
import type {
  PrismaClient,
  SubscriptionStatus,
} from '../../generated/prisma/client';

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

export type LimitedResource =
  | 'property'
  | 'unit'
  | 'unit_per_property'
  | 'tenant'
  | 'lease';

/**
 * Statuses that still permit creating new resources.
 *
 * GRACE keeps full access deliberately — the spec's dunning ladder is
 * PAST_DUE → GRACE (full access, no new resources) → SUSPENDED (read-only), so
 * GRACE blocks new resources but does not lock the landlord out of their data.
 */
const CREATION_ALLOWED: SubscriptionStatus[] = [
  'TRIALING',
  'ACTIVE',
  'PAST_DUE',
];

export async function checkSubscriptionLimit(
  prisma: PrismaClient,
  propertyGroupId: string,
  type: LimitedResource,
  options?: { propertyId?: string },
): Promise<void> {
  const subscription = await prisma.subscription.findFirst({
    where: {
      propertyGroupId,
      status: { notIn: ['CANCELED', 'EXPIRED'] },
    },
    include: { subscriptionPlan: true },
  });

  if (!subscription) {
    throw new HttpException(
      {
        error: {
          code: 'NO_SUBSCRIPTION',
          message:
            'This organization has no active subscription. Choose a plan to continue.',
        },
      },
      HttpStatus.PAYMENT_REQUIRED,
    );
  }

  if (!CREATION_ALLOWED.includes(subscription.status)) {
    throw new HttpException(
      {
        error: {
          code: 'SUBSCRIPTION_NOT_ACTIVE',
          message:
            subscription.status === 'SUSPENDED'
              ? 'This subscription is suspended and the organization is read-only. ' +
                'Existing data is intact — settle the outstanding balance to resume.'
              : `New resources cannot be created while the subscription is ${subscription.status}.`,
          details: { status: subscription.status },
        },
      },
      HttpStatus.PAYMENT_REQUIRED,
    );
  }

  // Set when a downgrade left usage above the new plan's limits. Existing data
  // stays fully usable; only new resources are blocked, and nothing is deleted.
  if (subscription.isOverLimit) {
    throw new HttpException(
      {
        error: {
          code: 'PLAN_LIMIT_EXCEEDED',
          message:
            'Current usage exceeds this plan after a downgrade. Existing data is ' +
            'untouched, but new resources are blocked until usage fits or the ' +
            'plan is upgraded.',
          details: {
            resource: type,
            reason: 'OVER_LIMIT_AFTER_DOWNGRADE',
            plan: subscription.subscriptionPlan.planName,
            upgradeTarget: await nextPlanUp(
              prisma,
              subscription.subscriptionPlan,
            ),
          },
        },
      },
      HttpStatus.PAYMENT_REQUIRED,
    );
  }

  const plan = subscription.subscriptionPlan;
  const limit =
    type === 'property'
      ? plan.propertyLimit
      : type === 'unit'
        ? plan.unitLimit
        : type === 'unit_per_property'
          ? plan.unitLimitPerProperty
          : // A lease implies a tenant in occupancy, so it is bounded by the
            // same tenant allowance rather than a limit of its own.
            plan.tenantLimit;

  // 0 means unlimited.
  if (limit === 0) return;

  const usage = await countUsage(prisma, propertyGroupId, type, options);
  if (usage < limit) return;

  throw new HttpException(
    {
      error: {
        code: 'PLAN_LIMIT_EXCEEDED',
        message:
          type === 'unit_per_property'
            ? `This plan allows ${limit} units per property, and this property already has ${usage}.`
            : `This plan allows ${limit} ${type}s, and this organization already has ${usage}.`,
        details: {
          resource: type,
          limit,
          usage,
          plan: plan.planName,
          upgradeTarget: await nextPlanUp(prisma, plan),
        },
      },
    },
    HttpStatus.PAYMENT_REQUIRED,
  );
}

async function countUsage(
  prisma: PrismaClient,
  propertyGroupId: string,
  type: LimitedResource,
  options?: { propertyId?: string },
): Promise<number> {
  switch (type) {
    case 'property':
      return prisma.property.count({ where: { propertyGroupId } });
    case 'unit':
      return prisma.unit.count({ where: { propertyGroupId } });
    case 'unit_per_property': {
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
      return prisma.unit.count({ where: { propertyId: options.propertyId } });
    }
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
  prisma: PrismaClient,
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
