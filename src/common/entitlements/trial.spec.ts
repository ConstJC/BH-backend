import type { Prisma } from '../../generated/prisma/client';
import { claimTrial, trialEndFrom } from './trial';

const dbReturning = (count: number) => {
  const updateMany = jest.fn().mockResolvedValue({ count });
  return {
    db: {
      propertyGroup: { updateMany },
    } as unknown as Prisma.TransactionClient,
    updateMany,
  };
};

describe('claimTrial', () => {
  it('claims the trial in one conditional update', async () => {
    const { db, updateMany } = dbReturning(1);
    const now = new Date('2026-12-22T00:00:00.000Z');
    await expect(claimTrial(db, 'pg1', now)).resolves.toBe(true);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'pg1', trialConsumedAt: null },
      data: { trialConsumedAt: now },
    });
  });

  it('loses when the trial was already claimed', async () => {
    const { db } = dbReturning(0);
    await expect(claimTrial(db, 'pg1')).resolves.toBe(false);
  });

  it('lets exactly one of two simultaneous claims win', async () => {
    // The database serializes the two UPDATEs on the row; the second one
    // re-reads trialConsumedAt and matches nothing. Model that.
    let claimed = false;
    const updateMany = jest.fn().mockImplementation(() => {
      const won = !claimed;
      claimed = true;
      return Promise.resolve({ count: won ? 1 : 0 });
    });
    const db = {
      propertyGroup: { updateMany },
    } as unknown as Prisma.TransactionClient;

    const results = await Promise.all([
      claimTrial(db, 'pg1'),
      claimTrial(db, 'pg1'),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });
});

describe('trialEndFrom', () => {
  const from = new Date('2026-12-01T00:00:00.000Z');

  it('adds the plan trial length in days', () => {
    expect(trialEndFrom(from, 30).toISOString()).toBe(
      '2026-12-31T00:00:00.000Z',
    );
    expect(trialEndFrom(from, 14).toISOString()).toBe(
      '2026-12-15T00:00:00.000Z',
    );
  });

  it('falls back to 30 days for a plan with no trial length', () => {
    expect(trialEndFrom(from, 0).toISOString()).toBe(
      '2026-12-31T00:00:00.000Z',
    );
  });
});
