import {
  configuredGraceDays,
  decideEntitlements,
  type ResolverInput,
  type SubscriptionWithPlan,
} from './entitlement-resolver';
import type { SubscriptionPlan } from '../../generated/prisma/client';

const NOW = new Date('2026-12-22T00:00:00Z');
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000);

const plan = (name: string, slug: string) =>
  ({ id: `plan-${slug}`, planName: name, slug }) as SubscriptionPlan;
const FREE = plan('Free', 'free');
const PRO = plan('Pro', 'pro');

const sub = (over: Partial<SubscriptionWithPlan> = {}) =>
  ({
    status: 'ACTIVE',
    isOverLimit: false,
    cancelAtPeriodEnd: false,
    trialEndsAt: null,
    currentPeriodEnd: day(20),
    subscriptionPlan: PRO,
    ...over,
  }) as SubscriptionWithPlan;

const decide = (over: Partial<ResolverInput> = {}) =>
  decideEntitlements({
    org: {
      isSuspended: false,
      suspensionReason: null,
      suspendedAt: null,
      suspensionNote: null,
    },
    subscriptions: [],
    freePlan: FREE,
    now: NOW,
    ...over,
  });

describe('decideEntitlements', () => {
  it('gives an active subscriber the full plan', () => {
    const r = decide({ subscriptions: [sub()] });
    expect(r).toMatchObject({
      state: 'ACTIVE',
      canOperate: true,
      canExpand: true,
      canStartPaidFeatures: true,
    });
    expect(r.plan).toBe(PRO);
  });

  it('keeps full access while a payment is past due', () => {
    const r = decide({ subscriptions: [sub({ status: 'PAST_DUE' })] });
    expect(r).toMatchObject({ state: 'PAST_DUE', canExpand: true });
  });

  it.each([
    ['GRACE', 'GRACE'],
    ['SUSPENDED', 'SUSPENDED_NONPAYMENT'],
  ] as const)(
    '%s keeps rental work running but blocks growth and new paid setups',
    (status, state) => {
      const r = decide({ subscriptions: [sub({ status })] });
      expect(r).toMatchObject({
        state,
        canOperate: true,
        canExpand: false,
        canStartPaidFeatures: false,
      });
      expect(r.plan).toBe(PRO);
    },
  );

  describe('grace period after a lapsed paid period', () => {
    const lapsed = (
      daysAgo: number,
      over: Partial<SubscriptionWithPlan> = {},
    ) => sub({ currentPeriodEnd: day(-daysAgo), ...over });

    it('restricts growth for 3 days by default, keeping the plan and rental work', () => {
      const r = decide({ subscriptions: [lapsed(2)] });
      expect(r).toMatchObject({
        state: 'GRACE',
        canOperate: true,
        canExpand: false,
        canStartPaidFeatures: false,
      });
      expect(r.plan).toBe(PRO);
    });

    it('falls back to Free once the grace days are used up', () => {
      expect(decide({ subscriptions: [lapsed(3)] }).state).toBe(
        'FREE_FALLBACK',
      );
      expect(decide({ subscriptions: [lapsed(10)] }).state).toBe(
        'FREE_FALLBACK',
      );
    });

    it('follows the configured number of days', () => {
      expect(decide({ subscriptions: [lapsed(5)], graceDays: 7 }).state).toBe(
        'GRACE',
      );
      expect(decide({ subscriptions: [lapsed(1)], graceDays: 0 }).state).toBe(
        'FREE_FALLBACK',
      );
    });

    it('prefers the subscription own gracePeriodEndsAt', () => {
      const r = decide({
        subscriptions: [lapsed(10, { gracePeriodEndsAt: day(1) })],
      });
      expect(r.state).toBe('GRACE');
    });

    it('applies to past-due and stored GRACE rows as well', () => {
      expect(
        decide({ subscriptions: [lapsed(1, { status: 'PAST_DUE' })] }).state,
      ).toBe('GRACE');
      expect(
        decide({ subscriptions: [lapsed(9, { status: 'GRACE' })] }).state,
      ).toBe('FREE_FALLBACK');
    });

    it('never gives a running trial a grace window', () => {
      const r = decide({
        subscriptions: [
          lapsed(1, { status: 'TRIALING', trialEndsAt: day(-1) }),
        ],
      });
      expect(r.state).toBe('FREE_FALLBACK');
    });
  });

  describe('configuredGraceDays', () => {
    it('defaults to 3 and ignores bad values', () => {
      expect(configuredGraceDays(undefined)).toBe(3);
      expect(configuredGraceDays('')).toBe(3);
      expect(configuredGraceDays('abc')).toBe(3);
      expect(configuredGraceDays('-1')).toBe(3);
      expect(configuredGraceDays('2.5')).toBe(3);
    });

    it('reads a whole number of days, including 0', () => {
      expect(configuredGraceDays('7')).toBe(7);
      expect(configuredGraceDays('0')).toBe(0);
    });
  });

  it('blocks growth after a downgrade left usage over the limit', () => {
    const r = decide({ subscriptions: [sub({ isOverLimit: true })] });
    expect(r).toMatchObject({ canOperate: true, canExpand: false });
  });

  it('falls back to Free when a trial has ended', () => {
    const r = decide({
      subscriptions: [sub({ status: 'TRIALING', trialEndsAt: day(-1) })],
    });
    expect(r.state).toBe('FREE_FALLBACK');
    expect(r.plan).toBe(FREE);
  });

  it('keeps a running trial on its plan', () => {
    const r = decide({
      subscriptions: [sub({ status: 'TRIALING', trialEndsAt: day(5) })],
    });
    expect(r).toMatchObject({ state: 'TRIALING', plan: PRO });
  });

  it('does not downgrade when cancellation is set but the period has not ended', () => {
    const r = decide({ subscriptions: [sub({ cancelAtPeriodEnd: true })] });
    expect(r.state).toBe('ACTIVE');
    expect(r.plan).toBe(PRO);
  });

  it('falls back to Free once a cancel-at-period-end period has passed', () => {
    const r = decide({
      subscriptions: [
        sub({ cancelAtPeriodEnd: true, currentPeriodEnd: day(-1) }),
      ],
    });
    expect(r).toMatchObject({ state: 'FREE_FALLBACK', plan: FREE });
    expect(r.canOperate).toBe(true);
  });

  it('keeps a canceled plan until the paid-through date', () => {
    const r = decide({
      subscriptions: [sub({ status: 'CANCELED', currentPeriodEnd: day(9) })],
    });
    expect(r).toMatchObject({
      state: 'CANCELED_PAID_THROUGH',
      plan: PRO,
      paidThrough: day(9),
    });
  });

  it.each(['CANCELED', 'EXPIRED'] as const)(
    'falls back to Free after a %s subscription has ended',
    (status) => {
      const r = decide({
        subscriptions: [sub({ status, currentPeriodEnd: day(-3) })],
      });
      expect(r).toMatchObject({ state: 'FREE_FALLBACK', plan: FREE });
      expect(r.canOperate).toBe(true);
      expect(r.canStartPaidFeatures).toBe(false);
    },
  );

  it('prefers a live subscription over an older canceled one', () => {
    const r = decide({
      subscriptions: [
        sub({ status: 'ACTIVE' }),
        sub({ status: 'CANCELED', currentPeriodEnd: day(-30) }),
      ],
    });
    expect(r.state).toBe('ACTIVE');
  });

  it('puts a never-subscribed organization on Free', () => {
    expect(decide()).toMatchObject({ state: 'FREE_FALLBACK', plan: FREE });
  });

  it('reports NO_PLAN, but still lets rental work run, if Free is missing', () => {
    const r = decide({ freePlan: null });
    expect(r).toMatchObject({
      state: 'NO_PLAN',
      plan: null,
      canOperate: true,
      canExpand: false,
    });
  });

  describe('administrative hold', () => {
    const hold = {
      isSuspended: true,
      suspensionReason: 'FRAUD' as const,
      suspendedAt: day(-2),
      suspensionNote: 'chargeback ring',
    };

    it('stops everything and carries the structured reason', () => {
      const r = decide({ org: hold, subscriptions: [sub()] });
      expect(r).toMatchObject({
        state: 'ADMIN_HOLD',
        canOperate: false,
        canExpand: false,
        canStartPaidFeatures: false,
        hold: { reason: 'FRAUD', note: 'chargeback ring' },
      });
    });

    it('cannot be escaped by canceling and dropping to Free', () => {
      const r = decide({
        org: hold,
        subscriptions: [sub({ status: 'CANCELED', currentPeriodEnd: day(-1) })],
      });
      expect(r.state).toBe('ADMIN_HOLD');
      expect(r.canOperate).toBe(false);
    });

    it('applies with no subscription at all', () => {
      expect(decide({ org: hold }).state).toBe('ADMIN_HOLD');
    });
  });
});
