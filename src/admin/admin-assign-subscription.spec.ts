import { ConflictException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { AdminService } from './admin.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { MailService } from '../mail/mail.service';

jest.mock('../common/helpers/audit.helper', () => ({
  createAuditTrail: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../common/entitlements/plan-fit', () => ({
  syncOverLimitFlag: jest.fn().mockResolvedValue(undefined),
}));

const plan = (over: Record<string, unknown> = {}) => ({
  id: 'plan-pro',
  planName: 'Pro',
  billingInterval: 'MONTHLY',
  priceAmount: new Prisma.Decimal('699.00'),
  trialDays: 30,
  propertyLimit: 10,
  unitLimit: 600,
  unitLimitPerProperty: 120,
  ...over,
});

type Live = {
  id: string;
  status: string;
  subscriptionPlanId: string;
  currentPeriodEnd: Date;
};

function setup(opts: { live?: Live; claim?: number; plan?: object }) {
  const tx = {
    propertyGroup: {
      updateMany: jest.fn().mockResolvedValue({ count: opts.claim ?? 1 }),
    },
    subscription: {
      findFirst: jest.fn().mockResolvedValue(opts.live ?? null),
      update: jest.fn().mockResolvedValue({ id: 'sub1', isOverLimit: false }),
      create: jest.fn().mockResolvedValue({ id: 'sub1', isOverLimit: false }),
    },
    subscriptionEvent: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    propertyGroup: {
      findFirst: jest.fn().mockResolvedValue({ id: 'pg1', groupName: 'Org' }),
    },
    subscriptionPlan: {
      findFirst: jest.fn().mockResolvedValue(opts.plan ?? plan()),
    },
    $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const service = new AdminService(
    prisma as unknown as PrismaService,
    {} as MailService,
  );
  return { service, tx };
}

const dataOf = (mock: jest.Mock) =>
  (mock.mock.calls[0] as [{ data: Record<string, unknown> }])[0].data;

const live = (over: Partial<Live> = {}): Live => ({
  id: 'sub1',
  status: 'ACTIVE',
  subscriptionPlanId: 'plan-free',
  currentPeriodEnd: new Date('2027-01-01T00:00:00.000Z'),
  ...over,
});

describe('AdminService.assignSubscription: trials and price', () => {
  afterEach(() => jest.useRealTimers());

  it('claims the organization trial when a new trial starts', async () => {
    const { service, tx } = setup({ live: live() });
    await service.assignSubscription('admin1', {
      propertyGroupId: 'pg1',
      subscriptionPlanId: 'plan-pro',
      status: 'TRIALING',
    });
    expect(tx.propertyGroup.updateMany).toHaveBeenCalledTimes(1);
    const data = dataOf(tx.subscription.update);
    expect(data.status).toBe('TRIALING');
    expect(data.trialEndsAt).toBeInstanceOf(Date);
    expect(data.currentPeriodEnd).toEqual(data.trialEndsAt);
  });

  it('refuses a second trial with TRIAL_ALREADY_USED', async () => {
    const { service, tx } = setup({ live: live(), claim: 0 });
    const error = await service
      .assignSubscription('admin1', {
        propertyGroupId: 'pg1',
        subscriptionPlanId: 'plan-pro',
        status: 'TRIALING',
      })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'TRIAL_ALREADY_USED',
    });
    expect(tx.subscription.update).not.toHaveBeenCalled();
  });

  it('refuses a trial on a brand-new subscription once one was used', async () => {
    const { service, tx } = setup({ claim: 0 });
    await expect(
      service.assignSubscription('admin1', {
        propertyGroupId: 'pg1',
        subscriptionPlanId: 'plan-pro',
        status: 'TRIALING',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.subscription.create).not.toHaveBeenCalled();
  });

  it('does not claim again when an existing trial moves to another plan', async () => {
    const { service, tx } = setup({
      live: live({ status: 'TRIALING', subscriptionPlanId: 'plan-basic' }),
    });
    await service.assignSubscription('admin1', {
      propertyGroupId: 'pg1',
      subscriptionPlanId: 'plan-pro',
      status: 'TRIALING',
    });
    expect(tx.propertyGroup.updateMany).not.toHaveBeenCalled();
  });

  it('does not touch the trial marker for a paid assignment', async () => {
    const { service, tx } = setup({ live: live() });
    await service.assignSubscription('admin1', {
      propertyGroupId: 'pg1',
      subscriptionPlanId: 'plan-pro',
    });
    expect(tx.propertyGroup.updateMany).not.toHaveBeenCalled();
  });

  it('copies the plan price when a new subscription is created', async () => {
    const { service, tx } = setup({});
    await service.assignSubscription('admin1', {
      propertyGroupId: 'pg1',
      subscriptionPlanId: 'plan-pro',
    });
    expect(String(dataOf(tx.subscription.create).priceAmount)).toBe('699');
  });

  it('takes the price the admin gives, including a complimentary 0', async () => {
    const { service, tx } = setup({});
    await service.assignSubscription('admin1', {
      propertyGroupId: 'pg1',
      subscriptionPlanId: 'plan-pro',
      priceAmount: 0,
    });
    expect(dataOf(tx.subscription.create).priceAmount).toBe(0);
  });

  it('re-prices on a plan change but keeps the price on the same plan', async () => {
    const changed = setup({ live: live() });
    await changed.service.assignSubscription('admin1', {
      propertyGroupId: 'pg1',
      subscriptionPlanId: 'plan-pro',
    });
    expect(String(dataOf(changed.tx.subscription.update).priceAmount)).toBe(
      '699',
    );

    const same = setup({ live: live({ subscriptionPlanId: 'plan-pro' }) });
    await same.service.assignSubscription('admin1', {
      propertyGroupId: 'pg1',
      subscriptionPlanId: 'plan-pro',
    });
    expect('priceAmount' in dataOf(same.tx.subscription.update)).toBe(false);
  });
});
