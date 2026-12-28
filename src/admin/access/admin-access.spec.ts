import { ConflictException, ForbiddenException } from '@nestjs/common';
import {
  assertSuperAdminRemains,
  hasPermission,
  loadAdminAccess,
  replaceUserRoles,
  resolveAssignableRoles,
  type AdminAccess,
} from './admin-access';
import { ADMIN_PERMISSION_CODES } from './admin-permission-codes';

jest.mock('../../common/helpers/audit.helper', () => ({
  createAuditTrail: jest.fn(),
}));

const link = (code: string, extra: Record<string, unknown> = {}) => ({
  menu: { code, isActive: true, deletedAt: null, ...extra },
});
const perm = (code: string) => ({ permission: { code, isActive: true } });

const support = {
  role: {
    id: 'r-support',
    code: 'SUPPORT',
    name: 'Support',
    roleMenus: [link('ADMIN_DASHBOARD'), link('ADMIN_USERS')],
    rolePermissions: [perm('ADMIN_USER_VIEW'), perm('ADMIN_USER_EDIT')],
  },
};
const finance = {
  role: {
    id: 'r-finance',
    code: 'FINANCE',
    name: 'Finance',
    roleMenus: [link('ADMIN_DASHBOARD'), link('ADMIN_SUBSCRIPTIONS')],
    rolePermissions: [perm('ADMIN_PLAN_VIEW'), perm('ADMIN_USER_VIEW')],
  },
};
const superRole = {
  role: {
    id: 'r-super',
    code: 'SUPER_ADMIN',
    name: 'Super Admin',
    roleMenus: [],
    rolePermissions: [],
  },
};

const makeDb = (overrides: Record<string, unknown> = {}) => ({
  userAccessRole: {
    findMany: jest.fn().mockResolvedValue([]),
    deleteMany: jest.fn(),
    createMany: jest.fn(),
  },
  accessMenu: {
    findMany: jest
      .fn()
      .mockResolvedValue([
        { code: 'ADMIN_DASHBOARD' },
        { code: 'ADMIN_USERS' },
      ]),
  },
  accessRole: { findMany: jest.fn().mockResolvedValue([]) },
  user: { count: jest.fn().mockResolvedValue(1) },
  ...overrides,
});
type FakeDb = ReturnType<typeof makeDb>;
const asDb = (db: FakeDb) => db as never;

const actor = (over: Partial<AdminAccess> = {}): AdminAccess => ({
  roles: [],
  isSuper: false,
  menus: [],
  permissions: [],
  ...over,
});

describe('loadAdminAccess', () => {
  it('combines the menus and permissions of every role a person holds', async () => {
    const db = makeDb();
    db.userAccessRole.findMany.mockResolvedValue([support, finance]);
    const access = await loadAdminAccess(asDb(db), 'u1');
    expect(access.isSuper).toBe(false);
    expect(access.menus).toEqual([
      'ADMIN_DASHBOARD',
      'ADMIN_SUBSCRIPTIONS',
      'ADMIN_USERS',
    ]);
    expect(access.permissions).toEqual([
      'ADMIN_PLAN_VIEW',
      'ADMIN_USER_EDIT',
      'ADMIN_USER_VIEW',
    ]);
    expect(access.roles.map((r) => r.code)).toEqual(['SUPPORT', 'FINANCE']);
  });

  it('gives Super Admin every menu and every permission without any links', async () => {
    const db = makeDb();
    db.userAccessRole.findMany.mockResolvedValue([superRole]);
    const access = await loadAdminAccess(asDb(db), 'u1');
    expect(access.isSuper).toBe(true);
    expect(access.permissions).toHaveLength(
      Object.values(ADMIN_PERMISSION_CODES).length,
    );
    expect(access.menus).toEqual(['ADMIN_DASHBOARD', 'ADMIN_USERS']);
  });

  it('only asks for roles that are active and not archived', async () => {
    const db = makeDb();
    await loadAdminAccess(asDb(db), 'u1');
    expect(db.userAccessRole.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: 'u1',
          role: { isActive: true, deletedAt: null },
        },
      }),
    );
  });

  it('ignores a menu that is switched off or archived', async () => {
    const db = makeDb();
    db.userAccessRole.findMany.mockResolvedValue([
      {
        role: {
          ...support.role,
          roleMenus: [
            link('ADMIN_USERS', { isActive: false }),
            link('ADMIN_DASHBOARD', { deletedAt: new Date() }),
          ],
        },
      },
    ]);
    expect((await loadAdminAccess(asDb(db), 'u1')).menus).toEqual([]);
  });

  it('returns nothing for someone with no team role', async () => {
    const access = await loadAdminAccess(asDb(makeDb()), 'u1');
    expect(access).toEqual({
      roles: [],
      isSuper: false,
      menus: [],
      permissions: [],
    });
  });
});

describe('hasPermission', () => {
  it('lets Super Admin through and checks the list for everyone else', () => {
    expect(
      hasPermission(
        actor({ isSuper: true }),
        ADMIN_PERMISSION_CODES.ROLE_MANAGE,
      ),
    ).toBe(true);
    expect(
      hasPermission(
        actor({ permissions: ['ADMIN_USER_VIEW'] }),
        ADMIN_PERMISSION_CODES.USER_VIEW,
      ),
    ).toBe(true);
    expect(
      hasPermission(
        actor({ permissions: ['ADMIN_USER_VIEW'] }),
        ADMIN_PERMISSION_CODES.USER_EDIT,
      ),
    ).toBe(false);
  });
});

describe('assertSuperAdminRemains', () => {
  it('refuses with LAST_SUPER_ADMIN when none is left', async () => {
    const db = makeDb();
    db.user.count.mockResolvedValue(0);
    await expect(assertSuperAdminRemains(asDb(db))).rejects.toMatchObject({
      response: { code: 'LAST_SUPER_ADMIN' },
    });
    await expect(assertSuperAdminRemains(asDb(db))).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('passes while one remains', async () => {
    await expect(
      assertSuperAdminRemains(asDb(makeDb())),
    ).resolves.toBeUndefined();
  });
});

describe('resolveAssignableRoles', () => {
  const roleRow = (id: string, code: string, perms: string[]) => ({
    id,
    code,
    name: code,
    rolePermissions: perms.map(perm),
  });

  it('rejects an id that does not match a live role', async () => {
    const db = makeDb();
    db.accessRole.findMany.mockResolvedValue([]);
    await expect(
      resolveAssignableRoles(asDb(db), actor({ isSuper: true }), ['nope']),
    ).rejects.toThrow('do not exist or are archived');
  });

  it('lets a Super Admin give any role', async () => {
    const db = makeDb();
    db.accessRole.findMany.mockResolvedValue([roleRow('a', 'SUPER_ADMIN', [])]);
    await expect(
      resolveAssignableRoles(asDb(db), actor({ isSuper: true }), ['a']),
    ).resolves.toHaveLength(1);
  });

  it('stops anyone else giving Super Admin', async () => {
    const db = makeDb();
    db.accessRole.findMany.mockResolvedValue([roleRow('a', 'SUPER_ADMIN', [])]);
    await expect(
      resolveAssignableRoles(asDb(db), actor({ permissions: ['X'] }), ['a']),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('stops a role that allows more than the giver holds', async () => {
    const db = makeDb();
    db.accessRole.findMany.mockResolvedValue([
      roleRow('a', 'FINANCE', ['ADMIN_PLAN_VIEW', 'ADMIN_PLAN_EDIT']),
    ]);
    await expect(
      resolveAssignableRoles(
        asDb(db),
        actor({ permissions: ['ADMIN_PLAN_VIEW'] }),
        ['a'],
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('allows a role that is within the giver’s own permissions', async () => {
    const db = makeDb();
    db.accessRole.findMany.mockResolvedValue([
      roleRow('a', 'SUPPORT', ['ADMIN_USER_VIEW']),
    ]);
    await expect(
      resolveAssignableRoles(
        asDb(db),
        actor({ permissions: ['ADMIN_USER_VIEW', 'ADMIN_USER_EDIT'] }),
        ['a'],
      ),
    ).resolves.toHaveLength(1);
  });
});

describe('replaceUserRoles', () => {
  it('replaces roles, records who assigned them, then checks a Super Admin remains', async () => {
    const db = makeDb();
    db.accessRole.findMany.mockResolvedValue([
      { id: 'r1', code: 'SUPPORT', name: 'Support', rolePermissions: [] },
    ]);
    await replaceUserRoles(asDb(db), {
      actorId: 'boss',
      actor: actor({ isSuper: true }),
      targetUserId: 'u2',
      roleIds: ['r1'],
    });
    expect(db.userAccessRole.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u2' },
    });
    expect(db.userAccessRole.createMany).toHaveBeenCalledWith({
      data: [{ userId: 'u2', roleId: 'r1', assignedBy: 'boss' }],
    });
    expect(db.user.count).toHaveBeenCalled();
  });

  it('refuses a non-Super Admin changing a Super Admin', async () => {
    const db = makeDb();
    db.userAccessRole.findMany.mockResolvedValue([
      { roleId: 'r-super', role: { code: 'SUPER_ADMIN' } },
    ]);
    await expect(
      replaceUserRoles(asDb(db), {
        actorId: 'a',
        actor: actor({ permissions: ['ADMIN_USER_ASSIGN_ROLE'] }),
        targetUserId: 'u2',
        roleIds: [],
      }),
    ).rejects.toThrow('Only a Super Admin can change a Super Admin');
    expect(db.userAccessRole.deleteMany).not.toHaveBeenCalled();
  });

  it('rolls back with LAST_SUPER_ADMIN when the change removes the only one', async () => {
    const db = makeDb();
    db.userAccessRole.findMany.mockResolvedValue([
      { roleId: 'r-super', role: { code: 'SUPER_ADMIN' } },
    ]);
    db.user.count.mockResolvedValue(0);
    await expect(
      replaceUserRoles(asDb(db), {
        actorId: 'a',
        actor: actor({ isSuper: true }),
        targetUserId: 'u2',
        roleIds: [],
      }),
    ).rejects.toMatchObject({ response: { code: 'LAST_SUPER_ADMIN' } });
  });
});
