# Project state (backend)

> **Verified against the code on 2026-12-10.** This is a snapshot, not a tracker — live ownership and acceptance are in Asana. Update it whenever you build, descope, or correct something here.

## Built (routes + services + tests)

| Area | Notes |
|---|---|
| Auth | register, login, refresh rotation, logout, email verify, forgot/reset/change password, lockout, throttling |
| Users (platform) | list/get/update-role/deactivate/activate/soft-delete/restore, `/users/me` |
| Property groups | create/list, members + invites, org settings, subscription read, stats overview |
| Properties / units / slots | CRUD, image upload (local disk), unit status, slot management, plan limits |
| Tenants | CRUD, per-org email/phone uniqueness |
| Leases | full 7-state machine, rent schedule, renew, deposit gate on close |
| Billing | invoice draft/lines/issue/void/credit, `BillingRunService` (activate/expire/issue/overdue/late fees) |
| Payments | record, confirm/reject, allocate, refund |
| Deposits | append-only ledger, move-out inspection, pending list |
| Add-on catalog | org + platform catalogs (`UnitAddonCatalog`) |
| Tenant portal API | `/me`, `/me/invoices`, `/me/payments` |
| Platform admin | users, orgs, subscriptions, plans, access catalogs, audit |
| Settings → Roles/Menus | **config only** — D-04 |
| Plan entitlements | `PlanAccessGuard` works but is **flagged off** by default — D-12 |
| Org isolation | middleware + guard + Prisma extension; route-coverage e2e |

## Partial

| Area | What exists | What's missing |
|---|---|---|
| Invoice assembly | line-contributor interface + **rent contributor only** | add-on / utility contributors → invoices never include electricity/water/add-on lines yet |
| Add-ons | catalog CRUD; `UnitAddon` is only *read* (an `include` in `properties.service`) | no API to **link** an add-on to a unit, none to **record meter readings** |
| Notifications | rows written on billing/payment/deposit events | no delivery worker (channels EMAIL/SMS/PUSH are modelled, not sent) |
| Mail | Nodemailer SMTP, direct send | spec says queued; not queued |
| Uploads | Multer to local `uploads/` | object storage — dev-only, must not reach production |
| Audit | `createAuditTrail()` used by several services | not universal; check the service you touch |

## Schema exists, **no API or service** yet

`Inquiry` (public listing → tenant conversion), `UtilityReading` (+ `UtilityReadingView`), `PaymentTransaction` (gateway attempts), `LeaseDocument` (upload API), `UserAddress`, `UnitAddon` (write path), `SubscriptionInvoice` (dunning), `SubscriptionEvent` (nothing writes it, including admin plan changes). Verify with grep before assuming.

## Planned / unapproved (do not treat as present)

| Item | Where described | Blocker |
|---|---|---|
| Caretaker role (`CaretakerAssignment`, `CaretakerScopeGuard`) | legacy `../../docs/caretaker-module-spec.md`, `ARCHITECTURE.md`, `DATABASE-DESIGN.md` | spec approval; D-10 |
| Auto bill reminders (`BillingReminderSetting`, `UPCOMING_BILL_REMINDER`) | same | needs worker (D-06) + spec |
| Utility allocation | legacy `../../docs/utility-allocation-spec.md` | spec approval; needs meter-reading API + contributors |
| Roles/Menus enforcement + permission matrix | D-04 | separate spec |
| Worker process (BullMQ/Redis) | legacy SPEC §2, §6 | Redis is provisioned in compose but unused |
| Payment gateway (PayMongo) + webhooks | legacy SPEC §7 Phase 3 | not started |
| Public site API (`/public/*`) | legacy SPEC §7 Phase 4 | not started |
| Postgres RLS (4th isolation layer) | legacy SPEC §4 | not started |
| Mobile app | legacy `old-docs/mobile-renthub-gameplan.md` | on hold |

## Known drift (docs vs. code)

| Doc says | Code says | Action |
|---|---|---|
| `SPEC.md` §2: `admin-settings` "deliberately not imported", 14 modules | `AppModule` imports it; **15** modules | trust code (D-09 explains why it was withheld) |
| `SPEC.md` §9: API on `:4001`, "11 migrations", "87 unit / 216 e2e tests" | `PORT` from `.env`; **12** migrations; counts change | don't quote counts |
| `schema.prisma` header: "34 tables · 31 enums" | **37** models · **32** enums · 2 views | header is stale; trust ERD.md §1 |
| `backend/README.md`: `npm run setup`, `setup:db`, `dev:full`, `db:clean` | none exist | use [DEVELOPMENT.md](DEVELOPMENT.md) |
| `package.json` `db:dev` → `cli/db-dev-migrate.ts` | no `backend/cli/` | broken script; remove or restore |
| `THROTTLE_TTL`/`THROTTLE_LIMIT` in env | `AppModule` hard-codes `60000` / `10` | env vars ignored |
| `main.ts` Swagger title "NestJS Auth API" | project is RentHub / BHouse | cosmetic |
| `AUTH_CONSTANTS` has fallback JWT secrets | — | production must set real secrets |
| Old root `CLAUDE.md`: referenced `AGENTS.md`, `docs/README.md`, `docs/INDEX.md` | `AGENTS.md` was empty; `INDEX.md` never existed | fixed by this docs pass; the catalog is now [README.md](README.md) |
| `package.json` name `nestjs-auth-api` | — | cosmetic |

## Quality gates

`npm run check:ci` = `check:types → check:relations → check:db → test → test:e2e`. Run it; don't quote old results.
