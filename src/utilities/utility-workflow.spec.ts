import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';
import { isHighUsage, MetersService, type Actor } from './meters.service';
import { RunsService } from './runs.service';
import { UtilitySetupService } from './setup.service';

const actor: Actor = { userId: 'u1', orgRole: 'OWNER' };
const D = (value: string) => new Prisma.Decimal(value);
const containing = (values: Record<string, unknown>): unknown =>
  expect.objectContaining(values);

describe('isHighUsage', () => {
  it('does not flag anything before there is a usual use to compare with', () => {
    expect(isHighUsage(D('500'), undefined)).toBe(false);
  });
  it('flags use above double the usual, and only then', () => {
    expect(isHighUsage(D('20'), '10')).toBe(false);
    expect(isHighUsage(D('20.5'), '10')).toBe(true);
  });
});

describe('MetersService.recordBatch', () => {
  function build() {
    const prisma = {
      property: { findFirst: jest.fn().mockResolvedValue({ id: 'p1' }) },
      meter: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'm1', addonCatalogId: 'elec' },
          { id: 'm2', addonCatalogId: 'elec' },
          { id: 'm3', addonCatalogId: 'elec' },
        ]),
      },
      utilityReading: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new MetersService(
      prisma as unknown as PrismaService,
      {} as StorageService,
    );
    return { service, prisma };
  }

  it('keeps the good rows when one row is refused', async () => {
    const { service } = build();
    jest
      .spyOn(service, 'addReading')
      .mockImplementation((_pg, _actor, meterId) => {
        if (meterId === 'm2') {
          return Promise.reject(
            new ConflictException({
              code: 'READING_BELOW_PREVIOUS',
              message: 'The reading is lower than the last one',
            }),
          );
        }
        return Promise.resolve({
          id: `r-${meterId}`,
          previousReading: D('100'),
          currentReading: D('110'),
        } as never);
      });

    const results = await service.recordBatch('pg', actor, 'p1', {
      readingDate: '2026-12-28',
      readings: [
        { meterId: 'm1', currentReading: '110' },
        { meterId: 'm2', currentReading: '5' },
        { meterId: 'm3', currentReading: '110' },
      ],
    });

    expect(results.map((r) => r.ok)).toEqual([true, false, true]);
    expect(results[1]).toMatchObject({ code: 'READING_BELOW_PREVIOUS' });
  });

  it('saves a high reading and flags it instead of blocking it', async () => {
    const { service, prisma } = build();
    prisma.utilityReading.findMany.mockResolvedValue([
      { meterId: 'm1', previousReading: D('0'), currentReading: D('10') },
    ]);
    jest.spyOn(service, 'addReading').mockResolvedValue({
      id: 'r1',
      previousReading: D('100'),
      currentReading: D('160'),
    } as never);

    const [row] = await service.recordBatch('pg', actor, 'p1', {
      readingDate: '2026-12-28',
      readings: [{ meterId: 'm1', currentReading: '160' }],
    });

    expect(row).toMatchObject({ ok: true, usage: '60', highUsage: true });
  });

  it('refuses a meter that is not in this property, without saving it', async () => {
    const { service } = build();
    const add = jest.spyOn(service, 'addReading');
    const [row] = await service.recordBatch('pg', actor, 'p1', {
      readingDate: '2026-12-28',
      readings: [{ meterId: 'elsewhere', currentReading: '1' }],
    });
    expect(row).toMatchObject({ ok: false, code: 'METER_NOT_FOUND' });
    expect(add).not.toHaveBeenCalled();
  });

  it('rejects a table that lists one meter twice', async () => {
    const { service } = build();
    await expect(
      service.recordBatch('pg', actor, 'p1', {
        readingDate: '2026-12-28',
        readings: [
          { meterId: 'm1', currentReading: '1' },
          { meterId: 'm1', currentReading: '2' },
        ],
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });
});

describe('RunsService.settleAfterReadings', () => {
  const account = (over: Record<string, unknown> = {}) => ({
    id: 'a1',
    name: 'Electricity',
    autoFinalize: true,
    ...over,
  });
  const run = (alerts: unknown[]) => ({ id: 'run1', alerts }) as never;

  function build(accounts: unknown[]) {
    const prisma = {
      utilityAccount: { findMany: jest.fn().mockResolvedValue(accounts) },
    };
    const service = new RunsService(prisma as unknown as PrismaService);
    const compute = jest.spyOn(service, 'compute');
    const finalize = jest
      .spyOn(service, 'finalize')
      .mockResolvedValue(undefined as never);
    return { service, compute, finalize };
  }

  it('finalizes a clean run when the account auto-finalizes', async () => {
    const { service, compute, finalize } = build([account()]);
    compute.mockResolvedValue(run([]));
    const [result] = await service.settleAfterReadings('pg', 'p1', ['elec']);
    expect(result.status).toBe('FINALIZED');
    expect(finalize).toHaveBeenCalledWith('pg', 'run1', null);
  });

  it('leaves a clean run as a draft when auto-finalize is off', async () => {
    const { service, compute, finalize } = build([
      account({ autoFinalize: false }),
    ]);
    compute.mockResolvedValue(run([]));
    const [result] = await service.settleAfterReadings('pg', 'p1', ['elec']);
    expect(result.status).toBe('REVIEW');
    expect(finalize).not.toHaveBeenCalled();
  });

  it('does not finalize a run with a warning', async () => {
    const { service, compute, finalize } = build([account()]);
    compute.mockResolvedValue(
      run([{ code: 'VACANT_CONSUMPTION', severity: 'WARN', subject: 'R1' }]),
    );
    const [result] = await service.settleAfterReadings('pg', 'p1', ['elec']);
    expect(result.status).toBe('REVIEW');
    expect(finalize).not.toHaveBeenCalled();
  });

  it('does not finalize while a room still has no reading', async () => {
    const { service, compute, finalize } = build([account()]);
    compute.mockResolvedValue(
      run([{ code: 'READING_NEEDED', severity: 'INFO', subject: 'R2' }]),
    );
    const [result] = await service.settleAfterReadings('pg', 'p1', ['elec']);
    expect(result.status).toBe('INCOMPLETE');
    expect(finalize).not.toHaveBeenCalled();
  });

  it('reports a missing rate instead of computing', async () => {
    const { service, compute, finalize } = build([account()]);
    compute.mockRejectedValue(
      new UnprocessableEntityException({
        code: 'RATE_NEEDED',
        message: 'Set the rate',
      }),
    );
    const [result] = await service.settleAfterReadings('pg', 'p1', ['elec']);
    expect(result.status).toBe('RATE_NEEDED');
    expect(finalize).not.toHaveBeenCalled();
  });

  it('keeps going when one account fails', async () => {
    const { service, compute } = build([
      account({ id: 'a1' }),
      account({ id: 'a2', name: 'Water' }),
    ]);
    compute
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(run([]));
    jest.spyOn(service['logger'], 'error').mockImplementation(() => undefined);
    const results = await service.settleAfterReadings('pg', 'p1', ['x']);
    expect(results.map((r) => r.status)).toEqual(['ERROR', 'FINALIZED']);
  });
});

describe('UtilitySetupService.setup', () => {
  const dto = {
    installedAt: '2026-12-01',
    utilities: [
      {
        addonCatalogId: 'elec',
        tariffRate: '12',
        rooms: [
          { unitId: 'r1', initialReading: '100' },
          { unitId: 'r2', initialReading: '200' },
        ],
      },
    ],
  };

  function build(failOnSecondMeter = false) {
    const tx = {
      utilityAccount: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'acc1', tariffRate: null }),
        update: jest.fn(),
      },
      utilityAccountMember: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({}),
      },
      meter: { findMany: jest.fn().mockResolvedValue([]) },
      auditTrail: { create: jest.fn().mockResolvedValue({}) },
    };
    // Every write must go through the transaction: the plain client has none.
    const prisma = {
      property: { findFirst: jest.fn().mockResolvedValue({ id: 'p1' }) },
      unitAddonCatalog: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { id: 'elec', name: 'Electricity', billingType: 'METERED' },
          ]),
      },
      unit: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'r1', unitName: 'Room 1' },
          { id: 'r2', unitName: 'Room 2' },
        ]),
      },
      $transaction: jest.fn((cb: (t: unknown) => unknown) => cb(tx)),
    };
    let calls = 0;
    const meters = {
      assertNotFutureDay: jest.fn().mockResolvedValue(undefined),
      createRoomMeterInTx: jest.fn(() => {
        calls += 1;
        if (failOnSecondMeter && calls === 2) {
          return Promise.reject(new Error('second meter failed'));
        }
        return Promise.resolve({ id: `m${calls}` });
      }),
    };
    const service = new UtilitySetupService(
      prisma as unknown as PrismaService,
      meters as unknown as MetersService,
      {} as RunsService,
    );
    return { service, tx, prisma, meters };
  }

  it('creates the account, a meter per room and bills those rooms', async () => {
    const { service, tx, meters } = build();
    const result = await service.setup('pg', actor, 'p1', dto);
    expect(tx.utilityAccount.create).toHaveBeenCalledWith({
      data: containing({
        tariffRate: '12',
        autoFinalize: true,
        name: 'Electricity',
      }),
    });
    expect(meters.createRoomMeterInTx).toHaveBeenCalledTimes(2);
    expect(tx.utilityAccountMember.create).toHaveBeenCalledTimes(2);
    expect(result.utilities[0]).toMatchObject({
      accountCreated: true,
      metersCreated: 2,
      roomsBilled: 2,
    });
  });

  it('allows an account with no rate to be entered monthly', async () => {
    const { service, tx } = build();
    await service.setup('pg', actor, 'p1', {
      ...dto,
      utilities: [{ ...dto.utilities[0], tariffRate: undefined }],
    });
    expect(tx.utilityAccount.create).toHaveBeenCalledWith({
      data: containing({
        tariffRate: null,
      }),
    });
  });

  it('is all or nothing: a failing row fails the whole save', async () => {
    const { service, prisma } = build(true);
    await expect(service.setup('pg', actor, 'p1', dto)).rejects.toThrow(
      'second meter failed',
    );
    // One transaction wraps every write, so the database rolls all of it back.
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('does not duplicate a room that already has a meter and billing', async () => {
    const { service, tx, meters } = build();
    tx.meter.findMany.mockResolvedValue([{ unitId: 'r1' }]);
    tx.utilityAccountMember.findMany
      .mockResolvedValueOnce([]) // taken by another account
      .mockResolvedValueOnce([{ unitId: 'r1' }]); // already billed here
    const result = await service.setup('pg', actor, 'p1', dto);
    expect(meters.createRoomMeterInTx).toHaveBeenCalledTimes(1);
    expect(result.utilities[0]).toMatchObject({
      metersCreated: 1,
      roomsBilled: 1,
    });
  });

  it('refuses a room that another account already bills for this utility', async () => {
    const { service, tx } = build();
    tx.utilityAccountMember.findMany.mockResolvedValueOnce([{ unitId: 'r2' }]);
    await expect(service.setup('pg', actor, 'p1', dto)).rejects.toMatchObject({
      response: { code: 'UNIT_IN_OTHER_ACCOUNT' },
    });
  });
});
