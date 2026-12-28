# Architecture

> Describes the backend **as built**. Legacy background: [`../../docs/SPEC.md`](../../docs/SPEC.md) §2–4 (v4 spec; mostly accurate, a few drifts listed in [STATUS.md](STATUS.md)).
> Caretaker / reminder design in [`../../docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md) is a **proposal** — not built.

## 1. Stack

| Layer | Technology |
|---|---|
| API | NestJS 11 (Express 5), URI versioning, global prefix `/api` |
| ORM / DB | Prisma 7 (`@prisma/adapter-pg`) · PostgreSQL 15 |
| Auth | JWT access (15 m) + rotating refresh (7 d) · Passport · bcrypt (12 rounds) |
| Validation | `class-validator` / `class-transformer`, global `ValidationPipe` (`whitelist` + `forbidNonWhitelisted`) |
| Mail | Nodemailer (SMTP; maildev locally) |
| Rate limiting | `@nestjs/throttler` on auth endpoints |
| Scheduling | `@nestjs/schedule` is installed; **no `@Cron` runs in the API** (D-06) |
| Docs | Swagger UI at `/docs` |
| Tests | Jest 30 + ts-jest; supertest e2e against a real Postgres |
| Frontend | Next.js (App Router) in `../frontend` — separate deploy |

Docker compose (`docker-compose-db.yml`) provides Postgres, Redis, maildev, pgAdmin for local dev. Redis is provisioned but **nothing in `src/` uses it yet**.

## 2. Module map

```mermaid
flowchart TB
    subgraph Platform["Platform (SYSTEM_ADMIN)"]
      admin[admin]
      adminSettings[admin-settings]
      addonsAdmin["addons<br/>(admin catalog)"]
    end
    subgraph Identity
      auth[auth]
      users[users]
      mail[mail]
    end
    subgraph Org["Org-scoped (/property-groups/:pgId)"]
      pg[property-groups]
      props[properties<br/>units + slots]
      tenants[tenants]
      leases[leases]
      billing[billing]
      payments[payments]
      deposits[deposits]
      utilities[utilities]
      addonsOrg["addons<br/>(org catalog)"]
    end
    subgraph Tenant["Tenant portal"]
      me[me]
    end
    ac[access-control<br/>PlanAccessGuard]
    prisma[(PrismaService<br/>+ scope extension)]

    auth --> prisma
    users --> prisma
    Org --> prisma
    Platform --> prisma
    me --> prisma
    props -. "PlanAccessGuard" .-> ac
    tenants -.-> ac
    addonsOrg -.-> ac
    billing --> leases
    billing --> utilities
    payments --> billing
    auth --> mail
```

All 17 modules (including `storage`) are registered in [`src/app.module.ts`](../src/app.module.ts). Folder convention per module: `dto/`, `*.controller.ts`, `*.service.ts`, `*.module.ts`, optional `guards/`, `decorators/`, `types/`. See [`../cursor/rules/folder-structure-rules.md`](../cursor/rules/folder-structure-rules.md) (it asks for a `services/` subfolder; the codebase keeps services next to the controller — follow the codebase).

## 3. Request pipeline

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant MW as OrgScopeMiddleware
    participant G as Guards (per controller)
    participant H as Handler / Service
    participant PX as Prisma scope extension
    participant DB as PostgreSQL
    participant RI as ResponseInterceptor
    participant EF as Exception filters

    C->>MW: HTTP request
    MW->>MW: open AsyncLocalStorage scope holder (whole request)
    MW->>G: next()
    G->>G: JwtAuthGuard (verify token, load user, reject inactive)
    G->>G: RolesGuard (UserRole) / UserTypeGuard (UserType)
    G->>G: OrgScopeGuard (resolve :pgId, membership, write scope)
    G->>G: PlanAccessGuard (menu + permission from plan)
    G->>G: OrgRoleGuard (OWNER / ADMIN / STAFF)
    G->>H: authorized
    H->>PX: prisma.* query
    PX->>PX: AND propertyGroupId + deletedAt:null, stamp creates
    PX->>DB: SQL
    DB-->>H: rows
    H-->>RI: value
    RI-->>C: { data, meta? } (Decimals → strings)
    Note over EF,C: any throw → { error: { code, message, details } }
```

**Guard order matters** and is set per controller with `@UseGuards(...)` — there are no global guards. Standard stacks:

| Stack | Used by |
|---|---|
| `JwtAuthGuard, OrgScopeGuard, OrgRoleGuard` | leases, billing, payments, deposits |
| `JwtAuthGuard, UserTypeGuard, OrgScopeGuard` (+ `PlanAccessGuard` per route/class) | properties, tenants, addons (org), property-groups |
| `JwtAuthGuard, RolesGuard, UserTypeGuard, OrgScopeGuard` + `@SystemScope` | admin, admin-settings, admin addon catalog |
| `JwtAuthGuard, UserTypeGuard(TENANT), OrgScopeGuard` + `@SystemScope` | `/me` |
| `JwtAuthGuard, RolesGuard, OrgScopeGuard` + `@SystemScope` | `/users` |
| none / `ThrottlerGuard` | `/auth/*` public endpoints |

> `@OrgRoles(...)` is **inert unless `OrgRoleGuard` is in the stack**. On `property-groups` and `properties`, it is added per route.

### Guard semantics

| Guard | Rejects with | Notes |
|---|---|---|
| `JwtAuthGuard` | 401 | Honors `@Public()`. `JwtStrategy.validate` re-reads the user: deleted/inactive → 401 |
| `RolesGuard` | 403 | `UserRole` `ADMIN`/`USER` via `@Roles()` |
| `UserTypeGuard` | 403 | `UserType` via `@UserTypes()`. No decorator → pass |
| `OrgScopeGuard` | 404 non-member · 403 pending invite / suspended org · 401 no user | Skips when `@SystemScope` present; sets `request.orgMember` |
| `PlanAccessGuard` | 403 `PLAN_ACCESS_DENIED` | No-op when `PLAN_ENTITLEMENTS_ENABLED=false`; always passes `SYSTEM_ADMIN` |
| `OrgRoleGuard` | 403 | **Exact** role-code match — `OWNER` does not imply `ADMIN`; list every allowed role |

## 4. Authorization model

Three independent axes. A request must satisfy the ones its route declares.

| Axis | Values | Where stored | Enforced by |
|---|---|---|---|
| Platform role | `ADMIN`, `USER` | `User.role` | `RolesGuard` |
| Platform type | `SYSTEM_ADMIN`, `LANDLORD`, `TENANT` | `User.userType` | `UserTypeGuard` |
| Org role | `OWNER`, `ADMIN`, `STAFF` | `PropertyGroupMember` → `OrgRole.code` | `OrgRoleGuard` |
| Plan entitlement | menu + permission codes | `SubscriptionPlan*` join tables | `PlanAccessGuard` (flagged) |
| RentHub team role | admin menus + `ADMIN_*` permissions, union over a person's roles | `UserAccessRole`, `AccessRoleMenu`, `AccessRolePermission` | `AdminPermissionGuard` + `@RequirePermission` (D-17) |

## 5. Org scoping (the central safety mechanism)

Isolation is a **mechanism, not a discipline**. A service cannot read or write another org's row because it never composes the final `where`.

1. `OrgScopeMiddleware` opens an empty holder in `AsyncLocalStorage` for the whole request.
2. `OrgScopeGuard` resolves `:pgId`, verifies live membership, and writes `{ kind: 'org', propertyGroupId }`. Routes with `@SystemScope('<reason>')` write `{ kind: 'system', reason }` instead.
3. The Prisma extension ([`prisma-scope.extension.ts`](../src/prisma/prisma-scope.extension.ts)) wraps every operation:
   - **Reads:** `AND` the scope predicate; add `deletedAt: null` (recursively into nested `include`/`select`); an explicit `deletedAt` in the caller's `where` wins (restore/audit paths).
   - **Creates / upserts:** stamp `propertyGroupId`.
   - **Updates / deletes:** `AND` the scope predicate.
   - **Hard `delete`/`deleteMany`** on soft-deletable models → throws `HardDeleteError`.
   - **View models:** any write throws.
   - **No scope on a scoped model** → throws `MissingOrgScopeError` (loud, not a silent leak).
4. `SCOPE_CONFIG … satisfies Partial<Record<Prisma.ModelName, ScopeKind>>` — adding a model without classifying it fails type-checking.

Cross-org access in code (workers, seeds, the guard's own membership lookup) must use `runAsSystem('<reason>', fn)`. The reason is mandatory and greppable.

```ts
// Allowed: a named, deliberate cross-org read
await runAsSystem('resolving org membership before a scope exists', () =>
  this.prisma.propertyGroupMember.findFirst({ where: { propertyGroupId, userId } }));
```

**Other consequences**
- Express 5: the middleware is registered with `forRoutes('*splat')`. `'*'` silently matches nothing — this shipped as a real bug.
- Non-members get **404**, not 403: whether an org exists is itself information.
- `relation-map.generated.ts` (from `npm run gen:relations`) feeds the nested soft-delete filter. `npm run check:relations` fails CI if it is stale.

## 6. Authentication

Details: [`../AUTHENTICATION_FLOW_EXPLANATION.md`](../AUTHENTICATION_FLOW_EXPLANATION.md) (legacy walk-through; verify against `src/auth`).

| Item | Value (see `src/auth/constants/auth.constants.ts`) |
|---|---|
| Access token | JWT, 15 m, `JWT_ACCESS_SECRET` |
| Refresh token | 7 d, rotated on use, stored in `refresh_tokens` |
| Email verification token | 24 h |
| Password reset token | 1 h |
| Lockout | 5 failed logins → 15 min (`lockedUntil`) |
| Throttle | `ThrottlerGuard` on register / login / forgot-password / change-password |

⚠ `AUTH_CONSTANTS` has hard-coded **fallback secrets** (`default-secret`). Production must set `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET`.

Login routing is decided by `userType`: `SYSTEM_ADMIN` → admin app, `LANDLORD` → org picker / `/{pgId}/overview`, `TENANT` → `/portal`.

## 7. Domain rules worth stating once

### Billing — line-contributor interface
[`invoice-line-contributor.ts`](../src/billing/invoice-line-contributor.ts) is the extension seam. Assembly collects `InvoiceLineDraft`s from registered contributors. Three are registered: rent, flat add-ons (`unit_addon`) and utility shares (`allocation_share`). Assembly is idempotent three ways: the invoice by `UNIQUE(leaseId, periodStart)`, a contributor's lines by their declared `sourceType`, and manual lines are never touched.

### `BillingRunService`
One billing cycle for one org, triggered by `POST /property-groups/:pgId/billing/run` (OWNER). Returns a `BillingRunReport`: leases activated/expired, invoices created/refreshed/issued/marked overdue, late fees applied, skipped. Evaluated against the org's **local date** (`timezone`), not server time. It is deliberately *not* a cron — scheduling belongs in a separate worker (D-06).

### Utilities
Readings are quantities; an **allocation run** prices them. A run is computed as a DRAFT from unbilled readings, then finalized (by hand, or by the billing run when the account has `autoFinalize` and no warnings). The engine splits each reading interval by days across the leases in the room; empty days are the owner's. The billing run finalizes before assembly. Shares are bound to invoice lines at issue and released on void.

Meter photos go through `StorageService` (`local` for development, `s3` in production); the database stores keys and clients get 15-minute signed links.

### Payments are receipts
`Payment` records money received; `PaymentAllocation` decides which invoice it settles. Supports partial payment, overpayment kept as unallocated credit, re-allocation, and refunds that reverse allocations. DB trigger blocks over-allocation.

### Deposits
`DepositLedger` is append-only and signed. A lease can only `close` when the ledger balance is zero.

### Money
All amounts use [`money.util.ts`](../src/common/money/money.util.ts) (`Decimal`, scale 2, half-up; rates scale 4). `ResponseInterceptor` serializes Decimals as strings.

### Plan limits
[`subscription-limit.helper.ts`](../src/common/helpers/subscription-limit.helper.ts) enforces property/unit/tenant limits on create. Over-limit returns **402** with the limit, current usage, and upgrade target in the body. TRIALING subscriptions count as active.

### Audit & soft delete
`createAuditTrail()` ([`audit.helper.ts`](../src/common/helpers/audit.helper.ts)) writes `AuditTrail` rows. Soft delete via [`soft-delete.helper.ts`](../src/common/helpers/soft-delete.helper.ts).

## 8. Plan entitlements (`PlanAccessGuard`)

```mermaid
flowchart LR
    R[Request with @RequireMenu / @RequirePermission] --> F{PLAN_ENTITLEMENTS_ENABLED?}
    F -- no --> OK[allow]
    F -- yes --> SA{SYSTEM_ADMIN?}
    SA -- yes --> OK
    SA -- no --> PG[resolve pgId from request]
    PG --> AC["AccessControlService.getAccessContext(pgId)<br/>ACTIVE subscription → plan → menus + permissions<br/>60 s in-memory cache"]
    AC --> CHK{menu & permission in plan?}
    CHK -- yes --> OK
    CHK -- no --> DENY["403 PLAN_ACCESS_DENIED"]
```

- Codes live in [`access-control/constants`](../src/access-control/constants) (`MENU_CODES`, `PERMISSION_CODES`).
- Only an **ACTIVE** subscription yields an access context (TRIALING does not — differs from plan *limits*, which accept trialing).
- The in-memory cache is per-process, TTL 60 s; `accessPolicyVersion` on the plan identifies policy revisions.
- Flag defaults to **off** (`env.example`). Turning it on is a behavior change — ask first.

## 9. Response and error contracts

**Success** — `ResponseInterceptor` wraps everything:
```json
{ "data": { }, "meta": { "page": 1, "limit": 20, "total": 134 } }
```
A handler that already returns `{ data, meta }` passes through.

**Error** — both exception filters build the body through one `buildErrorBody()`:
```json
{ "error": { "code": "VALIDATION_ERROR", "message": "2 fields failed validation",
             "details": [{ "message": "email must be an email" }] } }
```
- Status → default code: `BAD_REQUEST`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `UNPROCESSABLE_ENTITY`, `PAYMENT_REQUIRED`, `TOO_MANY_REQUESTS`, else `ERROR`.
- A service may throw `{ code, message, details }` to name a domain outcome (`DEPOSIT_UNRESOLVED`, `ILLEGAL_LEASE_TRANSITION`, `PLAN_ACCESS_DENIED`); the code is preserved. Clients branch on `code`.
- **403 vs 409:** the frontend redirects to `/forbidden` on any 403. Business-rule rejections must be **409** (D-03).

## 10. Workers & async work

There is no worker process yet. Anything that must run on a schedule (`expire` leases, mark overdue, reminders) is today invoked through `BillingRunService` via the API endpoint. The target design — a separate worker process using `runAsSystem` — is in [DECISIONS.md D-06](DECISIONS.md) and the legacy spec. Do **not** add `@Cron` to API modules.
