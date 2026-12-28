import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  assertAllowed,
  assertPropertyAllowed,
  canAccessProperty,
  leaseIdFilter,
  planInviteAccess,
  propertyWhere,
  resolveAllowedPropertyIds,
} from './property-access.helper';
import type { CapacityDb } from './space-usage.helper';

const asDb = (db: object) => db as unknown as CapacityDb;

describe('resolveAllowedPropertyIds', () => {
  const rows = [{ propertyId: 'p1' }, { propertyId: 'p2' }];
  const dbWith = () => {
    const findMany = jest.fn().mockResolvedValue(rows);
    return { db: asDb({ propertyMemberAccess: { findMany } }), findMany };
  };

  it.each(['OWNER', 'ADMIN'])('never narrows %s', async (code) => {
    const { db, findMany } = dbWith();
    const result = await resolveAllowedPropertyIds(db, {
      id: 'm1',
      hasAllProperties: false,
      role: { code },
    });
    expect(result).toBeNull();
    expect(findMany).not.toHaveBeenCalled();
  });

  it('leaves staff with hasAllProperties unrestricted, without a query', async () => {
    const { db, findMany } = dbWith();
    const result = await resolveAllowedPropertyIds(db, {
      id: 'm1',
      hasAllProperties: true,
      role: { code: 'STAFF' },
    });
    expect(result).toBeNull();
    expect(findMany).not.toHaveBeenCalled();
  });

  it('returns the listed properties for restricted staff', async () => {
    const { db } = dbWith();
    await expect(
      resolveAllowedPropertyIds(db, {
        id: 'm1',
        hasAllProperties: false,
        role: { code: 'STAFF' },
      }),
    ).resolves.toEqual(['p1', 'p2']);
  });

  it('returns an empty list, not null, when restricted staff have no rows', async () => {
    const db = asDb({
      propertyMemberAccess: { findMany: jest.fn().mockResolvedValue([]) },
    });
    await expect(
      resolveAllowedPropertyIds(db, {
        id: 'm1',
        hasAllProperties: false,
        role: { code: 'STAFF' },
      }),
    ).resolves.toEqual([]);
  });
});

describe('property checks', () => {
  it('allows everything when unrestricted', () => {
    expect(canAccessProperty(null, 'any')).toBe(true);
  });

  it('allows only listed properties when restricted', () => {
    expect(canAccessProperty(['p1'], 'p1')).toBe(true);
    expect(canAccessProperty(['p1'], 'p2')).toBe(false);
    expect(canAccessProperty([], 'p1')).toBe(false);
  });

  it('reports an inaccessible property as not found, never forbidden', () => {
    expect(() => assertPropertyAllowed(['p1'], 'p2')).toThrow(
      NotFoundException,
    );
    expect(() => assertPropertyAllowed(['p1'], 'p1')).not.toThrow();
    expect(() => assertPropertyAllowed(null, 'p2')).not.toThrow();
  });
});

describe('propertyWhere', () => {
  it('adds nothing for unrestricted members', () => {
    expect(propertyWhere.lease(null)).toEqual({});
    expect(propertyWhere.tenant(null)).toEqual({});
    expect(propertyWhere.unit(null)).toEqual({});
  });

  it('narrows leases through the unit', () => {
    expect(propertyWhere.lease(['p1'])).toEqual({
      unit: { propertyId: { in: ['p1'] } },
    });
  });

  it('shows a tenant with a lease on an allowed property or with no lease', () => {
    expect(propertyWhere.tenant(['p1'])).toEqual({
      OR: [
        { leases: { none: {} } },
        { leases: { some: { unit: { propertyId: { in: ['p1'] } } } } },
      ],
    });
  });

  it('matches nothing for an empty list', () => {
    expect(propertyWhere.unit([])).toEqual({ propertyId: { in: [] } });
  });
});

describe('leaseIdFilter', () => {
  const dbWithLeases = (ids: string[]) => {
    const findMany = jest.fn().mockResolvedValue(ids.map((id) => ({ id })));
    return { db: asDb({ lease: { findMany } }), findMany };
  };

  it('passes the requested lease straight through when unrestricted', async () => {
    const { db, findMany } = dbWithLeases([]);
    await expect(leaseIdFilter(db, null, 'l9')).resolves.toBe('l9');
    await expect(leaseIdFilter(db, null)).resolves.toBeUndefined();
    expect(findMany).not.toHaveBeenCalled();
  });

  it('confines a restricted member to leases on their properties', async () => {
    const { db } = dbWithLeases(['l1', 'l2']);
    await expect(leaseIdFilter(db, ['p1'])).resolves.toEqual({
      in: ['l1', 'l2'],
    });
  });

  it('keeps a requested lease that is in scope', async () => {
    const { db } = dbWithLeases(['l1', 'l2']);
    await expect(leaseIdFilter(db, ['p1'], 'l2')).resolves.toBe('l2');
  });

  it('turns a requested lease outside scope into an empty result', async () => {
    const { db } = dbWithLeases(['l1']);
    await expect(leaseIdFilter(db, ['p1'], 'l9')).resolves.toEqual({
      in: [],
    });
  });
});

describe('assertAllowed', () => {
  const leaseDb = (propertyId?: string) =>
    asDb({
      lease: {
        findUnique: jest
          .fn()
          .mockResolvedValue(propertyId ? { unit: { propertyId } } : null),
      },
    });

  it('does not query at all for an unrestricted member', async () => {
    const db = leaseDb('p1');
    await assertAllowed.lease(db, null, 'l1');
    expect(
      (db as unknown as { lease: { findUnique: jest.Mock } }).lease.findUnique,
    ).not.toHaveBeenCalled();
  });

  it('passes a lease on an allowed property', async () => {
    await expect(
      assertAllowed.lease(leaseDb('p1'), ['p1'], 'l1'),
    ).resolves.toBeUndefined();
  });

  it('hides a lease on another property as not found', async () => {
    await expect(
      assertAllowed.lease(leaseDb('p2'), ['p1'], 'l1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('treats a lease that does not exist the same way', async () => {
    await expect(
      assertAllowed.lease(leaseDb(), ['p1'], 'l1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('resolves a payment through its lease and unit', async () => {
    const db = asDb({
      payment: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ lease: { unit: { propertyId: 'p2' } } }),
      },
    });
    await expect(
      assertAllowed.payment(db, ['p1'], 'pay1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      assertAllowed.payment(db, ['p2'], 'pay1'),
    ).resolves.toBeUndefined();
  });

  it('resolves an allocation run through its utility account', async () => {
    const db = asDb({
      allocationRun: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ account: { propertyId: 'p1' } }),
      },
    });
    await expect(
      assertAllowed.allocationRun(db, ['p1'], 'r1'),
    ).resolves.toBeUndefined();
    await expect(
      assertAllowed.allocationRun(db, ['p2'], 'r1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('planInviteAccess', () => {
  it('requires a staff invitation to choose', () => {
    expect(() => planInviteAccess('STAFF', {})).toThrow(BadRequestException);
    expect(() => planInviteAccess('STAFF', { propertyIds: [] })).toThrow(
      BadRequestException,
    );
  });

  it('accepts all properties for staff', () => {
    expect(planInviteAccess('STAFF', { hasAllProperties: true })).toEqual({
      hasAllProperties: true,
      propertyIds: [],
    });
  });

  it('accepts a specific list for staff and removes duplicates', () => {
    expect(
      planInviteAccess('STAFF', { propertyIds: ['p1', 'p1', 'p2'] }),
    ).toEqual({
      hasAllProperties: false,
      propertyIds: ['p1', 'p2'],
    });
  });

  it('rejects "all" combined with a list', () => {
    expect(() =>
      planInviteAccess('STAFF', {
        hasAllProperties: true,
        propertyIds: ['p1'],
      }),
    ).toThrow(BadRequestException);
  });

  it.each(['OWNER', 'ADMIN'])('refuses to narrow %s', (role) => {
    expect(() => planInviteAccess(role, { propertyIds: ['p1'] })).toThrow(
      BadRequestException,
    );
    expect(() => planInviteAccess(role, { hasAllProperties: false })).toThrow(
      BadRequestException,
    );
  });

  it.each(['OWNER', 'ADMIN'])('gives %s everything by default', (role) => {
    expect(planInviteAccess(role, {})).toEqual({
      hasAllProperties: true,
      propertyIds: [],
    });
  });
});
