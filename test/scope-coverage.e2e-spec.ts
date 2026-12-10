import { Test } from '@nestjs/testing';
import { ModulesContainer } from '@nestjs/core';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { AppModule } from '../src/app.module';
import { SYSTEM_SCOPE_KEY } from '../src/common/scope/system-scope.decorator';
import { IS_PUBLIC_KEY } from '../src/common/decorators/public.decorator';
import { OrgScopeGuard } from '../src/common/guards/org-scope.guard';

/**
 * Every route must have a resolvable organization scope.
 *
 * This exists because the alternative is discipline, and discipline is exactly
 * what the spec says failed in v2.1. The Prisma extension throws when a scoped
 * query runs with no scope, which is the right failure mode — but it fires at
 * request time, and a route nobody exercised authenticated looked fine. Five
 * `/admin/*` endpoints returned 500 for precisely that reason: the controller
 * had neither a `:pgId` in its path nor `@SystemScope`, so the guard had
 * nothing to resolve.
 *
 * A route is scope-resolvable when it either:
 *   - carries `:pgId` in its full path, so OrgScopeGuard resolves the org from
 *     the request and verifies membership; or
 *   - declares `@SystemScope('<reason>')`, meaning it deliberately spans
 *     organizations and someone wrote down why; or
 *   - is `@Public()` or otherwise touches no scoped model (auth, health).
 *
 * And a route that relies on `@SystemScope` must actually have OrgScopeGuard
 * applied, because nothing else reads that metadata.
 */
describe('every route has a resolvable organization scope', () => {
  type RouteInfo = {
    controller: string;
    handler: string;
    fullPath: string;
    hasPgId: boolean;
    systemScopeReason?: string;
    isPublic: boolean;
    hasScopeGuard: boolean;
  };

  let routes: RouteInfo[];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const container = moduleRef.get(ModulesContainer, { strict: false });

    const guardsOf = (target: object): unknown[] =>
      (Reflect.getMetadata('__guards__', target) as unknown[]) ?? [];

    routes = [];

    for (const nestModule of container.values()) {
      for (const wrapper of nestModule.controllers.values()) {
        const controller = wrapper.metatype;
        if (!controller) continue;

        const controllerPath = String(
          Reflect.getMetadata(PATH_METADATA, controller) ?? '',
        );
        const classGuards = guardsOf(controller);
        const classScope = Reflect.getMetadata(SYSTEM_SCOPE_KEY, controller) as
          | string
          | undefined;
        const classPublic = Boolean(
          Reflect.getMetadata(IS_PUBLIC_KEY, controller),
        );

        const proto = controller.prototype as Record<string, unknown>;
        for (const name of Object.getOwnPropertyNames(proto)) {
          if (name === 'constructor') continue;
          const handler = proto[name];
          if (typeof handler !== 'function') continue;
          // Only methods decorated with an HTTP verb are routes.
          if (Reflect.getMetadata(METHOD_METADATA, handler) === undefined)
            continue;

          const methodPath = String(
            Reflect.getMetadata(PATH_METADATA, handler) ?? '',
          );
          const fullPath = `/${[controllerPath, methodPath]
            .map((p) => p.replace(/^\/+|\/+$/g, ''))
            .filter((p) => p && p !== '/')
            .join('/')}`;

          const methodScope = Reflect.getMetadata(SYSTEM_SCOPE_KEY, handler) as
            | string
            | undefined;
          const guards = [...classGuards, ...guardsOf(handler)];

          routes.push({
            controller: controller.name,
            handler: name,
            fullPath,
            hasPgId: fullPath.includes(':pgId'),
            systemScopeReason: methodScope ?? classScope,
            isPublic:
              classPublic ||
              Boolean(Reflect.getMetadata(IS_PUBLIC_KEY, handler)),
            hasScopeGuard: guards.some(
              (g) =>
                g === OrgScopeGuard ||
                (g as { name?: string })?.name === 'OrgScopeGuard',
            ),
          });
        }
      }
    }
  }, 60_000);

  /**
   * Routes that legitimately touch no scoped model: authentication, the health
   * probe and the service banner. Anything else added here needs a reason.
   */
  const UNSCOPED_BY_NATURE = new Set(['AuthController', 'AppController']);

  it('discovers every controller', () => {
    expect(routes.length).toBeGreaterThan(50);
    const controllers = new Set(routes.map((r) => r.controller));
    // If a controller stops being registered, its routes vanish silently —
    // which is how AccessControlModule went unnoticed.
    for (const expected of [
      'PropertyGroupsController',
      'PropertiesController',
      'TenantsController',
      'LeasesController',
      'InvoicesController',
      'PaymentsController',
      'DepositsController',
      'MeController',
      'AdminController',
      'UsersController',
    ]) {
      expect([...controllers]).toContain(expected);
    }
  });

  it('resolves a scope for every route', () => {
    const unresolvable = routes.filter(
      (r) =>
        !UNSCOPED_BY_NATURE.has(r.controller) &&
        !r.hasPgId &&
        !r.systemScopeReason &&
        !r.isPublic,
    );

    expect(
      unresolvable.map((r) => `${r.controller}.${r.handler} → ${r.fullPath}`),
    ).toEqual([]);
  });

  it('applies OrgScopeGuard wherever a scope has to be resolved', () => {
    // @SystemScope and :pgId are both inert without the guard that reads them.
    const missingGuard = routes.filter(
      (r) =>
        !UNSCOPED_BY_NATURE.has(r.controller) &&
        (r.hasPgId || r.systemScopeReason) &&
        !r.hasScopeGuard,
    );

    expect(
      missingGuard.map((r) => `${r.controller}.${r.handler} → ${r.fullPath}`),
    ).toEqual([]);
  });

  it('gives every cross-organization route a written reason', () => {
    const crossOrg = routes.filter((r) => r.systemScopeReason && !r.hasPgId);
    expect(crossOrg.length).toBeGreaterThan(0);
    for (const route of crossOrg) {
      // A reason is what makes unscoped access auditable rather than accidental.
      expect(route.systemScopeReason!.length).toBeGreaterThan(15);
    }
  });

  it('keeps org-scoped resources nested under :pgId', () => {
    // v2.1 mixed nested and flat routes; a flat route carries no scope in the
    // path, so the membership guard cannot resolve one.
    const orgResources = [
      'LeasesController',
      'TenantsController',
      'InvoicesController',
      'PaymentsController',
      'DepositsController',
    ];
    const flat = routes.filter(
      (r) => orgResources.includes(r.controller) && !r.hasPgId,
    );
    expect(
      flat.map((r) => `${r.controller}.${r.handler} → ${r.fullPath}`),
    ).toEqual([]);
  });
});
