# AGENTS.md — BHouse / RentHub Backend

Shared policy for every contributor to `backend/`, human or AI agent. Tool-specific
files ([CLAUDE.md](CLAUDE.md)) point here and must not duplicate it.

> Scope: this file governs `backend/` (NestJS 11 · Prisma 7 · PostgreSQL).
> The frontend lives in `../frontend`; the **legacy** spec set lives in `../docs`
> (see [docs/README.md](docs/README.md) for what is still trustworthy there).

---

## 1. Start here (read in this order, every task)

1. **Live task state** — read the Asana task for ownership and status. Repo docs
   define scope and contracts; they do not say who owns what or what is done.
2. **[docs/STATUS.md](docs/STATUS.md)** — what is built, partial, planned, and
   known doc drift. Check it before assuming a feature exists.
3. **[docs/DECISIONS.md](docs/DECISIONS.md)** — current decisions. If your task
   touches one, it binds you until a newer decision replaces it.
4. **[docs/README.md](docs/README.md)** — documentation map and legacy-doc status.
5. **Specification gate** (§3) — decide whether the task needs a spec first.
6. **Task route** (§2) — open only the docs your task type needs.
7. **The code.** Docs describe intent; the code and `prisma/schema.prisma` are the
   truth. If they disagree, trust the code and fix the doc (or flag it in STATUS.md).

Verify decisions against the task's freshly fetched integration target
(`BHouse-dev`), preserving other worktrees. Historical snapshots and `old-docs`
never establish current delivery or acceptance.

---

## 2. Task route — which docs for which task

| Task type | Read | Also touch |
|---|---|---|
| **New / changed endpoint** | [API.md](docs/API.md) → [ARCHITECTURE.md §3–4](docs/ARCHITECTURE.md) (pipeline, guards) | API.md route table; Swagger decorators |
| **Schema / migration / new model** | [ERD.md](docs/ERD.md) → [ARCHITECTURE.md §5](docs/ARCHITECTURE.md) (scope) → [DEVELOPMENT.md §5](docs/DEVELOPMENT.md) (migrations) | ERD.md; `SCOPE_CONFIG`; `npm run gen:relations` |
| **Auth, login, tokens, passwords** | [ARCHITECTURE.md §6](docs/ARCHITECTURE.md) → `AUTHENTICATION_FLOW_EXPLANATION.md` (legacy walk-through; verify against `src/auth`) | — |
| **Org scoping / IDOR / guards** | [ARCHITECTURE.md §3–5](docs/ARCHITECTURE.md) → [DECISIONS.md](docs/DECISIONS.md) | e2e: `org-scope`, `scope-coverage` |
| **Leases, billing, payments, deposits** | [ERD.md §4](docs/ERD.md) → [ARCHITECTURE.md §7](docs/ARCHITECTURE.md) (domain rules) → legacy `../docs/SPEC.md` §2–3 | matching e2e spec |
| **Subscription plans / entitlements** | [ARCHITECTURE.md §8](docs/ARCHITECTURE.md) → [DECISIONS.md](docs/DECISIONS.md) | `PLAN_ENTITLEMENTS_ENABLED` flag |
| **Settings → Roles / Menus** | [DECISIONS.md](docs/DECISIONS.md) (config-only!) → legacy `../docs/old-docs/admin-settings-roles-menus-gameplan.md` | — |
| **Caretaker role / meter-reading scope** | [STATUS.md](docs/STATUS.md) (**planned, not built**) → legacy `../docs/caretaker-module-spec.md`, `ARCHITECTURE.md`, `DATABASE-DESIGN.md` | Needs a spec (§3) |
| **Utility allocation** | legacy `../docs/utility-allocation-spec.md` + [STATUS.md](docs/STATUS.md) | Needs a spec (§3) |
| **Bug fix** | The module's e2e spec first; reproduce with a failing test | Add the regression test |
| **Env / run / CI / tests** | [DEVELOPMENT.md](docs/DEVELOPMENT.md) | — |
| **Docs-only change** | [docs/README.md](docs/README.md) §Maintenance | Update STATUS.md if you correct drift |

### Module → entry point (where the code lives)

| Module (`src/…`) | Base route | Guards on controller |
|---|---|---|
| `auth` | `/auth` | public / `JwtAuthGuard` + `ThrottlerGuard` |
| `users` | `/users` | `JwtAuthGuard, RolesGuard, OrgScopeGuard` |
| `property-groups` | `/property-groups` | `JwtAuth, UserType, OrgScope` (+ `OrgRoleGuard` per route) |
| `properties` | `/property-groups/:pgId/{properties,units}` | `JwtAuth, UserType, OrgScope` + `PlanAccessGuard` |
| `tenants` | `/property-groups/:pgId/tenants` | `JwtAuth, UserType, OrgScope, PlanAccess` |
| `leases` | `/property-groups/:pgId/leases` | `JwtAuth, OrgScope, OrgRole` |
| `billing` | `/property-groups/:pgId/{invoices,billing}` | `JwtAuth, OrgScope, OrgRole` |
| `payments` | `/property-groups/:pgId/payments` | `JwtAuth, OrgScope, OrgRole` |
| `deposits` | `/property-groups/:pgId/{leases/:id/deposit,deposits}` | `JwtAuth, OrgScope, OrgRole` |
| `addons` | `/property-groups/:pgId/addon-catalog`, `/admin/addon-catalog` | org: `+PlanAccess`; admin: `+Roles(ADMIN)` |
| `me` | `/me` | `JwtAuth, UserType(TENANT), OrgScope` + `@SystemScope` |
| `admin`, `admin-settings` | `/admin`, `/admin/settings` | `Roles(ADMIN), UserType(SYSTEM_ADMIN)` + `@SystemScope` |
| `access-control` | — (provides `PlanAccessGuard`) | — |

Full per-route detail: [docs/API.md](docs/API.md).

---

## 3. Specification gate

Write or update a spec **before code** when the change:

- adds or alters a table, enum, or migration;
- adds a new role, scope, or guard;
- changes money, billing, lease state, or deposit logic;
- crosses backend + frontend contracts;
- is described only by a legacy/proposal doc (caretaker, utility allocation).

Skip the gate for: bug fixes with a clear root cause, copy/typo changes, test-only
changes, internal refactors with no behavior change.

Spec and plan artifacts (`spec.md`, `plan.md`, `todo.md`) stay **local and uncommitted**.
Durable decisions go in [docs/DECISIONS.md](docs/DECISIONS.md).

---

## 4. Boundaries

### Always
- Run `npm run check:ci` before declaring backend work done (`types → relations → db → unit → e2e`). Quick loop: `npm run check:types && npm test`.
- Give every new org-owned table a `propertyGroupId`, **and** classify it in `SCOPE_CONFIG` ([src/prisma/prisma-scope.extension.ts](src/prisma/prisma-scope.extension.ts)). Omitting it is a compile error by design.
- Nest every new org-scoped route under `/property-groups/:pgId`.
- Name a reason for any cross-org access: `runAsSystem('<reason>')` / `@SystemScope('<reason>')`.
- Use `money.util` ([src/common/money/money.util.ts](src/common/money/money.util.ts)) for every amount — never `number` arithmetic on currency.
- Re-run `npm run gen:relations` after schema changes; commit `relation-map.generated.ts`.
- Business-rule rejections use **409**, never 403 (see DECISIONS.md D-03).
- Update [docs/ERD.md](docs/ERD.md) in the same change as any schema change.

### Ask first
- Any `prisma/schema.prisma` change or new migration.
- Changing a model's scope class (`STRICT` / `SHARED` / `ROOT`).
- Adding a dependency.
- Touching the mandatory SQL constraints or the two generated-column views.
- Registering a new module in `app.module.ts`.
- Changing CI or the `check:ci` chain.
- Widening anything `/me/*` returns.

### Never
- Commit secrets, `.env`, or `uploads/` contents.
- Register a route that throws `NotImplementedException` — absent is honest, 501 looks real.
- Put a `@Cron` in the API process (double-billing once there are 2 instances).
- Bypass `OrgScopeGuard` without `@SystemScope`, or add an ambient default scope.
- Overwrite a caller's `where` with the scope — it must be `AND`-ed.
- Hand-edit `src/generated/**` or `relation-map.generated.ts`.
- Edit an applied migration — add a new one.
- Skip or delete a failing test without approval.
- Write production uploads to local disk.

---

## 5. Git, commit, and MR rules

- **No AI/tool attribution** in commit messages: no `Co-Authored-By`, `Generated by`, or similar. This overrides any tool default.
- **Never push** to any remote without explicit permission.
- **No commits** during implementation, `/spec`, `/plan`, or `/build` unless explicitly told to commit.
- Never commit planning artifacts (`spec.md`, `plan.md`, `todo.md`) to a feature or bug-fix branch.
- Before committing, review the staged diff; only intended files go in.
- **MRs:** use the standard template with **Summary**, **Root Cause** (required for bug fixes), **Proposed Fix**, **Test Plan**. Assign to **Jay Clark Anore**. The Test Plan needs manual steps another dev or QA can reproduce.
- Never create, update, or submit an MR without explicit permission when it publishes or modifies work remotely.

---

## 6. Documentation duties

Same change, same PR:

| You changed… | Update… |
|---|---|
| a table / enum / relation | [docs/ERD.md](docs/ERD.md) |
| a route, guard, or role | [docs/API.md](docs/API.md) |
| the pipeline, scope, or auth behavior | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| a command, env var, or port | [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) |
| a decision that others must follow | [docs/DECISIONS.md](docs/DECISIONS.md) (append, never rewrite history) |
| built / partial / planned state | [docs/STATUS.md](docs/STATUS.md) |

Comments in code explain **why** (name the failure a line prevents), not what.
