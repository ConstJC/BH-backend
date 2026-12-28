import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { AdminController } from '../admin.controller';
import { AdminSettingsController } from '../../admin-settings/admin-settings.controller';
import { AdminAddonCatalogController } from '../../addons/admin-addon-catalog.controller';
import { AdminPermissionGuard } from './admin-permission.guard';
import {
  ADMIN_PERMISSION_KEY,
  ADMIN_SELF_SERVICE_KEY,
} from './require-permission.decorator';
import { ADMIN_PERMISSION_CODES } from './admin-permission-codes';
import {
  adminPermissionSeed,
  adminRolePermissionMatrix,
} from '../../../prisma/reference-data';

const controllers = [
  AdminController,
  AdminSettingsController,
  AdminAddonCatalogController,
];

const routesOf = (controller: new (...args: never[]) => unknown) =>
  Object.getOwnPropertyNames(controller.prototype)
    .filter((name) => name !== 'constructor')
    .map((name) => ({
      name,
      handler: (controller.prototype as Record<string, unknown>)[
        name
      ] as object,
    }))
    .filter(
      ({ handler }) =>
        typeof handler === 'function' &&
        Reflect.getMetadata(METHOD_METADATA, handler) !== undefined,
    );

describe('every admin route declares who may call it', () => {
  it.each(controllers.map((c) => [c.name, c] as const))(
    '%s has the permission guard',
    (_name, controller) => {
      const guards = (Reflect.getMetadata('__guards__', controller) ??
        []) as unknown[];
      expect(guards).toContain(AdminPermissionGuard);
    },
  );

  it.each(controllers.map((c) => [c.name, c] as const))(
    '%s: no route is missing a permission or a self-service mark',
    (_name, controller) => {
      const routes = routesOf(controller as never);
      expect(routes.length).toBeGreaterThan(0);
      const missing = routes
        .filter(
          ({ handler }) =>
            !Reflect.getMetadata(ADMIN_PERMISSION_KEY, handler) &&
            !Reflect.getMetadata(ADMIN_SELF_SERVICE_KEY, handler),
        )
        .map(({ name, handler }) => {
          const path = Reflect.getMetadata(PATH_METADATA, handler) as string;
          return `${name} (${path})`;
        });
      expect(missing).toEqual([]);
    },
  );

  it('only declares permission codes that exist', () => {
    const valid = new Set<string>(Object.values(ADMIN_PERMISSION_CODES));
    for (const controller of controllers) {
      for (const { name, handler } of routesOf(controller as never)) {
        const code = Reflect.getMetadata(ADMIN_PERMISSION_KEY, handler) as
          string | undefined;
        if (code)
          expect({ name, ok: valid.has(code) }).toEqual({ name, ok: true });
      }
    }
  });
});

describe('seeded permissions match the code constants', () => {
  it('seeds exactly the codes the guard knows about', () => {
    expect(adminPermissionSeed.map((p) => p.code).sort()).toEqual(
      Object.values(ADMIN_PERMISSION_CODES).sort(),
    );
  });

  it('only grants seeded codes to Support and Finance', () => {
    const seeded = new Set(adminPermissionSeed.map((p) => p.code));
    for (const codes of Object.values(adminRolePermissionMatrix)) {
      for (const code of codes) expect(seeded.has(code)).toBe(true);
    }
  });

  it('keeps the powerful permissions with Super Admin only', () => {
    const held = new Set(Object.values(adminRolePermissionMatrix).flat());
    for (const code of [
      ADMIN_PERMISSION_CODES.ROLE_MANAGE,
      ADMIN_PERMISSION_CODES.USER_ASSIGN_ROLE,
      ADMIN_PERMISSION_CODES.MENU_MANAGE,
      ADMIN_PERMISSION_CODES.ORG_SUSPEND,
    ]) {
      expect(held.has(code)).toBe(false);
    }
  });

  it('gives Finance plan create and edit but Support no create', () => {
    const { FINANCE, SUPPORT } = adminRolePermissionMatrix;
    expect(FINANCE).toEqual(
      expect.arrayContaining(['ADMIN_PLAN_CREATE', 'ADMIN_PLAN_EDIT']),
    );
    expect(SUPPORT).not.toContain('ADMIN_USER_CREATE');
  });
});
