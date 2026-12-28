import { ReportsService } from './reports.service';

const NOW = new Date('2026-12-23T04:00:00Z');
const unit = (propertyId: string, propertyName: string) => ({
  unit: { propertyId, property: { propertyName } },
});

function makePrisma(overrides: Record<string, unknown> = {}) {
  return {
    propertyGroup: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ timezone: 'Asia/Manila', currencyCode: 'PHP' }),
    },
    payment: {
      findMany: jest.fn().mockResolvedValue([
        // 00:30 on 1 Dec Manila counts as December, not November.
        {
          amount: '1000.10',
          receivedAt: new Date('2026-11-30T16:30:00Z'),
          lease: unit('p1', 'Sunrise House'),
        },
        {
          amount: '2000.20',
          receivedAt: new Date('2026-12-05T02:00:00Z'),
          lease: unit('p1', 'Sunrise House'),
        },
        {
          amount: '500',
          receivedAt: new Date('2026-11-10T02:00:00Z'),
          lease: unit('p2', 'Harbor View'),
        },
        // Older than the six-month window: ignored.
        {
          amount: '9999',
          receivedAt: new Date('2026-01-10T02:00:00Z'),
          lease: unit('p2', 'Harbor View'),
        },
      ]),
    },
    paymentRefund: {
      findMany: jest.fn().mockResolvedValue([
        {
          amount: '300.05',
          refundedAt: new Date('2026-12-10T02:00:00Z'),
          payment: { lease: unit('p1', 'Sunrise House') },
        },
      ]),
    },
    property: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'p1',
          propertyName: 'Sunrise House',
          units: [
            { occupancyMode: 'WHOLE', status: 'OCCUPIED', slots: [] },
            { occupancyMode: 'WHOLE', status: 'AVAILABLE', slots: [] },
            { occupancyMode: 'WHOLE', status: 'MAINTENANCE', slots: [] },
            {
              occupancyMode: 'SLOTTED',
              status: 'PARTIALLY_OCCUPIED',
              slots: [
                { status: 'OCCUPIED' },
                { status: 'OCCUPIED' },
                { status: 'AVAILABLE' },
                { status: 'RESERVED' },
              ],
            },
          ],
        },
        { id: 'p2', propertyName: 'Harbor View', units: [] },
      ]),
    },
    lease: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'l1',
          tenant: { firstName: 'Ana', lastName: 'Cruz' },
          unit: {
            unitName: '101',
            property: { propertyName: 'Sunrise House' },
          },
        },
        {
          id: 'l2',
          tenant: { firstName: 'Ben', lastName: 'Reyes' },
          unit: {
            unitName: '202',
            property: { propertyName: 'Sunrise House' },
          },
        },
      ]),
    },
    invoiceBalanceView: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'i1',
          leaseId: 'l1',
          invoiceNumber: 'INV-1',
          dueDate: new Date('2026-12-30'),
          balance: '1000',
        },
        {
          id: 'i2',
          leaseId: 'l1',
          invoiceNumber: 'INV-2',
          dueDate: new Date('2026-12-10'),
          balance: '250.50',
        },
        {
          id: 'i3',
          leaseId: 'l2',
          invoiceNumber: 'INV-3',
          dueDate: new Date('2026-08-01'),
          balance: '700',
        },
      ]),
    },
    ...overrides,
  };
}

describe('ReportsService', () => {
  it('sums income by month in the organization timezone and nets refunds', async () => {
    const svc = new ReportsService(makePrisma() as never);
    const { income } = await svc.build('pg1', null, 6, NOW);

    expect(income.months.map((m) => m.month)).toEqual([
      '2026-07',
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
      '2026-12',
    ]);
    const nov = income.months.find((m) => m.month === '2026-11')!;
    const dec = income.months.find((m) => m.month === '2026-12')!;
    expect(nov.collected).toBe(500);
    expect(dec.collected).toBe(3000.3); // 1000.10 + 2000.20, no float drift
    expect(dec.refunded).toBe(300.05);
    expect(dec.net).toBe(2700.25);
    expect(income.totals).toEqual({
      collected: 3500.3,
      refunded: 300.05,
      net: 3200.25,
    });
    expect(income.byProperty[0]).toMatchObject({
      propertyName: 'Sunrise House',
      net: 2700.25,
    });
  });

  it('counts whole units and beds, and leaves unavailable space out of the rate', async () => {
    const svc = new ReportsService(makePrisma() as never);
    const { occupancy } = await svc.build('pg1', null, 6, NOW);

    expect(occupancy.properties[0]).toMatchObject({
      propertyName: 'Sunrise House',
      spaces: 7, // 3 whole units + 4 beds
      occupied: 3,
      vacant: 3,
      unavailable: 1,
      rate: 50,
    });
    expect(occupancy.properties[1]).toMatchObject({ spaces: 0, rate: 0 });
    expect(occupancy.totals).toEqual({
      spaces: 7,
      occupied: 3,
      vacant: 3,
      rate: 50,
    });
  });

  it('ages receivables and lists the oldest debt first', async () => {
    const svc = new ReportsService(makePrisma() as never);
    const { receivables } = await svc.build('pg1', null, 6, NOW);

    const amounts = Object.fromEntries(
      receivables.buckets.map((b) => [b.key, b.amount]),
    );
    expect(amounts).toEqual({
      NOT_DUE: 1000,
      D1_30: 250.5,
      D31_60: 0,
      D61_90: 0,
      D90_PLUS: 700,
    });
    expect(receivables.total).toBe(1950.5);
    expect(receivables.count).toBe(3);
    expect(receivables.invoices.map((i) => i.invoiceNumber)).toEqual([
      'INV-3',
      'INV-2',
      'INV-1',
    ]);
    expect(receivables.invoices[0]).toMatchObject({
      tenantName: 'Ben Reyes',
      unitName: '202',
      daysLate: 144,
    });
  });

  it('limits a restricted member to the leases on their properties', async () => {
    const prisma = makePrisma();
    const svc = new ReportsService(prisma as never);
    await svc.build('pg1', ['p1'], 6, NOW);

    type Call = { where: Record<string, unknown> };
    const whereOf = (fn: jest.Mock): Record<string, unknown> =>
      (fn.mock.calls[0] as [Call])[0].where;

    expect(whereOf(prisma.payment.findMany).lease).toEqual({
      unit: { propertyId: { in: ['p1'] } },
    });
    expect(whereOf(prisma.invoiceBalanceView.findMany).leaseId).toEqual({
      in: ['l1', 'l2'],
    });
    expect(whereOf(prisma.lease.findMany).unit).toEqual({
      propertyId: { in: ['p1'] },
    });
  });

  it('exports the chosen report as CSV', async () => {
    const svc = new ReportsService(makePrisma() as never);
    const { filename, csv } = await svc.exportCsv('pg1', null, 'income', 6);
    expect(filename).toMatch(/^income-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(csv.split('\r\n')[0]).toBe(
      '\uFEFFMonth,Collected (PHP),Refunded (PHP),Net (PHP)',
    );

    const occupancy = await svc.exportCsv('pg1', null, 'occupancy', 6);
    expect(occupancy.csv).toContain('Sunrise House,7,3,3,1,50');
  });
});
