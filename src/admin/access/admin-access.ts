import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { AuditAction, type Prisma } from '../../generated/prisma/client';
import { createAuditTrail } from '../../common/helpers/audit.helper';
import {
  ADMIN_PERMISSION_CODES,
  SUPER_ADMIN_ROLE_CODE,
  type AdminPermissionCode,
} from './admin-permission-codes';

/** Any client: the service or a transaction. */
type Db = Prisma.TransactionClient;

export interface AdminAccess {
  roles: { id: string; code: string; name: string }[];
  /** Holds SUPER_ADMIN: passes every check and sees every menu. */
  isSuper: boolean;
  /** Menu codes the sidebar may show: the union over all roles. */
  menus: string[];
  /** Permission codes: the union over all roles. */
  permissions: string[];
}

const ALL_PERMISSION_CODES: string[] = Object.values(ADMIN_PERMISSION_CODES);

export const hasPermission = (
  access: Pick<AdminAccess, 'isSuper' | 'permissions'>,
  code: AdminPermissionCode,
) => access.isSuper || access.permissions.includes(code);

/**
 * Everything a person may do in the admin console, combined from every active
 * role they hold. An archived or switched-off role grants nothing.
 */
export async function loadAdminAccess(
  db: Db,
  userId: string,
): Promise<AdminAccess> {
  const rows = await db.userAccessRole.findMany({
    where: { userId, role: { isActive: true, deletedAt: null } },
    select: {
      role: {
        select: {
          id: true,
          code: true,
          name: true,
          roleMenus: {
            select: {
              menu: { select: { code: true, isActive: true, deletedAt: true } },
            },
          },
          rolePermissions: {
            select: { permission: { select: { code: true, isActive: true } } },
          },
        },
      },
    },
  });

  const roles = rows.map((r) => ({
    id: r.role.id,
    code: r.role.code,
    name: r.role.name,
  }));
  const isSuper = roles.some((r) => r.code === SUPER_ADMIN_ROLE_CODE);

  if (isSuper) {
    // Super Admin is "everything", including anything added later: it does not
    // depend on seeded links, so a new permission never locks it out.
    const menus = await db.accessMenu.findMany({
      where: { isActive: true, deletedAt: null },
      select: { code: true },
    });
    return {
      roles,
      isSuper,
      menus: menus.map((m) => m.code).sort(),
      permissions: [...ALL_PERMISSION_CODES].sort(),
    };
  }

  const menus = new Set<string>();
  const permissions = new Set<string>();
  for (const { role } of rows) {
    for (const link of role.roleMenus) {
      if (link.menu.isActive && !link.menu.deletedAt) menus.add(link.menu.code);
    }
    for (const link of role.rolePermissions) {
      if (link.permission.isActive) permissions.add(link.permission.code);
    }
  }
  return {
    roles,
    isSuper,
    menus: [...menus].sort(),
    permissions: [...permissions].sort(),
  };
}

/** Active, undeleted RentHub team members who hold SUPER_ADMIN. */
export async function countActiveSuperAdmins(db: Db): Promise<number> {
  return db.user.count({
    where: {
      isActive: true,
      deletedAt: null,
      userType: 'SYSTEM_ADMIN',
      accessRoles: {
        some: {
          role: {
            code: SUPER_ADMIN_ROLE_CODE,
            isActive: true,
            deletedAt: null,
          },
        },
      },
    },
  });
}

/**
 * Refuses (409) when the change just made leaves nobody with full access. Call
 * it inside the same transaction, after the change, so a refusal rolls it back.
 */
export async function assertSuperAdminRemains(db: Db): Promise<void> {
  if ((await countActiveSuperAdmins(db)) < 1) {
    throw new ConflictException({
      code: 'LAST_SUPER_ADMIN',
      message: 'There must always be at least one active Super Admin.',
    });
  }
}

/**
 * Validates the roles an actor wants to give someone. Returns the role rows.
 *
 * - every id must be a live, active role that applies to the admin console;
 * - a Super Admin may grant any role; anyone else may not grant Super Admin or
 *   a role holding a permission they do not hold themselves, so holding the
 *   "assign roles" permission can never be a way to promote yourself.
 */
export async function resolveAssignableRoles(
  db: Db,
  actor: AdminAccess,
  roleIds: string[],
) {
  const unique = [...new Set(roleIds)];
  const roles = await db.accessRole.findMany({
    where: {
      id: { in: unique },
      isActive: true,
      deletedAt: null,
      scope: { in: ['SYSTEM_ADMIN', 'BOTH'] },
    },
    select: {
      id: true,
      code: true,
      name: true,
      rolePermissions: { select: { permission: { select: { code: true } } } },
    },
  });
  if (roles.length !== unique.length) {
    throw new BadRequestException(
      'One or more team roles do not exist or are archived',
    );
  }
  if (!actor.isSuper) {
    for (const role of roles) {
      const held = new Set(actor.permissions);
      const missing = role.rolePermissions
        .map((rp) => rp.permission.code)
        .filter((code) => !held.has(code));
      if (role.code === SUPER_ADMIN_ROLE_CODE || missing.length) {
        throw new ForbiddenException(
          `You cannot give the ${role.name} role: it allows more than your own roles do`,
        );
      }
    }
  }
  return roles;
}

/**
 * Replaces someone's team roles with `roleIds` (empty clears them) and writes
 * the audit entry. Caller has already checked the actor may assign roles, that
 * the target is a RentHub team member, and that this is not their own account.
 */
export async function replaceUserRoles(
  tx: Db,
  params: {
    actorId: string;
    actor: AdminAccess;
    targetUserId: string;
    roleIds: string[];
  },
): Promise<void> {
  const { actorId, actor, targetUserId, roleIds } = params;
  const next = roleIds.length
    ? await resolveAssignableRoles(tx, actor, roleIds)
    : [];

  const before = await tx.userAccessRole.findMany({
    where: { userId: targetUserId },
    select: { roleId: true, role: { select: { code: true } } },
  });
  if (
    !actor.isSuper &&
    before.some((b) => b.role.code === SUPER_ADMIN_ROLE_CODE)
  ) {
    throw new ForbiddenException('Only a Super Admin can change a Super Admin');
  }

  await tx.userAccessRole.deleteMany({ where: { userId: targetUserId } });
  if (next.length) {
    await tx.userAccessRole.createMany({
      data: next.map((role) => ({
        userId: targetUserId,
        roleId: role.id,
        assignedBy: actorId,
      })),
    });
  }
  await createAuditTrail(tx, {
    userId: actorId,
    action: AuditAction.UPDATE,
    tableName: 'user_access_roles',
    recordId: targetUserId,
    oldValues: { roles: before.map((b) => b.role.code).sort() },
    newValues: { roles: next.map((r) => r.code).sort() },
  });
  await assertSuperAdminRemains(tx);
}
