# Current decisions

Binding until a newer entry replaces them. **Append; never rewrite history** — to change a decision, add a new row that supersedes the old one and mark the old one `Superseded by D-xx`.

Format: **Decision** · **Why** · **How to apply** · **Source** (where the evidence lives).

| ID | Status | One-line |
|---|---|---|
| D-01 | Active | Org isolation is a mechanism (guard + Prisma extension), not per-service discipline |
| D-02 | Active | Non-members get 404, not 403 |
| D-03 | Active | Business-rule rejections are 409, never 403 |
| D-04 | Superseded by D-17 | Settings → Roles/Menus was config-only; it is now enforced |
| D-05 | Active | Two separate access catalogs: plan entitlements vs. access roles |
| D-06 | Active | No `@Cron` in the API process; billing is an explicit, org-scoped run |
| D-07 | Active | Money is `Decimal`, never `number` |
| D-08 | Active | The lease transition table is the only writer of `Lease.status` |
| D-09 | Active | Never register a route that answers 501 |
| D-10 | Active | Caretaker role + auto-reminders are **proposed, not approved/built** |
| D-11 | Active | Code and `schema.prisma` outrank every doc |
| D-12 | Active | Plan entitlements are on by default; `PLAN_ENTITLEMENTS_ENABLED=false` turns them off |
| D-15 | Active | Advance rent is a credit on the first rent invoices |
| D-16 | Active | Three-day (configurable) grace after a lapsed paid period, then Free |
| D-17 | Active | RentHub team roles are enforced: roles carry menus and permissions, people can hold several |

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

### D-04 · Roles/Menus is config-only (superseded by D-17)
> Replaced on 2026-12-28. Kept for history: everything below describes the state before team roles were built.

- **Decision:** Settings → Roles and Menus (`AccessRole`, `AccessMenu`, `AccessRoleMenu`; `/admin/settings/*`) is a configuration UI + API. Nothing assigns an `AccessRole` to a user, and nothing checks one. The permission matrix (`AccessPermission`) and user-role assignment are **deliberately deferred**.
- **Why:** the approved slice (built 2026-12-10) was config only; enforcement is a separate, larger piece with its own spec.
- **How to apply:** never claim a role edit "takes effect". If asked to "make roles work", the follow-up is `UserAccessRole` + assignment on the Users page + sidebar filtering + a guard + the permission matrix — spec it first (AGENTS.md §3).
- **Source:** migration `20261210100000_access_roles_menus`; `src/admin-settings/`; legacy `../../docs/old-docs/admin-settings-roles-menus-*.md`.

### D-05 · Two catalogs, don't merge
- **Decision:** `FeatureMenu`/`FeaturePermission` (+ `SubscriptionPlanMenu`/`Permission`) gate **landlord features by subscription plan** via `PlanAccessGuard`. `AccessRole`/`AccessMenu`/`AccessPermission` are the RentHub team's roles, menus and permissions (D-17).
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

### D-12 · Entitlements flag (on by default)
- **Decision:** `PLAN_ENTITLEMENTS_ENABLED` defaults to **on** (changed 2026-12-22 at the owner's request; any value other than `false` keeps it on). With it off, `PlanAccessGuard` is a no-op **except** for routes marked `@RequirePaidFeature(code)` (2026-12-22): meter and reading routes (`UTILITY_READING_VIEW` / `_RECORD`), member invite (`MEMBER_INVITE`), role change (`MEMBER_ROLE_UPDATE`) and the landlord reports (`REPORT_VIEW`, `REPORT_EXPORT`). Those are checked on every request and answer **402** `PLAN_ACCESS_DENIED` (not 403, which the frontend sends to `/forbidden`). Free has none of them.
- **How to apply:** the e2e fixture plan carries every menu and permission, so tests exercise a route's own rules; turning the flag off in an environment is a behavior change — ask first.

### D-13 · Utility metering is built in stages
- **Decision (2026-12-16):** U1 and U2 of `utility-allocation-spec.md` are approved and built: submeters, readings, fixed-rate accounts, allocation runs, flat add-ons. Provider bills, main-meter residuals, estimates, cash custody and caretaker (U3+) are not.
- **Rounding:** largest remainder, so shares add up to the run total exactly.
- **Differs from the spec:** meter rollover is not supported (it conflicts with `CHECK current >= previous`; replace the meter instead). The uniqueness rule is one DRAFT run per account, not one run per period.

### D-14 · Private files use signed links
- **Decision:** new uploads go through `StorageService`, never `uploads/`. Property images still use local disk and have not been moved.

### D-15 · Advance rent is a credit on the first rent invoices
- **Decision:** advance rent paid at lease commit covers the first N months of rent. Each rent invoice gets one negative `CREDIT` line for the rent it charges, capped by what is left of the advance. The security deposit is separate and is only settled at move-out.
- **Why:** the advance was invoiced and paid but never used, so tenants were billed for those months again.

### D-16 · Grace period after a lapsed paid period
- **Decision:** when a paid period ends unpaid, the organization keeps its plan for `PLAN_GRACE_DAYS` (default 3; a subscription's own `gracePeriodEndsAt` wins) with growth and new paid features blocked, then drops to Free. Trials have no grace.
- **Why:** nothing renews or lapses subscriptions yet, so the resolver reads the dates itself; keeping rental work running while blocking growth is the same rule as the existing GRACE status.

### D-17 · RentHub team roles are enforced
- **Decision:** a `SYSTEM_ADMIN` user holds one or more team roles (`UserAccessRole`). A role carries menus (`AccessRoleMenu`) and permissions (`AccessRolePermission` → `AccessPermission`, 21 `ADMIN_*` codes in `src/admin/access/admin-permission-codes.ts`). What a person may do is the **union** over every active, undeleted role they hold. `SUPER_ADMIN` passes every check by code (never by id), sees every menu and cannot be archived.
- **Enforcement:** every route of `AdminController`, `AdminSettingsController` and `AdminAddonCatalogController` declares `@RequirePermission(code)` (or `@AdminSelfService()` for `GET /admin/me/access`). `AdminPermissionGuard` defaults to deny, and `admin-routes-declared.spec.ts` fails the build for an undeclared route. A team member with no role gets 403 "ask a Super Admin". Suspending or reinstating a business needs both `ADMIN_ORG_EDIT` and `ADMIN_ORG_SUSPEND`.
- **Safety rules:** at least one active Super Admin always exists (409 `LAST_SUPER_ADMIN`, checked inside the same transaction); nobody changes their own team roles; only a Super Admin changes a Super Admin; nobody can grant Super Admin or a role holding a permission they lack; a role people hold cannot be archived (409 `ROLE_IN_USE`); Super Admin's permissions are not editable (409); role changes are audited (`user_access_roles`, `access_role_permissions`). Team roles exist only for `SYSTEM_ADMIN` users: the service refuses them for anyone else, and a team member needs at least one when created.
- **Why:** before this, every RentHub team member had full access and the Roles/Menus screens changed nothing (D-04). Support and Finance staff need narrower access, and the audit trail needs to show who could do what.
- **How to apply:** a new admin route needs a permission code (add it to the constants, `adminPermissionSeed` in `prisma/reference-data.ts`, and a matrix row if a launch role should hold it). The first seeded admin is made Super Admin (`grantSuperAdmin`); migration `20261228100000_team_roles` creates the tables and backfills every existing `SYSTEM_ADMIN` user to `SUPER_ADMIN`. Landlord and tenant access is unchanged: that is plan entitlements (D-05, D-12).
- **Source:** `src/admin/access/`, `src/admin-settings/`, `prisma/reference-data.ts`; spec "RentHub team roles for staff" (approved 2026-12-28).

### D-18 · Utilities run as Read, Check, Bill
- **Decision:** the landlord utilities page is a monthly routine (1 Read, 2 Check, 3 Bill) plus a one-screen setup. Tenants still pay room usage x a rate the landlord sets. Saving readings (`POST .../readings/batch`) recomputes the draft charges at once, and a run that is clean, complete (no `READING_NEEDED`) and whose account has `autoFinalize` on is finalized by the system. `autoFinalize` now defaults to **on** (the database default already was; the old setup form sent off). A utility account may have no rate (`tariffRate` null: the rate is entered from the provider's bill each month); computing it answers 422 `RATE_NEEDED`. Billing stays a button ("Create invoices now" calls the existing billing run, owner only); nothing is scheduled.
- **Why:** setup needed account, rate, per-room meter and per-room membership as separate steps, adding a meter did not bill the room, and charges needed a manual compute and finalize. Most landlords wanted fewer steps, not more options.
- **Unchanged:** allocation maths and rounding, only finalized runs reach invoices, voiding and audit, staff photo and property rules, metering as a paid feature (D-13), meter replacement for rollover. The old Readings, Charges and Setup screens remain under Advanced.
- **Not built:** main meter with a provider-bill residual, estimated readings, a caretaker role, reading reminders (no scheduler, D-06). The "share the provider's bill" helper only divides the bill by the units read and saves the result as the rate.
- **Source:** `src/utilities/setup.service.ts`, `RunsService.settleAfterReadings`, `MetersService.recordBatch`; spec "Simpler water and electricity" (approved 2026-12-28).


### D-19 · A paid security deposit reaches the ledger by itself
- **Decision:** when payment money lands on an invoice that has a `SECURITY_DEPOSIT` line, the deposit ledger gets a `COLLECTED` entry for what has been paid toward it. The deposit counts as paid first, so a part payment of the move-in bill covers the deposit before the advance rent. It runs inside the payment transaction after the invoice is refreshed (record, confirm, re-allocate, refund) and writes only the difference between what the lease's invoices show paid toward the deposit and what is already collected, so it is safe to repeat and safe next to a manual entry.
- **Why:** paying the deposit bill settled the invoice but left the ledger at 0, so deductions, refunds and the close gate could not be used without a manual entry.
- **Limits:** it never reverses. If a deposit payment is refunded or moved to another invoice, the landlord records the matching ledger entry (the ledger is append-only). Renewal carry-forwards are a different origin and are not counted. A deposit received outside an invoice is still recorded by hand with `POST .../deposit/entries` (`COLLECTED`).
- **Source:** `src/deposits/deposit-collection.ts`, `PaymentsService.settleInvoice`.
