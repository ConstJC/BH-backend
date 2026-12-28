import type {
  OrgSuspensionReason,
  Subscription,
  SubscriptionPlan,
  SubscriptionStatus,
} from '../../generated/prisma/client';
import type { CapacityDb } from '../helpers/space-usage.helper';

/**
 * One answer to "what may this organization do right now?".
 *
 * Before this existed each controller and helper decided for itself: the limit
 * helper read only the live subscription, the plan guard read only ACTIVE and
 * TRIALING ones, and a canceled or expired organization got NO_SUBSCRIPTION on
 * every creation instead of falling back to Free. Everything that needs a plan
 * or a state now asks here, so the property route cannot allow what the lease
 * route blocks.
 */
export type AccessState =
  | 'TRIALING'
  | 'ACTIVE'
  | 'PAST_DUE'
  /** Canceled, but the period already paid for has not ended yet. */
  | 'CANCELED_PAID_THROUGH'
  | 'GRACE'
  | 'SUSPENDED_NONPAYMENT'
  /** An administrator's hold on the organization. Overrides everything. */
  | 'ADMIN_HOLD'
  /** Trial over, canceled and paid-through passed, or never subscribed. */
  | 'FREE_FALLBACK'
  /** No subscription and no Free plan row to fall back to. */
  | 'NO_PLAN';

export interface AdminHold {
  reason: OrgSuspensionReason | null;
  since: Date | null;
  note: string | null;
}

export interface Entitlements {
  state: AccessState;
  /** The plan whose limits and entitlements apply now. Null only for NO_PLAN. */
  plan: SubscriptionPlan | null;
  subscription: Subscription | null;
  hold: AdminHold | null;
  /** End of the period the organization has paid for, when one exists. */
  paidThrough: Date | null;
  /** Day-to-day rental work: tenants, leases, invoices, payments, move-outs. */
  canOperate: boolean;
  /** New properties, spaces and staff seats. */
  canExpand: boolean;
  /** Setting up paid-only features that were not already running. */
  canStartPaidFeatures: boolean;
  /** Usage exceeded the plan after a downgrade. Blocks expansion only. */
  isOverLimit: boolean;
}

export type SubscriptionWithPlan = Subscription & {
  subscriptionPlan: SubscriptionPlan;
};

export interface ResolverInput {
  org: {
    isSuspended: boolean;
    suspensionReason: OrgSuspensionReason | null;
    suspendedAt: Date | null;
    suspensionNote: string | null;
  };
  /** Newest first. Includes canceled and expired rows. */
  subscriptions: SubscriptionWithPlan[];
  freePlan: SubscriptionPlan | null;
  now: Date;
  /**
   * Days of reduced access after a paid period lapses unpaid, unless the
   * subscription carries its own `gracePeriodEndsAt`. Defaults to 3.
   */
  graceDays?: number;
}

export const DEFAULT_GRACE_DAYS = 3;

/** PLAN_GRACE_DAYS, or the default when it is unset or not a whole number >= 0. */
export function configuredGraceDays(
  raw: string | undefined = process.env.PLAN_GRACE_DAYS,
): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_GRACE_DAYS;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : DEFAULT_GRACE_DAYS;
}

const ENDED: SubscriptionStatus[] = ['CANCELED', 'EXPIRED'];

/** Pure: no database, so every rule below is unit-testable. */
export function decideEntitlements(input: ResolverInput): Entitlements {
  const { org, subscriptions, freePlan, now } = input;
  const graceDays = input.graceDays ?? DEFAULT_GRACE_DAYS;
  const live = subscriptions.find((s) => !ENDED.includes(s.status)) ?? null;
  const ended = live
    ? null
    : (subscriptions.find((s) => ENDED.includes(s.status)) ?? null);

  const fallback = (hold: AdminHold | null = null): Entitlements => ({
    state: freePlan ? 'FREE_FALLBACK' : 'NO_PLAN',
    plan: freePlan,
    subscription: live ?? ended,
    hold,
    paidThrough: null,
    canOperate: true,
    canExpand: freePlan !== null,
    canStartPaidFeatures: false,
    isOverLimit: false,
  });

  // A hold wins over every subscription state, the Free fallback included.
  // Otherwise a suspended organization could cancel, drop to Free and be back.
  if (org.isSuspended) {
    return {
      state: 'ADMIN_HOLD',
      plan: live?.subscriptionPlan ?? freePlan,
      subscription: live ?? ended,
      hold: {
        reason: org.suspensionReason,
        since: org.suspendedAt,
        note: org.suspensionNote,
      },
      paidThrough: live?.currentPeriodEnd ?? null,
      canOperate: false,
      canExpand: false,
      canStartPaidFeatures: false,
      isOverLimit: live?.isOverLimit ?? false,
    };
  }

  if (live) {
    const full = (state: AccessState): Entitlements => ({
      state,
      plan: live.subscriptionPlan,
      subscription: live,
      hold: null,
      paidThrough: live.currentPeriodEnd,
      canOperate: true,
      canExpand: !live.isOverLimit,
      canStartPaidFeatures: true,
      isOverLimit: live.isOverLimit,
    });

    // The end of the grace window after the paid period lapsed unpaid: the
    // subscription's own date when set, otherwise the period end plus graceDays.
    const graceEnd = (): Date =>
      live.gracePeriodEndsAt ??
      new Date(live.currentPeriodEnd.getTime() + graceDays * 86_400_000);
    const inGrace = (): Entitlements => ({
      ...full('GRACE'),
      canExpand: false,
      canStartPaidFeatures: false,
    });

    switch (live.status) {
      case 'TRIALING':
        // No worker ends trials yet, so the end date is read here.
        return live.trialEndsAt && live.trialEndsAt <= now
          ? fallback()
          : full('TRIALING');
      case 'ACTIVE':
        // cancelAtPeriodEnd keeps the paid plan until the period ends, and
        // only then falls back, so canceling never downgrades immediately.
        if (live.cancelAtPeriodEnd && live.currentPeriodEnd <= now) {
          return fallback();
        }
        // No worker renews or lapses subscriptions yet, so a period that ended
        // without being extended is read here: grace, then Free.
        if (live.currentPeriodEnd <= now) {
          return now < graceEnd() ? inGrace() : fallback();
        }
        return full('ACTIVE');
      case 'PAST_DUE':
        if (live.currentPeriodEnd <= now) {
          return now < graceEnd() ? inGrace() : fallback();
        }
        return full('PAST_DUE');
      case 'GRACE':
        // Rental work continues and nothing already running is switched off,
        // but the organization cannot grow or set up new paid features. The
        // window is finite: after it the organization is on Free.
        return now < graceEnd() ? inGrace() : fallback();
      case 'SUSPENDED':
        // Suspended for nonpayment: same restrictions, no end date here.
        return {
          ...full('SUSPENDED_NONPAYMENT'),
          canExpand: false,
          canStartPaidFeatures: false,
        };
    }
  }

  if (ended?.status === 'CANCELED' && ended.currentPeriodEnd > now) {
    return {
      state: 'CANCELED_PAID_THROUGH',
      plan: ended.subscriptionPlan,
      subscription: ended,
      hold: null,
      paidThrough: ended.currentPeriodEnd,
      canOperate: true,
      canExpand: !ended.isOverLimit,
      canStartPaidFeatures: true,
      isOverLimit: ended.isOverLimit,
    };
  }

  return fallback();
}

export async function resolveEntitlements(
  db: CapacityDb,
  propertyGroupId: string,
  now: Date = new Date(),
  graceDays: number = configuredGraceDays(),
): Promise<Entitlements> {
  const [org, subscriptions, freePlan] = await Promise.all([
    db.propertyGroup.findUnique({
      where: { id: propertyGroupId },
      select: {
        isSuspended: true,
        suspensionReason: true,
        suspendedAt: true,
        suspensionNote: true,
      },
    }),
    db.subscription.findMany({
      where: { propertyGroupId, deletedAt: null },
      include: { subscriptionPlan: true },
      orderBy: { createdAt: 'desc' },
      take: 10,
    }),
    db.subscriptionPlan.findFirst({
      where: { slug: 'free', isActive: true, deletedAt: null },
    }),
  ]);

  return decideEntitlements({
    org: org ?? {
      isSuspended: false,
      suspensionReason: null,
      suspendedAt: null,
      suspensionNote: null,
    },
    subscriptions,
    freePlan,
    now,
    graceDays,
  });
}
