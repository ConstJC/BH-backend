import { HttpException } from '@nestjs/common';
import { checkSubscriptionLimit } from './subscription-limit.helper';
import {
  countSpaces,
  lockOrganizationCapacity,
  type CapacityDb,
} from './space-usage.helper';

type Plan = Partial<{
  planName: string;
  propertyLimit: number;
  unitLimit: number;
  unitLimitPerProperty: number;
  tenantLimit: number;
}>;

/** The `where` a count mock was first called with. */
const whereOf = (fn: jest.Mock): Record<string, unknown> =>
  (fn.mock.calls[0] as [{ where: Record<string, unknown> }])[0].where;

/** A just-enough fake of the client: counts are fixed, everything else is a spy. */
function fakeDb(
  opts: { wholeUnits?: number; slots?: number; plan?: Plan } = {},
) {
  const plan = {
    id: 'plan-1',
    planName: 'Free',
    sortOrder: 10,
    billingInterval: 'MONTHLY',
    propertyLimit: 1,
    unitLimit: 20,
    unitLimitPerProperty: 20,
    tenantLimit: 0,
    ...opts.plan,
  };
  const freePlan = { ...plan, id: 'plan-free', slug: 'free', planName: 'Free' };
  const db = {
    propertyGroup: {
      findUnique: jest.fn().mockResolvedValue({
        isSuspended: false,
        suspensionReason: null,
        suspendedAt: null,
        suspensionNote: null,
      }),
    },
    subscription: {
      update: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([
        {
          status: 'ACTIVE',
          isOverLimit: false,
          cancelAtPeriodEnd: false,
          trialEndsAt: null,
          currentPeriodEnd: new Date('2099-01-01'),
          subscriptionPlan: plan,
        },
      ]),
    },
    subscriptionPlan: {
      findFirst: jest
        .fn()
        .mockImplementation(({ where }: { where: { slug?: string } }) =>
          Promise.resolve(where.slug === 'free' ? freePlan : null),
        ),
    },
    unit: { count: jest.fn().mockResolvedValue(opts.wholeUnits ?? 0) },
    unitSlot: { count: jest.fn().mockResolvedValue(opts.slots ?? 0) },
    property: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([{ id: 'p0' }]),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
  return db as typeof db & CapacityDb;
}

describe('countSpaces', () => {
  it('adds whole units and bed slots', async () => {
    const db = fakeDb({ wholeUnits: 12, slots: 8 });
    await expect(countSpaces(db, 'pg1')).resolves.toBe(20);
  });

  it('counts only WHOLE units, so a slotted parent costs zero', async () => {
    const db = fakeDb();
    await countSpaces(db, 'pg1');
    expect(whereOf(db.unit.count)).toMatchObject({
      occupancyMode: 'WHOLE',
    });
  });

  it('excludes archived units, slots and properties', async () => {
    const db = fakeDb();
    await countSpaces(db, 'pg1');
    expect(whereOf(db.unit.count)).toMatchObject({
      deletedAt: null,
      property: { deletedAt: null },
    });
    expect(whereOf(db.unitSlot.count)).toMatchObject({
      deletedAt: null,
      unit: { deletedAt: null, property: { deletedAt: null } },
    });
  });

  it('narrows both counts to one property for the per-property cap', async () => {
    const db = fakeDb();
    await countSpaces(db, 'pg1', 'prop1');
    expect(whereOf(db.unit.count)).toMatchObject({
      propertyId: 'prop1',
    });
    expect(whereOf(db.unitSlot.count).unit).toMatchObject({
      propertyId: 'prop1',
    });
  });
});

describe('lockOrganizationCapacity', () => {
  it('takes a transaction-scoped advisory lock', async () => {
    const db = fakeDb();
    await lockOrganizationCapacity(db, 'pg1');
    expect(db.$executeRaw).toHaveBeenCalledTimes(1);
    const [strings] = db.$executeRaw.mock.calls[0] as [string[]];
    const sql = strings.join('?');
    expect(sql).toContain('pg_advisory_xact_lock');
  });
});

describe('checkSubscriptionLimit for spaces', () => {
  it('allows the last free space', async () => {
    const db = fakeDb({ wholeUnits: 19 });
    await expect(
      checkSubscriptionLimit(db, 'pg1', 'space'),
    ).resolves.toBeUndefined();
  });

  it('refuses when the plan is already full', async () => {
    const db = fakeDb({ wholeUnits: 20 });
    await expect(
      checkSubscriptionLimit(db, 'pg1', 'space'),
    ).rejects.toBeInstanceOf(HttpException);
  });

  it('refuses a six-bed room that would straddle the limit', async () => {
    // 17 used + 6 requested = 23 > 20, even though 17 < 20.
    const db = fakeDb({ wholeUnits: 10, slots: 7 });
    const error = await checkSubscriptionLimit(db, 'pg1', 'space', {
      requested: 6,
    }).catch((e: HttpException) => e);
    expect(error).toBeInstanceOf(HttpException);
    const body = (error as HttpException).getResponse() as {
      error: { code: string; details: Record<string, unknown> };
    };
    expect(body.error.code).toBe('PLAN_LIMIT_EXCEEDED');
    expect(body.error.details).toMatchObject({
      limit: 20,
      usage: 17,
      requested: 6,
    });
  });

  it('counts beds, not rooms: one eight-bed room fills eight spaces', async () => {
    const db = fakeDb({ wholeUnits: 0, slots: 12, plan: { unitLimit: 20 } });
    await expect(
      checkSubscriptionLimit(db, 'pg1', 'space', { requested: 8 }),
    ).resolves.toBeUndefined();
    await expect(
      checkSubscriptionLimit(db, 'pg1', 'space', { requested: 9 }),
    ).rejects.toBeInstanceOf(HttpException);
  });

  it('applies the per-property cap using that property only', async () => {
    const db = fakeDb({ wholeUnits: 50, plan: { unitLimitPerProperty: 50 } });
    await expect(
      checkSubscriptionLimit(db, 'pg1', 'space_per_property', {
        propertyId: 'prop1',
      }),
    ).rejects.toBeInstanceOf(HttpException);
    expect(whereOf(db.unit.count)).toMatchObject({
      propertyId: 'prop1',
    });
  });

  it('does not count anything on an unlimited plan', async () => {
    const db = fakeDb({ plan: { unitLimit: 0 } });
    await expect(
      checkSubscriptionLimit(db, 'pg1', 'space', { requested: 500 }),
    ).resolves.toBeUndefined();
    expect(db.unit.count).not.toHaveBeenCalled();
  });
});

describe('checkSubscriptionLimit by subscription state', () => {
  const codeOf = async (promise: Promise<unknown>) => {
    const error = await promise.catch((e: HttpException) => e);
    return (
      (error as HttpException).getResponse() as { error: { code: string } }
    ).error.code;
  };

  const withStatus = (status: string, extra: Record<string, unknown> = {}) => {
    const db = fakeDb();
    db.subscription.findMany.mockResolvedValue([
      {
        status,
        isOverLimit: false,
        cancelAtPeriodEnd: false,
        trialEndsAt: null,
        currentPeriodEnd: new Date('2099-01-01'),
        subscriptionPlan: { id: 'p', planName: 'Pro', tenantLimit: 0 },
        ...extra,
      },
    ]);
    return db;
  };

  it('blocks a new property in grace', async () => {
    const db = withStatus('GRACE');
    expect(await codeOf(checkSubscriptionLimit(db, 'pg1', 'property'))).toBe(
      'SUBSCRIPTION_NOT_ACTIVE',
    );
  });

  it('still lets a suspended-for-nonpayment organization add tenants and leases', async () => {
    const db = withStatus('SUSPENDED');
    await expect(
      checkSubscriptionLimit(db, 'pg1', 'tenant'),
    ).resolves.toBeUndefined();
    await expect(
      checkSubscriptionLimit(db, 'pg1', 'lease'),
    ).resolves.toBeUndefined();
  });

  it('blocks everything, tenants included, under an administrative hold', async () => {
    const db = fakeDb();
    db.propertyGroup.findUnique.mockResolvedValue({
      isSuspended: true,
      suspensionReason: 'SECURITY',
      suspendedAt: new Date(),
      suspensionNote: null,
    });
    expect(await codeOf(checkSubscriptionLimit(db, 'pg1', 'tenant'))).toBe(
      'ORGANIZATION_ON_HOLD',
    );
  });

  it('applies Free limits to a canceled organization instead of NO_SUBSCRIPTION', async () => {
    const db = fakeDb({ wholeUnits: 20 });
    db.subscription.findMany.mockResolvedValue([
      {
        status: 'CANCELED',
        isOverLimit: false,
        cancelAtPeriodEnd: false,
        trialEndsAt: null,
        currentPeriodEnd: new Date('2020-01-01'),
        subscriptionPlan: { id: 'p', planName: 'Pro', unitLimit: 600 },
      },
    ]);
    // Free allows 20 spaces and 20 are used, so it is a limit error, not a
    // missing-subscription error.
    expect(await codeOf(checkSubscriptionLimit(db, 'pg1', 'space'))).toBe(
      'PLAN_LIMIT_EXCEEDED',
    );
  });

  it('blocks growth after a downgrade left usage over the limit', async () => {
    // Flagged, and 25 spaces really are above Free's 20.
    const db = fakeDb({ wholeUnits: 25 });
    db.subscription.findMany.mockResolvedValue([
      {
        id: 'sub1',
        status: 'ACTIVE',
        isOverLimit: true,
        cancelAtPeriodEnd: false,
        trialEndsAt: null,
        currentPeriodEnd: new Date('2099-01-01'),
        subscriptionPlan: {
          id: 'p',
          planName: 'Free',
          propertyLimit: 1,
          unitLimit: 20,
          unitLimitPerProperty: 20,
          tenantLimit: 0,
        },
      },
    ]);
    expect(await codeOf(checkSubscriptionLimit(db, 'pg1', 'space'))).toBe(
      'PLAN_LIMIT_EXCEEDED',
    );
    expect(db.subscription.update).not.toHaveBeenCalled();
  });
});

describe('checkSubscriptionLimit self-heals a stale over-limit flag', () => {
  it('lets an organization grow again once usage fits the plan', async () => {
    const db = fakeDb({ wholeUnits: 5 });
    const live = {
      id: 'sub1',
      status: 'ACTIVE',
      isOverLimit: true,
      cancelAtPeriodEnd: false,
      trialEndsAt: null,
      currentPeriodEnd: new Date('2099-01-01'),
      subscriptionPlan: {
        id: 'plan-1',
        planName: 'Free',
        propertyLimit: 1,
        unitLimit: 20,
        unitLimitPerProperty: 20,
        tenantLimit: 0,
      },
    };
    // First read: flagged. After the sync clears it, the second read is clean.
    db.subscription.findMany
      .mockResolvedValueOnce([live])
      .mockResolvedValueOnce([{ ...live, isOverLimit: false }]);
    (
      db as unknown as { subscription: { update: jest.Mock } }
    ).subscription.update = jest.fn().mockResolvedValue({});
    db.property.findMany = jest.fn().mockResolvedValue([{ id: 'p0' }]);

    await expect(
      checkSubscriptionLimit(db, 'pg1', 'space'),
    ).resolves.toBeUndefined();
  });
});

describe('checkSubscriptionLimit for staff seats', () => {
  const dbWithMembers = (members: number, memberLimit: number) => {
    const db = fakeDb({ plan: { memberLimit } as never });
    (db as unknown as { propertyGroupMember: unknown }).propertyGroupMember = {
      count: jest.fn().mockResolvedValue(members),
    };
    return db;
  };

  it('refuses an invitation when the owner already fills the only seat', async () => {
    const db = dbWithMembers(1, 1);
    await expect(
      checkSubscriptionLimit(db, 'pg1', 'seat'),
    ).rejects.toBeInstanceOf(HttpException);
  });

  it('lets a Pro organization invite one staff member', async () => {
    const db = dbWithMembers(1, 2);
    await expect(
      checkSubscriptionLimit(db, 'pg1', 'seat'),
    ).resolves.toBeUndefined();
  });

  it('counts pending invitations, so the second invite is refused', async () => {
    // Owner plus one pending invite already hold both Pro seats.
    const db = dbWithMembers(2, 2);
    await expect(
      checkSubscriptionLimit(db, 'pg1', 'seat'),
    ).rejects.toBeInstanceOf(HttpException);
  });

  it('is unlimited when memberLimit is 0', async () => {
    const db = dbWithMembers(50, 0);
    await expect(
      checkSubscriptionLimit(db, 'pg1', 'seat'),
    ).resolves.toBeUndefined();
  });

  it('blocks new seats in grace even with room', async () => {
    const db = dbWithMembers(1, 6);
    db.subscription.findMany.mockResolvedValue([
      {
        status: 'GRACE',
        isOverLimit: false,
        cancelAtPeriodEnd: false,
        trialEndsAt: null,
        currentPeriodEnd: new Date('2099-01-01'),
        subscriptionPlan: { id: 'p', planName: 'Business', memberLimit: 6 },
      },
    ]);
    await expect(
      checkSubscriptionLimit(db, 'pg1', 'seat'),
    ).rejects.toBeInstanceOf(HttpException);
  });
});
