import { AdminService } from './admin.service';

const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * DAY);

function sub(
  id: string,
  status: string,
  over: Record<string, unknown> = {},
  plan = { planName: 'Pro', priceAmount: 1200, billingInterval: 'MONTHLY' },
) {
  return {
    id,
    status,
    currentPeriodEnd: at(10),
    trialEndsAt: null,
    cancelAtPeriodEnd: false,
    isOverLimit: false,
    updatedAt: at(-1),
    propertyGroup: { id: `pg-${id}`, groupName: `Group ${id}` },
    subscriptionPlan: plan,
    ...over,
  };
}

describe('AdminService.getDashboardStats', () => {
  it('normalizes MRR, counts churn with the CANCELED enum, and flags at-risk', async () => {
    const subs = [
      sub('a', 'ACTIVE'),
      // annual plan counts as price / 12
      sub(
        'b',
        'ACTIVE',
        {},
        { planName: 'Yearly', priceAmount: 12000, billingInterval: 'ANNUAL' },
      ),
      sub('c', 'PAST_DUE'),
      sub('d', 'CANCELED'),
      sub('e', 'CANCELED', { updatedAt: at(-90) }), // outside the 30-day window
      sub('f', 'TRIALING', { trialEndsAt: at(3) }),
      sub('g', 'ACTIVE', { cancelAtPeriodEnd: true }),
    ];
    const prisma = {
      subscription: { findMany: jest.fn().mockResolvedValue(subs) },
      subscriptionInvoice: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ issuedAt: new Date(), amountPaid: 500 }]),
      },
      subscriptionEvent: { count: jest.fn().mockResolvedValue(2) },
      propertyGroup: { count: jest.fn().mockResolvedValue(7) },
    };
    const svc = new AdminService(prisma as never, {} as never);

    const { data } = await svc.getDashboardStats();

    expect(data.mrr).toBe(1200 + 1000 + 1200); // a + b + g (still ACTIVE)
    expect(data.atRiskMrr).toBe(1200);
    expect(data.activeSubscriptions).toBe(3);
    expect(data.upcomingRenewals).toBe(2); // g won't renew
    // 1 churned in window / (1 churned + 3 active + 1 past due)
    expect(data.churnRate).toBeCloseTo(20);
    expect(data.failedPayments).toBe(2);
    expect(data.propertyGroups).toBe(7);
    expect(data.trialsEnding.total).toBe(1);
    expect(data.attention.items.map((i) => i.reason)).toEqual([
      'PAST_DUE',
      'CANCELS_AT_PERIOD_END',
    ]);
    expect(data.revenueTrend).toHaveLength(6);
    expect(data.revenueTrend[5].revenue).toBe(500);
  });
});
