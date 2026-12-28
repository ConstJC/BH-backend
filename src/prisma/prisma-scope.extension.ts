import { Prisma } from '../generated/prisma/client';
import { currentScope } from '../common/scope/org-scope.context';
import { RELATION_MAP, SOFT_DELETABLE_MODELS } from './relation-map.generated';

/**
 * How a model relates to organization scope.
 *
 * STRICT  — every row belongs to exactly one org. Reads, writes and deletes are
 *           confined to the current org.
 * SHARED  — propertyGroupId is nullable, where NULL means platform-wide (the
 *           add-on catalog, platform notices). Reads see the org's own rows plus
 *           the platform ones; writes only ever touch the org's own.
 * ROOT    — property_groups itself. Its `id` *is* the scope key.
 */
type ScopeKind = 'STRICT' | 'SHARED' | 'ROOT';

/**
 * Every model, classified. Anything absent is genuinely global (users, tokens,
 * plan catalog, feature catalog) and is left alone.
 *
 * `satisfies` ties this table to Prisma's generated model names, so adding a
 * scoped model without classifying it here is a compile error rather than a
 * silent cross-org leak.
 */
const SCOPE_CONFIG = {
  PropertyGroup: 'ROOT',
  PropertyGroupMember: 'STRICT',
  PropertyMemberAccess: 'STRICT',
  Subscription: 'STRICT',
  SubscriptionInvoice: 'STRICT',
  Property: 'STRICT',
  Unit: 'STRICT',
  UnitSlot: 'STRICT',
  Tenant: 'STRICT',
  Lease: 'STRICT',
  LeaseRentSchedule: 'STRICT',
  LeaseDocument: 'STRICT',
  Invoice: 'STRICT',
  InvoiceLine: 'STRICT',
  Payment: 'STRICT',
  PaymentAllocation: 'STRICT',
  PaymentRefund: 'STRICT',
  PaymentTransaction: 'STRICT',
  DepositLedger: 'STRICT',
  MoveOutInspection: 'STRICT',
  UnitAddon: 'STRICT',
  UtilityReading: 'STRICT',
  Meter: 'STRICT',
  UtilityAccount: 'STRICT',
  UtilityAccountMember: 'STRICT',
  AllocationRun: 'STRICT',
  AllocationShare: 'STRICT',
  LeaseOccupantCount: 'STRICT',
  Inquiry: 'STRICT',
  AuditTrail: 'STRICT',
  InvoiceBalanceView: 'STRICT',
  UtilityReadingView: 'STRICT',
  UnitAddonCatalog: 'SHARED',
  Notification: 'SHARED',
} satisfies Partial<Record<Prisma.ModelName, ScopeKind>>;

/**
 * Recursively excludes soft-deleted rows from nested reads.
 *
 * Injecting `deletedAt: null` into the top-level `where` says nothing about
 * relations, so `include: { invoices: true }` on a lease would still return
 * soft-deleted invoices. That is not cosmetic: a refund soft-deletes its
 * allocations, and an invoice recomputing its balance over a nested include
 * would keep counting money that had been reversed.
 *
 * An explicit `where` from the caller wins, which is what lets an admin or a
 * restore path look at deleted rows on purpose.
 */
function filterNestedSoftDeletes(model: string, node: unknown): void {
  if (!node || typeof node !== 'object') return;

  const relations = RELATION_MAP[model];
  if (!relations) return;

  for (const container of ['include', 'select'] as const) {
    const branch = (node as Record<string, unknown>)[container];
    if (!branch || typeof branch !== 'object') continue;

    const fields = branch as Record<string, unknown>;

    for (const [field, value] of Object.entries(fields)) {
      const relation = relations[field];
      if (!relation) continue;

      // Only a list relation accepts a nested `where`; Prisma rejects one on a
      // to-one include. A to-one still needs walking, though, so filters reach
      // list relations nested underneath it.
      if (relation.isList && SOFT_DELETABLE_MODELS.has(relation.target)) {
        // `true` carries no args, so it becomes an object to hold the filter.
        const args: Record<string, unknown> =
          value === true || value == null
            ? ((fields[field] = {}) as Record<string, unknown>)
            : (value as Record<string, unknown>);
        if (typeof args !== 'object') continue;

        const where = (args.where ?? {}) as Record<string, unknown>;
        // An explicit deletedAt from the caller wins, which is what lets a
        // restore or audit path look at deleted rows deliberately.
        if (!('deletedAt' in where)) {
          args.where = { ...where, deletedAt: null };
        }
        filterNestedSoftDeletes(relation.target, args);
        continue;
      }

      if (value && typeof value === 'object') {
        filterNestedSoftDeletes(relation.target, value);
      }
    }
  }
}

const READ_OPERATIONS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
]);

/** Operations whose `where` selects existing rows to change. */
const MUTATING_WHERE_OPERATIONS = new Set([
  'update',
  'updateMany',
  'delete',
  'deleteMany',
  'upsert',
]);

const CREATE_OPERATIONS = new Set([
  'create',
  'createMany',
  'createManyAndReturn',
]);

/** Views are read-only; a write to one is a bug, not a permission problem. */
const VIEW_MODELS = new Set<string>([
  'InvoiceBalanceView',
  'UtilityReadingView',
]);

export class MissingOrgScopeError extends Error {
  constructor(model: string, operation: string) {
    super(
      `${model}.${operation}() ran with no organization scope. Wrap the call in ` +
        `runInOrgScope(pgId, ...) — normally done by OrgScopeGuard from the ` +
        `:pgId route parameter — or in runAsSystem('<reason>', ...) if it is ` +
        `deliberately cross-organization.`,
    );
    this.name = 'MissingOrgScopeError';
  }
}

export class HardDeleteError extends Error {
  constructor(model: string, operation: string) {
    super(
      `${model}.${operation}() would hard-delete a soft-deletable row. Set ` +
        `deletedAt instead — see src/common/helpers/soft-delete.helper.ts.`,
    );
    this.name = 'HardDeleteError';
  }
}

type QueryArgs = {
  where?: Record<string, unknown>;
  data?: Record<string, unknown> | Record<string, unknown>[];
};

/**
 * Composes the scope predicate with whatever the caller asked for, using AND.
 *
 * It must not overwrite the caller's own filter. If a service asks for another
 * organization's row by id, the right answer is "no such row" — substituting
 * the caller's own row instead would hand back a *different* record than the
 * one requested, and a service acting on it would quietly operate on the wrong
 * org. ANDing makes a mismatch return nothing.
 */
function scopeWhere(
  where: Record<string, unknown> | undefined,
  kind: ScopeKind,
  propertyGroupId: string,
  allowShared: boolean,
): Record<string, unknown> {
  const base = where ?? {};
  const existingAnd = Array.isArray(base.AND)
    ? (base.AND as unknown[])
    : base.AND
      ? [base.AND]
      : [];

  const predicate =
    kind === 'ROOT'
      ? { id: propertyGroupId }
      : kind === 'SHARED' && allowShared
        ? // Platform-wide rows (propertyGroupId IS NULL) are readable by every
          // org — the shared add-on catalog and platform notices.
          { OR: [{ propertyGroupId }, { propertyGroupId: null }] }
        : { propertyGroupId };

  return { ...base, AND: [...existingAnd, predicate] };
}

/**
 * Injects organization scope and the soft-delete filter into every query.
 *
 * This is the mechanism that removes the IDOR class rather than defending
 * against it endpoint by endpoint: a service physically cannot read or write
 * another organization's row through this client, because it never gets to
 * compose the final `where`.
 */
export function orgScopeExtension() {
  return Prisma.defineExtension({
    name: 'renthub-org-scope',
    query: {
      $allModels: {
        async $allOperations({
          model,
          operation,
          args,
          query,
        }: {
          model: string;
          operation: string;
          args: unknown;
          query: (args: QueryArgs) => Promise<unknown>;
        }) {
          const kind = (SCOPE_CONFIG as Record<string, ScopeKind | undefined>)[
            model
          ];
          const softDeletable = SOFT_DELETABLE_MODELS.has(model);
          const isRead = READ_OPERATIONS.has(operation);
          const nextArgs: QueryArgs = { ...(args as QueryArgs) };

          if (
            softDeletable &&
            (operation === 'delete' || operation === 'deleteMany')
          ) {
            throw new HardDeleteError(model, operation);
          }

          if (VIEW_MODELS.has(model) && !isRead) {
            throw new Error(
              `${model} is a read-only view; ${operation}() is not allowed.`,
            );
          }

          // Exclude soft-deleted rows from every read, so no service has to
          // remember a `deletedAt: null` filter. An explicit deletedAt filter
          // wins, which is what lets an admin restore or audit deleted rows.
          if (isRead) {
            if (softDeletable) {
              const where = nextArgs.where ?? {};
              if (!('deletedAt' in where)) {
                nextArgs.where = { ...where, deletedAt: null };
              }
            }
            // Relations too, or a nested include returns deleted children.
            filterNestedSoftDeletes(model, nextArgs);
          }

          if (!kind) {
            return await query(nextArgs);
          }

          const scope = currentScope();
          if (!scope) {
            throw new MissingOrgScopeError(model, operation);
          }
          if (scope.kind === 'system') {
            return await query(nextArgs);
          }

          const pgId = scope.propertyGroupId;

          if (isRead || MUTATING_WHERE_OPERATIONS.has(operation)) {
            // A SHARED model's platform-wide rows are readable but never
            // writable from inside an org — the spec's "org-owned entries only".
            nextArgs.where = scopeWhere(nextArgs.where, kind, pgId, isRead);
          }

          if (CREATE_OPERATIONS.has(operation) || operation === 'upsert') {
            const stamp = (row: Record<string, unknown>) =>
              kind === 'ROOT' ? row : { ...row, propertyGroupId: pgId };

            if (operation === 'upsert') {
              const upsertArgs = nextArgs as QueryArgs & {
                create?: Record<string, unknown>;
              };
              if (upsertArgs.create) {
                upsertArgs.create = stamp(upsertArgs.create);
              }
            } else if (Array.isArray(nextArgs.data)) {
              nextArgs.data = nextArgs.data.map(stamp);
            } else if (nextArgs.data) {
              nextArgs.data = stamp(nextArgs.data);
            }
          }

          return await query(nextArgs);
        },
      },
    },
  });
}
