import { Test } from '@nestjs/testing';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { AdminSettingsService } from '../src/admin-settings/admin-settings.service';
import { runAsSystem } from '../src/common/scope/org-scope.context';
import {
  createOrgGraph,
  destroyOrgGraph,
  type OrgGraph,
} from './fixtures/org-graph.fixture';

/**
 * Settings > Roles / Menus.
 *
 * Every row created here is coded ZZTEST_<run>_*, which is what lets afterAll
 * (and scripts/clean-test-fixtures.ts after a crash) remove them without
 * touching the seeded catalog.
 */
const RUN = Date.now().toString(36).toUpperCase();
const code = (name: string) => `ZZTEST_${RUN}_${name}`;

describe('admin settings: roles and menus', () => {
  let prisma: PrismaService;
  let svc: AdminSettingsService;
  let org: OrgGraph;
  let userId: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    prisma = moduleRef.get(PrismaService, { strict: false });
    const raw = moduleRef.get(AdminSettingsService, { strict: false });
    // In production @SystemScope + OrgScopeGuard supply this per request; the
    // audit write needs it because AuditTrail is a scoped model.
    svc = new Proxy(raw, {
      get: (target, key: keyof AdminSettingsService) => {
        const member = target[key] as (...a: unknown[]) => Promise<unknown>;
        return typeof member === 'function'
          ? (...args: unknown[]) =>
              runAsSystem(
                'admin settings test',
                () => member.apply(target, args) as Promise<unknown>,
              )
          : member;
      },
    });
    await prisma.$connect();
    org = await createOrgGraph(prisma, 'settings');
    userId = org.adminUserId;
  }, 180_000);

  afterAll(async () => {
    // Raw DELETE: the scope extension refuses a hard delete on a soft-deletable
    // model, which is right for real data but not for throwaway test rows.
    // Mappings go with their role/menu via ON DELETE CASCADE.
    await runAsSystem('test cleanup', async () => {
      await prisma.$executeRaw`DELETE FROM audit_trail WHERE "tableName" LIKE 'access\\_%' AND "userId" = ${userId}`;
      await prisma.$executeRaw`DELETE FROM access_roles WHERE code LIKE ${`ZZTEST\\_${RUN}\\_%`}`;
      await prisma.$executeRaw`DELETE FROM access_menus WHERE code LIKE ${`ZZTEST\\_${RUN}\\_%`}`;
    });
    if (org) await destroyOrgGraph(prisma, org);
    await prisma.onModuleDestroy();
  }, 60_000);

  const menu = (name: string, over: Record<string, unknown> = {}) =>
    svc.createMenu(
      {
        code: code(name),
        label: name,
        scope: 'SYSTEM_ADMIN',
        routePattern: `/zztest/${RUN}/${name.toLowerCase()}`,
        sortOrder: 9000,
        ...over,
      },
      userId,
    );

  describe('menus', () => {
    it('creates, rejects a duplicate code and a clashing route', async () => {
      const m = await menu('DUP');
      expect(m.status).toBe('ACTIVE');

      await expect(
        menu('DUP', { routePattern: '/zztest/other' }),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        menu('DUP2', { routePattern: m.routePattern }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('treats BOTH as overlapping every scope for route clashes', async () => {
      const m = await menu('SCOPED', { scope: 'LANDLORD' });
      await expect(
        menu('SCOPED2', { scope: 'BOTH', routePattern: m.routePattern }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('archives out of the default list, shows with includeArchived, restores', async () => {
      const m = await menu('ARCH');
      await svc.archiveMenu(m.id, userId);

      const live = await svc.listMenus({ search: m.code });
      expect(live).toHaveLength(0);

      const all = await svc.listMenus({
        search: m.code,
        includeArchived: 'true',
      });
      expect(all.map((r) => [r.code, r.status])).toEqual([
        [m.code, 'ARCHIVED'],
      ]);

      const restored = await svc.restoreMenu(m.id, userId);
      expect(restored.status).toBe('ACTIVE');
      await expect(svc.restoreMenu(m.id, userId)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('writes an audit entry for each change', async () => {
      const m = await menu('AUDIT');
      await svc.updateMenu(m.id, { label: 'Renamed' }, userId);
      const rows = await runAsSystem('read audit', () =>
        prisma.auditTrail.findMany({
          where: { tableName: 'access_menus', recordId: m.id },
          orderBy: { id: 'asc' },
        }),
      );
      expect(rows.map((r) => r.action)).toEqual(['INSERT', 'UPDATE']);
    });
  });

  describe('roles', () => {
    it('refuses to archive a system role', async () => {
      const [superAdmin] = await svc.listRoles({ search: 'SUPER_ADMIN' });
      expect(superAdmin.isSystem).toBe(true);
      await expect(
        svc.archiveRole(superAdmin.id, userId),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('cannot create a system role through the API', async () => {
      const r = await svc.createRole(
        {
          code: code('SYS'),
          name: 'Sys',
          scope: 'SYSTEM_ADMIN',
          isSystem: true,
        } as never,
        userId,
      );
      // isSystem is not in the DTO; the service must not pass it through.
      expect(r.isSystem).toBe(false);
    });

    it('archives and restores a custom role', async () => {
      const r = await svc.createRole(
        { code: code('CUSTOM'), name: 'Custom', scope: 'SYSTEM_ADMIN' },
        userId,
      );
      await svc.archiveRole(r.id, userId);
      expect(await svc.listRoles({ search: r.code })).toHaveLength(0);
      const back = await svc.restoreRole(r.id, userId);
      expect(back.status).toBe('ACTIVE');
    });
  });

  describe('role menu access', () => {
    it('replaces the whole set and reads it back', async () => {
      const a = await menu('ACC_A');
      const b = await menu('ACC_B');
      const role = await svc.createRole(
        { code: code('ACC'), name: 'Access', scope: 'SYSTEM_ADMIN' },
        userId,
      );

      await svc.updateRoleMenuAccess(
        role.id,
        { menuCodes: [a.code, b.code] },
        userId,
      );
      expect((await svc.getRoleAccess(role.id)).menus).toEqual(
        [a.code, b.code].sort(),
      );

      await svc.updateRoleMenuAccess(role.id, { menuCodes: [b.code] }, userId);
      expect((await svc.getRoleAccess(role.id)).menus).toEqual([b.code]);
      expect((await svc.getRole(role.id)).menuCodes).toEqual([b.code]);
    });

    it('rejects unknown, archived and out-of-scope menus', async () => {
      const role = await svc.createRole(
        { code: code('GUARD'), name: 'Guard', scope: 'SYSTEM_ADMIN' },
        userId,
      );
      const gone = await menu('GONE');
      await svc.archiveMenu(gone.id, userId);
      const landlordOnly = await menu('LL', { scope: 'LANDLORD' });

      for (const bad of ['NOPE_NOT_A_MENU', gone.code, landlordOnly.code]) {
        await expect(
          svc.updateRoleMenuAccess(role.id, { menuCodes: [bad] }, userId),
        ).rejects.toBeInstanceOf(BadRequestException);
      }
    });

    it('prunes links that a scope change makes invalid', async () => {
      const both = await menu('PRUNE_BOTH', { scope: 'BOTH' });
      const sys = await menu('PRUNE_SYS');
      const role = await svc.createRole(
        { code: code('PRUNE'), name: 'Prune', scope: 'SYSTEM_ADMIN' },
        userId,
      );
      await svc.updateRoleMenuAccess(
        role.id,
        { menuCodes: [both.code, sys.code] },
        userId,
      );

      await svc.updateRole(role.id, { scope: 'LANDLORD' }, userId);

      expect((await svc.getRoleAccess(role.id)).menus).toEqual([both.code]);
    });
  });
});
