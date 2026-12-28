import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createAuditTrail } from '../common/helpers/audit.helper';
import { AuditAction, Prisma } from '../generated/prisma/client';
import type { AccessScope } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateAccessMenuDto } from './dto/create-access-menu.dto';
import { CreateAccessRoleDto } from './dto/create-access-role.dto';
import { ListAccessQueryDto } from './dto/list-access-query.dto';
import { UpdateAccessMenuDto } from './dto/update-access-menu.dto';
import { UpdateAccessRoleDto } from './dto/update-access-role.dto';
import { UpdateRoleMenuAccessDto } from './dto/update-role-menu-access.dto';
import { UpdateRolePermissionAccessDto } from './dto/update-role-permission-access.dto';
import { hasPermission, type AdminAccess } from '../admin/access/admin-access';
import { SUPER_ADMIN_ROLE_CODE } from '../admin/access/admin-permission-codes';

// System-role rules answer 409, not 403: the frontend treats any 403 as
// "not authorized" and redirects away from the page.

/**
 * PrismaService hides soft-deleted rows unless `deletedAt` is present in the
 * `where`. An explicit `undefined` satisfies that check and filters nothing,
 * which is how archived rows are read on purpose (restore, includeArchived).
 */
const INCLUDING_ARCHIVED = undefined;

const ROLE_INCLUDE = {
  roleMenus: {
    where: { menu: { deletedAt: null } },
    select: { menu: { select: { code: true } } },
  },
  rolePermissions: {
    select: { permission: { select: { code: true } } },
  },
  _count: { select: { userRoles: true } },
} satisfies Prisma.AccessRoleInclude;

/** A role and a menu may be linked when their scopes match or either is BOTH. */
function scopesCompatible(a: AccessScope, b: AccessScope) {
  return a === b || a === 'BOTH' || b === 'BOTH';
}

/** Scopes that can NOT coexist with `scope`; null when nothing conflicts. */
function incompatibleWith(scope: AccessScope) {
  return scope === 'BOTH' ? null : { notIn: [scope, 'BOTH' as AccessScope] };
}

const snapshot = (row: unknown) =>
  JSON.parse(JSON.stringify(row)) as Prisma.InputJsonValue;

const status = (row: { deletedAt: Date | null }) =>
  row.deletedAt ? 'ARCHIVED' : 'ACTIVE';

@Injectable()
export class AdminSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  // ── Menus ────────────────────────────────────────────────────────────────

  async listMenus(query: ListAccessQueryDto) {
    const search = query.search?.trim();
    const rows = await this.prisma.accessMenu.findMany({
      where: {
        scope: query.scope,
        deletedAt: query.includeArchived === 'true' ? INCLUDING_ARCHIVED : null,
        ...(search && {
          OR: [
            { code: { contains: search, mode: 'insensitive' } },
            { label: { contains: search, mode: 'insensitive' } },
            { routePattern: { contains: search, mode: 'insensitive' } },
          ],
        }),
      },
      orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
    });
    return rows.map((m) => ({ ...m, status: status(m) }));
  }

  async createMenu(dto: CreateAccessMenuDto, userId: string) {
    await this.assertRouteFree(dto.routePattern, dto.scope);
    const row = await this.prisma.accessMenu
      .create({ data: dto })
      .catch((e) => this.rethrowDuplicateCode(e, dto.code));
    await this.audit(
      userId,
      AuditAction.INSERT,
      'access_menus',
      row.id,
      null,
      row,
    );
    return { ...row, status: status(row) };
  }

  async getMenu(id: string) {
    const row = await this.findMenu(id, true);
    return { ...row, status: status(row) };
  }

  async updateMenu(id: string, dto: UpdateAccessMenuDto, userId: string) {
    const before = await this.findMenu(id);
    const scope = dto.scope ?? before.scope;
    await this.assertRouteFree(
      dto.routePattern ?? before.routePattern,
      scope,
      id,
    );

    const [row] = await this.prisma.$transaction([
      this.prisma.accessMenu.update({
        where: { id },
        data: { ...dto, version: { increment: 1 } },
      }),
      // A scope change must not leave roles linked to a menu they can't use.
      ...(dto.scope && incompatibleWith(dto.scope)
        ? [
            this.prisma.accessRoleMenu.deleteMany({
              where: {
                menuId: id,
                role: { scope: incompatibleWith(dto.scope)! },
              },
            }),
          ]
        : []),
    ]);
    await this.audit(
      userId,
      AuditAction.UPDATE,
      'access_menus',
      id,
      before,
      row,
    );
    return { ...row, status: status(row) };
  }

  async archiveMenu(id: string, userId: string) {
    const before = await this.findMenu(id);
    const row = await this.prisma.accessMenu.update({
      where: { id },
      data: {
        deletedAt: new Date(),
        isActive: false,
        version: { increment: 1 },
      },
    });
    await this.audit(
      userId,
      AuditAction.UPDATE,
      'access_menus',
      id,
      before,
      row,
    );
    return { ...row, status: status(row) };
  }

  async restoreMenu(id: string, userId: string) {
    const before = await this.findMenu(id, true);
    if (!before.deletedAt)
      throw new BadRequestException('Menu is not archived');
    await this.assertRouteFree(before.routePattern, before.scope, id);
    const row = await this.prisma.accessMenu.update({
      where: { id },
      data: { deletedAt: null, isActive: true, version: { increment: 1 } },
    });
    await this.audit(
      userId,
      AuditAction.UPDATE,
      'access_menus',
      id,
      before,
      row,
    );
    return { ...row, status: status(row) };
  }

  // ── Roles ────────────────────────────────────────────────────────────────

  async listRoles(query: ListAccessQueryDto) {
    const search = query.search?.trim();
    const rows = await this.prisma.accessRole.findMany({
      where: {
        scope: query.scope,
        deletedAt: query.includeArchived === 'true' ? INCLUDING_ARCHIVED : null,
        ...(search && {
          OR: [
            { code: { contains: search, mode: 'insensitive' } },
            { name: { contains: search, mode: 'insensitive' } },
          ],
        }),
      },
      include: ROLE_INCLUDE,
      orderBy: [{ isSystem: 'desc' }, { name: 'asc' }],
    });
    return rows.map((r) => this.presentRole(r));
  }

  async createRole(dto: CreateAccessRoleDto, userId: string) {
    const row = await this.prisma.accessRole
      .create({
        // Explicit fields: isSystem must never arrive from a caller.
        data: {
          code: dto.code,
          name: dto.name,
          scope: dto.scope,
          description: dto.description,
        },
        include: ROLE_INCLUDE,
      })
      .catch((e) => this.rethrowDuplicateCode(e, dto.code));
    await this.audit(
      userId,
      AuditAction.INSERT,
      'access_roles',
      row.id,
      null,
      row,
    );
    return this.presentRole(row);
  }

  async getRole(id: string) {
    return this.presentRole(await this.findRole(id, true));
  }

  async updateRole(id: string, dto: UpdateAccessRoleDto, userId: string) {
    const before = await this.findRole(id);
    if (before.isSystem && dto.scope && dto.scope !== before.scope) {
      throw new ConflictException('The scope of a system role cannot change');
    }

    const [row] = await this.prisma.$transaction([
      this.prisma.accessRole.update({
        where: { id },
        data: {
          name: dto.name,
          scope: dto.scope,
          description: dto.description,
          version: { increment: 1 },
        },
        include: ROLE_INCLUDE,
      }),
      ...(dto.scope && incompatibleWith(dto.scope)
        ? [
            this.prisma.accessRoleMenu.deleteMany({
              where: {
                roleId: id,
                menu: { scope: incompatibleWith(dto.scope)! },
              },
            }),
          ]
        : []),
    ]);
    await this.audit(
      userId,
      AuditAction.UPDATE,
      'access_roles',
      id,
      before,
      row,
    );
    return this.presentRole(await this.findRole(id));
  }

  async archiveRole(id: string, userId: string) {
    const before = await this.findRole(id);
    if (before.isSystem) {
      throw new ConflictException('System roles cannot be archived');
    }
    // An archived role grants nothing, so archiving one that people hold would
    // quietly take their access away.
    if (before._count.userRoles > 0) {
      throw new ConflictException({
        code: 'ROLE_IN_USE',
        message: `${before._count.userRoles} people hold this role. Move them to another role first.`,
      });
    }
    const row = await this.prisma.accessRole.update({
      where: { id },
      data: {
        deletedAt: new Date(),
        isActive: false,
        version: { increment: 1 },
      },
      include: ROLE_INCLUDE,
    });
    await this.audit(
      userId,
      AuditAction.UPDATE,
      'access_roles',
      id,
      before,
      row,
    );
    return this.presentRole(row);
  }

  async restoreRole(id: string, userId: string) {
    const before = await this.findRole(id, true);
    if (!before.deletedAt)
      throw new BadRequestException('Role is not archived');
    const row = await this.prisma.accessRole.update({
      where: { id },
      data: { deletedAt: null, isActive: true, version: { increment: 1 } },
      include: ROLE_INCLUDE,
    });
    await this.audit(
      userId,
      AuditAction.UPDATE,
      'access_roles',
      id,
      before,
      row,
    );
    return this.presentRole(row);
  }

  // ── Role → menu access ───────────────────────────────────────────────────

  async getRoleAccess(id: string) {
    const role = await this.findRole(id, true);
    const { id: roleId, code, name, scope } = role;
    return {
      role: { id: roleId, code, name, scope },
      menus: this.menuCodes(role),
      permissions: this.permissionCodes(role),
    };
  }

  // ── Role → permission access ─────────────────────────────────────────────

  async listPermissions() {
    return this.prisma.accessPermission.findMany({
      where: { isActive: true },
      orderBy: [{ groupName: 'asc' }, { sortOrder: 'asc' }, { code: 'asc' }],
      select: {
        id: true,
        code: true,
        label: true,
        groupName: true,
        description: true,
      },
    });
  }

  /**
   * Replaces the role's whole permission set. Super Admin is "everything" by
   * rule and is not edited here. Someone who is not a Super Admin may only hand
   * out permissions they hold, so this can never be a way to promote yourself.
   */
  async updateRolePermissionAccess(
    id: string,
    dto: UpdateRolePermissionAccessDto,
    userId: string,
    actor: AdminAccess,
  ) {
    const role = await this.findRole(id);
    if (role.code === SUPER_ADMIN_ROLE_CODE) {
      throw new ConflictException(
        'Super Admin always has every permission and cannot be edited',
      );
    }
    const permissions = await this.prisma.accessPermission.findMany({
      where: { code: { in: dto.permissionCodes }, isActive: true },
    });
    const found = new Set(permissions.map((p) => p.code));
    const unknown = dto.permissionCodes.filter((c) => !found.has(c));
    if (unknown.length) {
      throw new BadRequestException(
        `Unknown permissions: ${unknown.join(', ')}`,
      );
    }

    const before = this.permissionCodes(role);
    if (!actor.isSuper) {
      const added = dto.permissionCodes.filter((c) => !before.includes(c));
      const notHeld = added.filter((c) => !hasPermission(actor, c as never));
      if (notHeld.length) {
        throw new ForbiddenException(
          `You cannot give permissions you do not hold: ${notHeld.join(', ')}`,
        );
      }
    }

    await this.prisma.$transaction([
      this.prisma.accessRolePermission.deleteMany({ where: { roleId: id } }),
      this.prisma.accessRolePermission.createMany({
        data: permissions.map((p) => ({ roleId: id, permissionId: p.id })),
      }),
    ]);
    await this.audit(
      userId,
      AuditAction.UPDATE,
      'access_role_permissions',
      id,
      { permissions: before },
      { permissions: [...dto.permissionCodes].sort() },
    );
    return this.getRoleAccess(id);
  }

  /** Replaces the role's whole menu set; `menuCodes` is the new truth. */
  async updateRoleMenuAccess(
    id: string,
    dto: UpdateRoleMenuAccessDto,
    userId: string,
  ) {
    const role = await this.findRole(id);
    const menus = await this.prisma.accessMenu.findMany({
      where: { code: { in: dto.menuCodes } },
    });

    // Archived menus are invisible to the query above, so "unknown" covers them.
    const found = new Set(menus.map((m) => m.code));
    const unknown = dto.menuCodes.filter((c) => !found.has(c));
    if (unknown.length) {
      throw new BadRequestException(
        `Unknown or archived menus: ${unknown.join(', ')}`,
      );
    }
    const mismatched = menus.filter(
      (m) => !scopesCompatible(role.scope, m.scope),
    );
    if (mismatched.length) {
      throw new BadRequestException(
        `Menus outside this role's scope (${role.scope}): ${mismatched
          .map((m) => m.code)
          .join(', ')}`,
      );
    }

    const before = this.menuCodes(role);
    await this.prisma.$transaction([
      this.prisma.accessRoleMenu.deleteMany({ where: { roleId: id } }),
      this.prisma.accessRoleMenu.createMany({
        data: menus.map((m) => ({ roleId: id, menuId: m.id })),
      }),
    ]);
    await this.audit(
      userId,
      AuditAction.UPDATE,
      'access_role_menus',
      id,
      { menus: before },
      {
        menus: dto.menuCodes,
      },
    );
    return this.getRoleAccess(id);
  }

  // ── helpers ──────────────────────────────────────────────────────────────

  private async findMenu(id: string, includeArchived = false) {
    const row = await this.prisma.accessMenu.findFirst({
      where: { id, deletedAt: includeArchived ? INCLUDING_ARCHIVED : null },
    });
    if (!row) throw new NotFoundException('Menu not found');
    return row;
  }

  private async findRole(id: string, includeArchived = false) {
    const row = await this.prisma.accessRole.findFirst({
      where: { id, deletedAt: includeArchived ? INCLUDING_ARCHIVED : null },
      include: ROLE_INCLUDE,
    });
    if (!row) throw new NotFoundException('Role not found');
    return row;
  }

  private menuCodes(role: { roleMenus: { menu: { code: string } }[] }) {
    return role.roleMenus.map((rm) => rm.menu.code).sort();
  }

  private permissionCodes(role: {
    rolePermissions: { permission: { code: string } }[];
  }) {
    return role.rolePermissions.map((rp) => rp.permission.code).sort();
  }

  private presentRole(role: Awaited<ReturnType<typeof this.findRole>>) {
    const { roleMenus, rolePermissions, _count, ...rest } = role;
    return {
      ...rest,
      status: status(role),
      menuCodes: this.menuCodes({ roleMenus }),
      permissionCodes: this.permissionCodes({ rolePermissions }),
      memberCount: _count.userRoles,
    };
  }

  /** Two live menus may not claim the same route within overlapping scopes. */
  private async assertRouteFree(
    routePattern: string,
    scope: AccessScope,
    excludeId?: string,
  ) {
    const clash = await this.prisma.accessMenu.findFirst({
      where: {
        routePattern,
        ...(excludeId && { id: { not: excludeId } }),
        ...(scope !== 'BOTH' && { scope: { in: [scope, 'BOTH'] } }),
      },
      select: { code: true },
    });
    if (clash) {
      throw new ConflictException(
        `Route ${routePattern} is already used by menu ${clash.code}`,
      );
    }
  }

  private rethrowDuplicateCode(e: unknown, code: string): never {
    if (
      e instanceof Prisma.PrismaClientKnownRequestError &&
      e.code === 'P2002'
    ) {
      throw new ConflictException(
        `Code ${code} already exists (it may belong to an archived record)`,
      );
    }
    throw e;
  }

  private audit(
    userId: string,
    action: AuditAction,
    tableName: string,
    recordId: string,
    oldValues: unknown,
    newValues: unknown,
  ) {
    return createAuditTrail(this.prisma, {
      userId,
      action,
      tableName,
      recordId,
      oldValues: oldValues ? snapshot(oldValues) : null,
      newValues: newValues ? snapshot(newValues) : null,
    });
  }
}
