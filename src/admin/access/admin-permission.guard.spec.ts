import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AdminPermissionGuard } from './admin-permission.guard';
import {
  ADMIN_PERMISSION_KEY,
  ADMIN_SELF_SERVICE_KEY,
} from './require-permission.decorator';

const run = (
  meta: { permission?: string; selfService?: boolean },
  rows: unknown[],
  user: { id: string } | undefined = { id: 'u1' },
) => {
  const prisma = {
    userAccessRole: { findMany: jest.fn().mockResolvedValue(rows) },
    accessMenu: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const reflector = {
    getAllAndOverride: jest.fn((key: string) =>
      key === ADMIN_PERMISSION_KEY ? meta.permission : meta.selfService,
    ),
  } as unknown as Reflector;
  const request: Record<string, unknown> = { user };
  const context = {
    getHandler: () => undefined,
    getClass: () => undefined,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  const guard = new AdminPermissionGuard(reflector, prisma as never);
  return { result: guard.canActivate(context), request };
};

const roleRow = (code: string, permissions: string[]) => ({
  role: {
    id: code,
    code,
    name: code,
    roleMenus: [],
    rolePermissions: permissions.map((p) => ({
      permission: { code: p, isActive: true },
    })),
  },
});

describe('AdminPermissionGuard', () => {
  it('allows a role that holds the permission and exposes the access', async () => {
    const { result, request } = run({ permission: 'ADMIN_USER_VIEW' }, [
      roleRow('SUPPORT', ['ADMIN_USER_VIEW']),
    ]);
    await expect(result).resolves.toBe(true);
    expect(request.adminAccess).toMatchObject({ isSuper: false });
  });

  it('allows when the permission comes from a second role', async () => {
    const { result } = run({ permission: 'ADMIN_PLAN_EDIT' }, [
      roleRow('SUPPORT', ['ADMIN_USER_VIEW']),
      roleRow('FINANCE', ['ADMIN_PLAN_EDIT']),
    ]);
    await expect(result).resolves.toBe(true);
  });

  it('refuses a role that lacks the permission', async () => {
    const { result } = run({ permission: 'ADMIN_PLAN_EDIT' }, [
      roleRow('SUPPORT', ['ADMIN_USER_VIEW']),
    ]);
    await expect(result).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('lets Super Admin through every check', async () => {
    const { result } = run({ permission: 'ADMIN_ROLE_MANAGE' }, [
      roleRow('SUPER_ADMIN', []),
    ]);
    await expect(result).resolves.toBe(true);
  });

  it('tells a person with no team role to ask a Super Admin', async () => {
    const { result } = run({ permission: 'ADMIN_USER_VIEW' }, []);
    await expect(result).rejects.toThrow('Ask a Super Admin');
  });

  it('refuses a route that declares nothing (default deny)', async () => {
    const { result } = run({}, [roleRow('SUPER_ADMIN', [])]);
    await expect(result).rejects.toThrow('no permission rule');
  });

  it('lets a self-service route through even with no team role', async () => {
    const { result } = run({ selfService: true }, []);
    await expect(result).resolves.toBe(true);
  });

  it('refuses when there is no signed-in user', async () => {
    const { result } = run({ permission: 'ADMIN_USER_VIEW' }, [], undefined);
    await expect(result).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('metadata keys', () => {
  it('are distinct', () => {
    expect(ADMIN_PERMISSION_KEY).not.toBe(ADMIN_SELF_SERVICE_KEY);
  });
});
