import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * The scope every database query runs under.
 *
 * v4 §Architecture: "Scoping is now a mechanism, not a discipline." v2.1 left
 * each service to re-derive the caller's organization by hand, and three write
 * endpoints shipped with no membership check at all. Here the scope is
 * established once — by OrgScopeGuard, from the :pgId route parameter — and the
 * Prisma extension applies it to every query without a service being able to
 * forget.
 *
 * There is no ambient default. A scoped query with no scope throws, so the
 * failure mode of a forgotten annotation is a loud error rather than a silent
 * cross-organization read.
 */
export type OrgScope =
  | {
      kind: 'org';
      /** Resolved from :pgId in the route path, after membership is verified. */
      propertyGroupId: string;
    }
  | {
      kind: 'system';
      /**
       * Why this call may see across organizations — a platform-admin route, a
       * worker, a webhook, or the seeder. Recorded so unscoped access is always
       * a deliberate, named decision; grep for it to audit every such path.
       */
      reason: string;
    };

/**
 * A mutable holder rather than the scope itself: the request enters async
 * context in middleware, before membership has been checked, and the guard
 * fills in the scope afterwards.
 */
type ScopeHolder = { scope?: OrgScope };

const storage = new AsyncLocalStorage<ScopeHolder>();

/**
 * Opens an empty scope holder for the lifetime of one request. Called by
 * OrgScopeMiddleware so that everything downstream — guards, interceptors, the
 * handler, and any promise it awaits — shares one holder.
 */
export function runWithScopeHolder<T>(fn: () => T): T {
  return storage.run({}, fn);
}

/**
 * Records the resolved scope for the current request. Throws if no holder is
 * open, which means the middleware was not applied to this route.
 */
export function setCurrentScope(scope: OrgScope): void {
  const holder = storage.getStore();
  if (!holder) {
    throw new Error(
      'No scope holder is open for this request. OrgScopeMiddleware must run ' +
        'before OrgScopeGuard — check its registration in AppModule.',
    );
  }
  holder.scope = scope;
}

/**
 * Runs `fn` scoped to one organization. Used by workers, tests and the seeder;
 * inside a request the guard has already done this.
 *
 * Both helpers await `fn()` *inside* the async context on purpose. A Prisma
 * promise is lazy — nothing runs until it is awaited — so returning one from a
 * plain `storage.run(...)` callback would execute the query after the context
 * had already been left, and the extension would see no scope at all.
 */
export function runInOrgScope<T>(
  propertyGroupId: string,
  fn: () => T | Promise<T>,
): Promise<T> {
  return storage.run(
    { scope: { kind: 'org', propertyGroupId } },
    async () => await fn(),
  );
}

/**
 * Runs `fn` with cross-organization access. Every caller must name a reason.
 */
export function runAsSystem<T>(
  reason: string,
  fn: () => T | Promise<T>,
): Promise<T> {
  return storage.run(
    { scope: { kind: 'system', reason } },
    async () => await fn(),
  );
}

export function currentScope(): OrgScope | undefined {
  return storage.getStore()?.scope;
}

/** The current organization id, or undefined outside an org scope. */
export function currentPropertyGroupId(): string | undefined {
  const scope = currentScope();
  return scope?.kind === 'org' ? scope.propertyGroupId : undefined;
}
