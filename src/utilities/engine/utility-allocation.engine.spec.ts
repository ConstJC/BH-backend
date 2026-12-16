import {
  allocate,
  type AllocationInput,
  type MeterInput,
  type SegmentInput,
} from './utility-allocation.engine';

const meter = (over: Partial<MeterInput> = {}): MeterInput => ({
  meterId: 'm1',
  unitId: 'u1',
  unitName: '2F-05',
  multiplier: '1',
  slotted: false,
  capacity: 1,
  costSplitMode: 'PER_OCCUPIED_SLOT',
  included: false,
  intervals: [
    {
      readingId: 'r1',
      after: '2026-08-31',
      until: '2026-09-30',
      previous: '100',
      current: '185',
    },
  ],
  ...over,
});

const lease = (over: Partial<SegmentInput> = {}): SegmentInput => ({
  leaseId: 'L1',
  unitId: 'u1',
  slotId: null,
  from: '2026-01-01',
  to: null,
  state: 'LIVE',
  ...over,
});

const input = (
  meters: MeterInput[],
  segments: SegmentInput[],
  policy: Partial<AllocationInput['policy']> = {},
): AllocationInput => ({
  policy: {
    rate: '12',
    departedSharePolicy: 'DEPOSIT_DEDUCTION',
    departedAbsorbBelow: '50',
    ...policy,
  },
  meters,
  segments,
});

const amounts = (result: ReturnType<typeof allocate>) =>
  result.shares.map((s) => [s.leaseId, s.amount.toFixed(2), s.disposition]);

describe('utility allocation engine', () => {
  it('bills one tenant their own consumption at the tariff', () => {
    const result = allocate(input([meter()], [lease()]));
    expect(amounts(result)).toEqual([['L1', '1020.00', 'BILL_TENANT']]);
    expect(result.shares[0].quantity.toString()).toBe('85');
    expect(result.alerts).toEqual([]);
  });

  it('splits a mid-period handover by days and balances to the centavo', () => {
    const result = allocate(
      input(
        [meter()],
        [
          lease({ to: '2026-09-07' }),
          lease({ leaseId: 'L2', from: '2026-09-08' }),
        ],
      ),
    );
    expect(amounts(result)).toEqual([
      ['L1', '238.00', 'BILL_TENANT'],
      ['L2', '782.00', 'BILL_TENANT'],
    ]);
    expect(result.tenantBilled.toFixed(2)).toBe('1020.00');
  });

  it('charges vacant days to the owner and raises an alert', () => {
    const result = allocate(input([meter()], [lease({ from: '2026-09-16' })]));
    expect(amounts(result)).toEqual([
      ['L1', '510.00', 'BILL_TENANT'],
      [null, '510.00', 'OWNER_ABSORBS'],
    ]);
    expect(result.alerts.map((a) => a.code)).toEqual(['VACANT_CONSUMPTION']);
  });

  it('gives leftover centavos to the largest remainders, deterministically', () => {
    const three = ['L1', 'L2', 'L3'].map((leaseId) =>
      lease({ leaseId, slotId: `slot-${leaseId}` }),
    );
    const shared = meter({
      slotted: true,
      capacity: 3,
      intervals: [
        {
          readingId: 'r1',
          after: '2026-09-29',
          until: '2026-09-30',
          previous: '0',
          current: '1',
        },
      ],
    });
    const forward = allocate(input([shared], three, { rate: '100' }));
    const reversed = allocate(
      input([shared], [...three].reverse(), { rate: '100' }),
    );
    expect(forward.shares.map((s) => s.amount.toFixed(2))).toEqual([
      '33.34',
      '33.33',
      '33.33',
    ]);
    expect(reversed.shares).toEqual(forward.shares);
  });

  it('leaves empty beds with the owner under PER_CAPACITY', () => {
    const result = allocate(
      input(
        [meter({ slotted: true, capacity: 4, costSplitMode: 'PER_CAPACITY' })],
        [lease(), lease({ leaseId: 'L2' })],
      ),
    );
    expect(amounts(result)).toEqual([
      ['L1', '255.00', 'BILL_TENANT'],
      ['L2', '255.00', 'BILL_TENANT'],
      [null, '510.00', 'OWNER_ABSORBS'],
    ]);
  });

  it('never bills an included room', () => {
    const result = allocate(input([meter({ included: true })], [lease()]));
    expect(amounts(result)).toEqual([['L1', '1020.00', 'OWNER_ABSORBS']]);
    expect(result.tenantBilled.toFixed(2)).toBe('0.00');
  });

  it('routes a departed tenant by policy, absorbing small amounts', () => {
    const ended = lease({ state: 'ENDED' });
    expect(amounts(allocate(input([meter()], [ended])))[0][2]).toBe(
      'DEPOSIT_DEDUCTION',
    );
    expect(
      amounts(
        allocate(input([meter()], [ended], { departedAbsorbBelow: '2000' })),
      )[0][2],
    ).toBe('OWNER_ABSORBS');
    expect(
      amounts(allocate(input([meter()], [lease({ state: 'CLOSED' })])))[0][2],
    ).toBe('OWNER_ABSORBS');
  });

  it('applies the meter multiplier and skips zero consumption', () => {
    expect(
      allocate(
        input([meter({ multiplier: '10' })], [lease()]),
      ).tenantBilled.toFixed(2),
    ).toBe('10200.00');
    const idle = meter({
      intervals: [
        {
          readingId: 'r1',
          after: '2026-08-31',
          until: '2026-09-30',
          previous: '5',
          current: '5',
        },
      ],
    });
    expect(allocate(input([idle], [lease()])).shares).toEqual([]);
  });

  it('conserves money across many random rooms and handovers', () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let run = 0; run < 1000; run += 1) {
      const beds = 1 + random(4);
      const segments = Array.from({ length: random(beds + 1) }, (_, i) =>
        lease({
          leaseId: `L${i}`,
          from: `2026-09-${String(1 + random(20)).padStart(2, '0')}`,
        }),
      );
      const result = allocate(
        input(
          [
            meter({
              slotted: beds > 1,
              capacity: beds,
              costSplitMode: random(2) ? 'PER_CAPACITY' : 'PER_OCCUPIED_SLOT',
              intervals: [
                {
                  readingId: 'r1',
                  after: '2026-08-31',
                  until: '2026-09-30',
                  previous: '0',
                  current: String(random(5000) / 7),
                },
              ],
            }),
          ],
          segments,
          { rate: '11.5' },
        ),
      );
      const exact = result.shares
        .filter((s) => s.disposition !== 'OWNER_ABSORBS')
        .reduce((sum, s) => sum + Number(s.computation.exact), 0);
      expect(
        Math.abs(result.tenantBilled.toNumber() - exact),
      ).toBeLessThanOrEqual(0.0101);
      for (const share of result.shares) {
        expect(share.amount.isNegative()).toBe(false);
        if (share.disposition === 'BILL_TENANT') {
          expect(share.leaseId).not.toBeNull();
        }
      }
    }
  });
});
