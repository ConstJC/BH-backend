import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { UserRole, UserType } from '../generated/prisma/client';
import { AdminService } from './admin.service';
import type { AdminAccess } from './access/admin-access';

const access = (over: Partial<AdminAccess> = {}): AdminAccess => ({
  roles: [],
  isSuper: false,
  menus: [],
  permissions: [],
  ...over,
});
const superAdmin = access({ isSuper: true });
const support = access({
  permissions: ['ADMIN_USER_VIEW', 'ADMIN_USER_EDIT'],
});

const base = {
  firstName: 'Ana',
  lastName: 'Cruz',
  email: 'ana@example.test',
};

function build(held: { roleId: string; code: string }[] = []) {
  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'target',
        role: UserRole.ADMIN,
        userType: UserType.SYSTEM_ADMIN,
        email: 'target@example.test',
      }),
    },
    userAccessRole: {
      findMany: jest
        .fn()
        .mockResolvedValue(
          held.map((h) => ({ roleId: h.roleId, role: { code: h.code } })),
        ),
    },
    $transaction: jest.fn(),
  };
  const service = new AdminService(prisma as never, {} as never);
  return { service, prisma };
}

describe('AdminService.createUser: team roles', () => {
  it('needs at least one team role for a RentHub team member', async () => {
    const { service, prisma } = build();
    await expect(
      service.createUser(
        'actor',
        { ...base, userType: UserType.SYSTEM_ADMIN, accessRoleIds: [] },
        superAdmin,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses a caller who may not assign roles', async () => {
    const { service } = build();
    await expect(
      service.createUser(
        'actor',
        { ...base, userType: UserType.SYSTEM_ADMIN, accessRoleIds: ['r1'] },
        support,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it.each([UserType.LANDLORD, UserType.TENANT])(
    'refuses team roles on a %s',
    async (userType) => {
      const { service } = build();
      await expect(
        service.createUser(
          'actor',
          {
            ...base,
            userType,
            accessRoleIds: ['r1'],
            propertyGroup: { groupName: 'Acme' },
          },
          superAdmin,
        ),
      ).rejects.toThrow('only for RentHub team members');
    },
  );
});

describe('AdminService.updateUser: team roles', () => {
  it('stops a person changing their own team roles', async () => {
    const { service } = build([{ roleId: 'r-old', code: 'SUPPORT' }]);
    await expect(
      service.updateUser(
        'target',
        'target',
        { accessRoleIds: ['r-new'] },
        access({ permissions: ['ADMIN_USER_ASSIGN_ROLE'] }),
      ),
    ).rejects.toThrow('Cannot change your own team roles');
  });

  it('refuses to hand out roles without the assign-roles permission', async () => {
    const { service } = build([{ roleId: 'r-old', code: 'SUPPORT' }]);
    await expect(
      service.updateUser('actor', 'target', { accessRoleIds: ['r1'] }, support),
    ).rejects.toThrow('cannot assign team roles');
  });

  it('lets only a Super Admin edit a Super Admin', async () => {
    const { service } = build([{ roleId: 'r-super', code: 'SUPER_ADMIN' }]);
    await expect(
      service.updateUser('actor', 'target', { firstName: 'X' }, support),
    ).rejects.toThrow('Only a Super Admin can change a Super Admin');
  });

  it('will not leave a team member with no role', async () => {
    const { service } = build([{ roleId: 'r-old', code: 'SUPPORT' }]);
    await expect(
      service.updateUser('actor', 'target', { accessRoleIds: [] }, superAdmin),
    ).rejects.toThrow('needs at least one team role');
  });

  it('refuses team roles for someone who is not on the team', async () => {
    const { service, prisma } = build();
    prisma.user.findUnique.mockResolvedValue({
      id: 'target',
      role: UserRole.USER,
      userType: UserType.LANDLORD,
      email: 'l@example.test',
    });
    await expect(
      service.updateUser(
        'actor',
        'target',
        { accessRoleIds: ['r1'] },
        superAdmin,
      ),
    ).rejects.toThrow('only for RentHub team members');
  });
});

describe('AdminService.getAssignableRoles', () => {
  const roleRow = (code: string, perms: string[]) => ({
    id: code,
    code,
    name: code,
    description: null,
    roleMenus: [],
    rolePermissions: perms.map((p) => ({ permission: { code: p } })),
  });

  it('marks roles the caller may not give as not assignable', async () => {
    const { service, prisma } = build();
    (prisma as Record<string, unknown>).accessRole = {
      findMany: jest
        .fn()
        .mockResolvedValue([
          roleRow('SUPER_ADMIN', []),
          roleRow('SUPPORT', ['ADMIN_USER_VIEW']),
          roleRow('FINANCE', ['ADMIN_PLAN_EDIT']),
        ]),
    };
    const result = await service.getAssignableRoles(
      access({ permissions: ['ADMIN_USER_VIEW'] }),
    );
    expect(
      Object.fromEntries(result.map((r) => [r.code, r.assignable])),
    ).toEqual({ SUPER_ADMIN: false, SUPPORT: true, FINANCE: false });
  });

  it('lets a Super Admin give every role', async () => {
    const { service, prisma } = build();
    (prisma as Record<string, unknown>).accessRole = {
      findMany: jest
        .fn()
        .mockResolvedValue([roleRow('SUPER_ADMIN', []), roleRow('X', ['A'])]),
    };
    const result = await service.getAssignableRoles(superAdmin);
    expect(result.every((r) => r.assignable)).toBe(true);
  });
});
