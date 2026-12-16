# Current decisions

Binding until a newer entry replaces them. **Append; never rewrite history** — to change a decision, add a new row that supersedes the old one and mark the old one `Superseded by D-xx`.

Format: **Decision** · **Why** · **How to apply** · **Source** (where the evidence lives).

| ID | Status | One-line |
|---|---|---|
| D-01 | Active | Org isolation is a mechanism (guard + Prisma extension), not per-service discipline |
| D-02 | Active | Non-members get 404, not 403 |
| D-03 | Active | Business-rule rejections are 409, never 403 |
| D-04 | Active | Settings → Roles/Menus is config-only; no runtime enforcement |
| D-05 | Active | Two separate access catalogs: plan entitlements vs. access roles |
| D-06 | Active | No `@Cron` in the API process; billing is an explicit, org-scoped run |
| D-07 | Active | Money is `Decimal`, never `number` |
| D-08 | Active | The lease transition table is the only writer of `Lease.status` |
| D-09 | Active | Never register a route that answers 501 |
| D-10 | Active | Caretaker role + auto-reminders are **proposed, not approved/built** |
| D-11 | Active | Code and `schema.prisma` outrank every doc |
| D-12 | Active | Plan entitlements are feature-flagged **off** by default |

---

### D-01 · Org isolation is a mechanism
- **Decision:** `OrgScopeMiddleware` + `OrgScopeGuard` + the Prisma scope extension scope every query. There is no ambient default; a scoped query with no scope throws.
- **Why:** v2.1 relied on each service to re-derive the org by hand; three write endpoints shipped with no membership check.
- **How to apply:** nest org routes under `/property-groups/:pgId`; classify new models in `SCOPE_CONFIG`; cross-org code uses `runAsSystem('<reason>')` / `@SystemScope('<reason>')`.
- **Source:** `src/prisma/prisma-scope.extension.ts`, `src/common/guards/org-scope.guard.ts`, `test/scope-coverage.e2e-spec.ts`; legacy `../../docs/SPEC.md` §4.

### D-02 · 404 for non-members
- **Decision:** A user who isn't a member of `:pgId` gets 404 "not found".
- **Why:** whether an org exists is itself information a stranger shouldn't be able to probe.
- **How to apply:** don't "improve" this to 403. Pending invite / suspended org are the only 403s from the guard.
- **Source:** `OrgScopeGuard`.

### D-03 · 409, not 403, for business rules
- **Decision:** Rule violations (illegal lease transition, archiving a system role, deposit not zero, stale `version`) return **409** with a domain `code`.
- **Why:** the frontend `apiClient` redirects to `/forbidden` on *any* 403, so a rule rejection would eject the user from the page.
- **How to apply:** 403 only means "you may not do this at all" (role/type/plan). Everything else is 400/402/404/409/422.
- **Source:** frontend `apiClient` behavior; project memory (2026-12-10).

### D-04 · Roles/Menus is config-only
- **Decision:** Settings → Roles and Menus (`AccessRole`, `AccessMenu`, `AccessRoleMenu`; `/admin/settings/*`) is a configuration UI + API. Nothing assigns an `AccessRole` to a user, and nothing checks one. The permission matrix (`AccessPermission`) and user-role assignment are **deliberately deferred**.
- **Why:** the approved slice (built 2026-12-10) was config only; enforcement is a separate, larger piece with its own spec.
- **How to apply:** never claim a role edit "takes effect". If asked to "make roles work", the follow-up is `UserAccessRole` + assignment on the Users page + sidebar filtering + a guard + the permission matrix — spec it first (AGENTS.md §3).
- **Source:** migration `20261210100000_access_roles_menus`; `src/admin-settings/`; legacy `../../docs/old-docs/admin-settings-roles-menus-*.md`.

### D-05 · Two catalogs, don't merge
- **Decision:** `FeatureMenu`/`FeaturePermission` (+ `SubscriptionPlanMenu`/`Permission`) gate **landlord features by subscription plan** via `PlanAccessGuard`. `AccessRole`/`AccessMenu` are the admin-portal role/menu config (D-04).
- **Why:** different audiences, lifecycles, and enforcement status.
- **How to apply:** a new landlord feature adds a code to `access-control/constants` and a plan join row — not an `AccessMenu`.

### D-06 · No cron in the API
- **Decision:** No `@Cron` in API modules. Billing/lease-expiry/overdue runs go through `BillingRunService.run(pgId)` (`POST …/billing/run`, OWNER). A scheduled worker, when built, is a separate process using `runAsSystem`.
- **Why:** a bare `@Cron` in the API runs on every instance and in server time → double billing. v2.1's `PaymentsCron` did exactly that and was removed.
- **How to apply:** evaluate billing against the **org's timezone**, not server time. Idempotency is already enforced by `UNIQUE(leaseId, periodStart)`.
- **Source:** `src/payments/payments.module.ts` comment; `billing-run.service.ts`.

### D-07 · Money is Decimal
- **Decision:** `DECIMAL(12,2)` in DB, Prisma `Decimal` in code, `money.util` for arithmetic, strings in JSON.
- **Why:** a float sum of invoice lines drifts from the total and then disagrees with the GENERATED `balance` column.

### D-08 · Lease status has one writer
- **Decision:** only `LEASE_TRANSITIONS` in `lease-state-machine.ts` changes `Lease.status`; one endpoint per transition; `expire` is worker-only.
- **How to apply:** to add a transition, add a table row + endpoint + e2e case; don't `update({ status })` anywhere else.

### D-09 · No 501 routes
- **Decision:** Absent is honest; a route that throws `NotImplementedException` looks implemented. Register a module only when every route works.
- **Source:** the `AdminSettingsModule` registration comment in `app.module.ts` (it was withheld until implemented).

### D-10 · Caretaker & automated reminders are a proposal
- **Decision:** The legacy docs `caretaker-module-spec.md`, `PROJECT-OVERVIEW.md`, `ARCHITECTURE.md`, `DATABASE-DESIGN.md`, `ENTITY-DIAGRAM.md` (root `docs/`) describe `CaretakerAssignment`, `BillingReminderSetting`, `CaretakerScopeGuard`, `UPCOMING_BILL_REMINDER`. **None exist in the schema or code.** They are Draft v1.0 and unapproved.
- **How to apply:** don't reference these tables as if present; implementing needs a spec + schema approval. Note the design assumes BullMQ/Redis, which isn't wired in.

### D-11 · Code outranks docs
- **Decision:** `prisma/schema.prisma` and `src/` are the truth. When a doc disagrees, fix the doc or log it in [STATUS.md](STATUS.md) "Known drift".

### D-12 · Entitlements flag
- **Decision:** `PLAN_ENTITLEMENTS_ENABLED` defaults to `false`. With it off, `PlanAccessGuard` is a no-op.
- **How to apply:** don't rely on plan gating in dev/test unless the flag is set; enabling it in an environment is a behavior change — ask first.

### D-13 · Utility metering is built in stages
- **Decision (2026-12-16):** U1 and U2 of `utility-allocation-spec.md` are approved and built: submeters, readings, fixed-rate accounts, allocation runs, flat add-ons. Provider bills, main-meter residuals, estimates, cash custody and caretaker (U3+) are not.
- **Rounding:** largest remainder, so shares add up to the run total exactly.
- **Differs from the spec:** meter rollover is not supported (it conflicts with `CHECK current >= previous`; replace the meter instead). The uniqueness rule is one DRAFT run per account, not one run per period.

### D-14 · Private files use signed links
- **Decision:** new uploads go through `StorageService`, never `uploads/`. Property images still use local disk and have not been moved.

