import {
  exceedsPlan,
  syncOverLimitFlag,
  type PlanLimits,
  type Usage,
} from './plan-fit';
import type { CapacityDb } from '../helpers/space-usage.helper';

const FREE: PlanLimits = {
  propertyLimit: 1,
  unitLimit: 20,
  unitLimitPerProperty: 20,
};
const usage = (over: Partial<Usage> = {}): Usage => ({
  properties: 1,
  spaces: 10,
  maxSpacesInOneProperty: 10,
  ...over,
});

describe('exceedsPlan', () => {
  it('is false when usage fits', () => {
    expect(exceedsPlan(usage(), FREE)).toBe(false);
  });

  it('is false when usage sits exactly at every limit', () => {
    expect(
      exceedsPlan(
        usage({ properties: 1, spaces: 20, maxSpacesInOneProperty: 20 }),
        FREE,
      ),
    ).toBe(false);
  });

  it.each([
    ['properties', { properties: 2 }],
    ['total spaces', { spaces: 21 }],
    ['spaces in one property', { maxSpacesInOneProperty: 21 }],
  ])('is true when %s exceed the plan', (_label, over) => {
    expect(exceedsPlan(usage(over), FREE)).toBe(true);
  });

  it('treats 0 as unlimited', () => {
    const unlimited = {
      propertyLimit: 0,
      unitLimit: 0,
      unitLimitPerProperty: 0,
    };
    expect(
      exceedsPlan(
        usage({ properties: 99, spaces: 9999, maxSpacesInOneProperty: 999 }),
        unlimited,
      ),
    ).toBe(false);
  });
});

describe('syncOverLimitFlag', () => {
  const dbWith = (spacesPerProperty: number[]) => {
    const db = {
      property: {
        findMany: jest
          .fn()
          .mockResolvedValue(
            spacesPerProperty.map((_, i) => ({ id: `p${i}` })),
          ),
      },
      unit: {
        count: jest
          .fn()
          .mockImplementation(({ where }: { where: { propertyId: string } }) =>
            Promise.resolve(
              spacesPerProperty[Number(where.propertyId.slice(1))],
            ),
          ),
      },
      unitSlot: { count: jest.fn().mockResolvedValue(0) },
      subscription: { update: jest.fn().mockResolvedValue({}) },
    };
    return db as typeof db & CapacityDb;
  };

  it('sets the flag when a downgrade leaves usage over the plan', async () => {
    const db = dbWith([15, 15]); // 2 properties, 30 spaces vs Free 1 / 20
    const over = await syncOverLimitFlag(
      db,
      { id: 's1', isOverLimit: false },
      'pg1',
      FREE,
    );
    expect(over).toBe(true);
    expect(db.subscription.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: { isOverLimit: true },
    });
  });

  it('clears the flag once usage fits again', async () => {
    const db = dbWith([12]);
    const over = await syncOverLimitFlag(
      db,
      { id: 's1', isOverLimit: true },
      'pg1',
      FREE,
    );
    expect(over).toBe(false);
    expect(db.subscription.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: { isOverLimit: false },
    });
  });

  it('does not write when nothing changed', async () => {
    const db = dbWith([12]);
    await syncOverLimitFlag(db, { id: 's1', isOverLimit: false }, 'pg1', FREE);
    expect(db.subscription.update).not.toHaveBeenCalled();
  });
});
