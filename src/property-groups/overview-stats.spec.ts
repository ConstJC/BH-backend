import { PropertyGroupsService } from './property-groups.service';

const monthsAgo = (n: number) => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - n, 10));
};

describe('PropertyGroupsService.getOverviewStats', () => {
  it('buckets billed vs collected by month and reports this month separately', async () => {
    const prisma = {
      property: { count: jest.fn().mockResolvedValue(2) },
      unit: {
        groupBy: jest.fn().mockResolvedValue([
          { status: 'OCCUPIED', _count: { _all: 3 } },
          { status: 'AVAILABLE', _count: { _all: 1 } },
        ]),
      },
      tenant: { groupBy: jest.fn().mockResolvedValue([]) },
      lease: { count: jest.fn().mockResolvedValue(0) },
      payment: {
        aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 9999 } }),
        count: jest.fn().mockResolvedValue(2),
        findMany: jest.fn().mockResolvedValue([
          { receivedAt: monthsAgo(0), amount: 300 },
          { receivedAt: monthsAgo(0), amount: 200 },
          { receivedAt: monthsAgo(2), amount: 700 },
        ]),
      },
      invoiceBalanceView: {
        aggregate: jest.fn().mockResolvedValue({ _sum: { balance: 450 } }),
      },
      invoice: {
        count: jest.fn().mockResolvedValue(1),
        findMany: jest.fn().mockResolvedValue([
          { periodStart: monthsAgo(0), total: 1000 },
          { periodStart: monthsAgo(2), total: 800 },
        ]),
      },
      depositLedger: {
        aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 0 } }),
      },
    };
    const svc = new PropertyGroupsService(
      prisma as never,
      {} as never,
      {} as never,
    );

    const stats = await svc.getOverviewStats('pg1');

    expect(stats.collectedThisMonth).toBe(500); // not the all-time 9999
    expect(stats.totalRevenue).toBe(9999);
    expect(stats.pendingReviewPayments).toBe(2);
    expect(stats.unitStatusCounts).toEqual({ OCCUPIED: 3, AVAILABLE: 1 });
    expect(stats.occupancyRate).toBe(75);
    expect(stats.collectionTrend).toHaveLength(6);
    expect(stats.collectionTrend[5]).toMatchObject({
      billed: 1000,
      collected: 500,
    });
    expect(stats.collectionTrend[3]).toMatchObject({
      billed: 800,
      collected: 700,
    });
    expect(stats.collectionTrend[4]).toMatchObject({ billed: 0, collected: 0 });
  });
});
