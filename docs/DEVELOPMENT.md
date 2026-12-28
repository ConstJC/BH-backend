# Development guide

> `backend/README.md` is a generic "NestJS Auth API" README and lists scripts that **do not exist** (`npm run setup`, `setup:db`, `dev:full`, `db:clean`). Use this file instead.

## 1. Prerequisites

Node 20+ (both Dockerfiles use `node:20-alpine`; no `.nvmrc` or `engines` pin exists), npm, Docker (Postgres/Redis/maildev), `psql` optional.

## 2. First-time setup

```bash
cd backend
cp env.example .env          # then edit — never commit .env
npm install
npm run db:start             # Postgres, Redis, maildev, pgAdmin (docker-compose-db.yml)
npm run db:deploy            # apply the 12 migrations
npm run prisma:generate      # Prisma client → src/generated/prisma + relation map
npm run prisma:seed          # deterministic dev data
npm run start:dev            # watch mode
```

Swagger: `http://localhost:<PORT>/docs` · API base: `http://localhost:<PORT>/api`.

### Ports and env — `env.example` is authoritative

The ports quoted in older docs disagree (`SPEC.md` says API `:4001`, `configuration.ts` falls back to `3002`, `main.ts` to `8000`). Read your `.env`. `env.example` currently says:

| Var | Example | Notes |
|---|---|---|
| `DATABASE_URL` | `postgresql://…@localhost:5435/renthub_db?schema=public` | Prisma + e2e |
| `DB_PORT` / `REDIS_PORT` | `5435` / `6666` | compose host ports |
| `PORT` / `APP_URL` | `3001` | API |
| `FRONTEND_URL` | `http://localhost:3000` | CORS allow-list (also hard-allows `http://localhost:3001`) |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` | *(set both)* | code falls back to a **hard-coded default** if unset — never rely on that |
| `JWT_ACCESS_EXPIRES_IN` / `JWT_REFRESH_EXPIRES_IN` | `15m` / `7d` | |
| `SMTP_*` | maildev: `localhost:1025` | UI on the maildev port |
| `THROTTLE_TTL` / `THROTTLE_LIMIT` | `60` / `10` | `AppModule` currently hard-codes `ttl: 60000, limit: 10` and ignores these |
| `PLAN_ENTITLEMENTS_ENABLED` | `true` | `false` turns `PlanAccessGuard` off (paid-feature routes stay enforced) |
| `PLAN_GRACE_DAYS` | `3` | days of reduced access after a paid period lapses unpaid, before Free |

`env.example` also contains a stray ASCII floor-plan sketch at the bottom — harmless, safe to delete.

### Seed accounts (password `password`)

| Email | Type | Notes |
|---|---|---|
| `admin@renthub.com` | SYSTEM_ADMIN | platform admin |
| `landlord1@renthub.com` | LANDLORD | Pro, 2 properties, 1 overdue invoice |
| `landlord2@renthub.com` | LANDLORD | Basic, admin-assigned |
| `landlord3@renthub.com` | LANDLORD | subscription PAST_DUE |
| `staff@renthub.com` | LANDLORD | org ADMIN at one org; pending invite at another |
| `tenant1@renthub.com`, `tenant2@renthub.com` | TENANT | active leases, `/portal` |

Dev only. Never seed a shared/production database.

### File storage
`STORAGE_DRIVER=local` (default) writes meter photos to `storage/`, which is gitignored, and is refused in production. For production set `STORAGE_DRIVER=s3` with `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT` (non-AWS only) and the usual AWS credential variables. `APP_URL` must be the backend's public URL, because signed local links are built from it.

## 3. Commands

| Command | What it does |
|---|---|
| `npm run start:dev` | Nest watch mode |
| `npm run build` / `start:prod` | Compile to `dist/` / run it |
| `npm run lint` | ESLint **with `--fix`** (writes files) |
| `npm run format` | Prettier on `src` + `test` |
| `npm run check:types` | `tsc --noEmit` |
| `npm run check:relations` | Relation map matches the schema |
| `npm run check:db` | Asserts 25 DB objects (indexes, triggers, generated columns) exist |
| `npm run check:spell` | cspell on changed files (needs git) |
| `npm run check:all` | lint + types + relations + spell, in parallel |
| `npm test` | Unit tests (`src/**/*.spec.ts`) |
| `npm run test:e2e` | Cleans fixtures, then e2e against the real DB (`test/*.e2e-spec.ts`) |
| `npm run test:cov` | Unit coverage |
| **`npm run check:ci`** | **The gate:** types → relations → db → unit → e2e |
| `npm run db:start` / `db:stop` | Docker deps up / down |
| `npm run db:deploy` | `prisma migrate deploy` |
| `npm run db:status` | Migration status |
| `npm run db:create` | `prisma migrate dev --create-only` (write SQL, don't apply) |
| `npm run db:dev` | `tsx ./cli/db-dev-migrate.ts` — ⚠ `backend/cli/` does not exist; this script is broken |
| `npm run prisma:migrate:reset` | **Destroys** the dev DB and re-applies |
| `npm run clean:fixtures` | Remove leftover e2e fixture orgs |

Counts of tests change; run them rather than quoting numbers from docs.

## 4. Testing

- **Unit** (`src/**/*.spec.ts`): pure logic — lease state machine, billing math, money.
- **E2E** (`test/*.e2e-spec.ts`): real Postgres, real guards, real Prisma extension. The DB constraints, triggers, generated columns and views have nothing to mock against. Requires `DATABASE_URL`; `setup-env.ts` fails fast without it.
- Fixtures: [`test/fixtures/org-graph.fixture.ts`](../test/fixtures/org-graph.fixture.ts) builds throwaway orgs/users/leases and tears them down.

| Spec | Guards against |
|---|---|
| `scope-coverage` | A route with no resolvable org scope (auto-enumerates all routes) |
| `org-scope` | Cross-org reads/writes leak |
| `authenticated-sweep` | A read endpoint that 500s for a logged-in user |
| `lease-lifecycle` | Illegal transitions, concurrent commit on one bed |
| `invoicing-reads` | Invoice/balance reads, generated columns |
| `unit-status`, `addon-catalog`, `admin-settings`, `change-password`, `app` | Their module |

**Bug fix protocol:** reproduce with a failing test first, fix at the shared function (not per-caller), keep the test.
**Never** delete or skip a failing test to get to green.

## 5. Migrations

1. Edit `prisma/schema.prisma` (ask first — AGENTS.md §4).
2. `npm run db:create -- --name <what_it_does>` → review the SQL.
3. **Check the SQL doesn't drop any `uq_*` / `trg_*` object or the two views.** Prisma proposes this on every diff because it can't see them.
4. Anything Prisma can't express (partial unique indexes, triggers, generated columns, views) goes in raw SQL *in the same migration as its table*, and gets added to `scripts/check-db-constraints.ts`.
5. `npm run db:deploy && npm run prisma:generate` (regenerates the client **and** `relation-map.generated.ts`).
6. New org-owned model? Classify it in `SCOPE_CONFIG` (compile error otherwise).
7. `npm run check:ci`.
8. Update [ERD.md](ERD.md).

Never edit an applied migration. The folder has two migrations both named `*_initial` (`20260223…`, `20260601…`) — history from a baseline reset; don't "clean it up".

## 6. Conventions

- **Money:** `money.util` only. `Decimal` in, `Decimal` out. Never `number` arithmetic on currency.
- **Comments:** explain *why* — name the failure the line prevents.
- **DTOs:** `class-validator` + `@ApiProperty`; the global pipe rejects unknown fields.
- **Soft delete:** set `deletedAt`; never `delete()` on a soft-deletable model (the extension throws).
- **Audit:** call `createAuditTrail()` for state-changing domain actions.
- **Errors:** throw Nest `HttpException`s; add a domain `code` when clients must branch. 409 for rules, never 403.
- **Cross-org code:** `runAsSystem('<reason>', …)`.
- **Formatting:** Prettier + ESLint are authoritative.

## 7. Troubleshooting

| Symptom | Likely cause |
|---|---|
| `MissingOrgScopeError: Lease.findMany() ran with no organization scope` | Route has no `:pgId` and no `@SystemScope`, or `OrgScopeGuard` isn't in its guard stack |
| Every request 500s with "No scope holder is open" | `OrgScopeMiddleware` not applied (`forRoutes('*splat')`, not `'*'`) |
| `HardDeleteError` | Used `delete()` on a soft-deletable model — set `deletedAt` |
| `check:relations` fails | Schema changed; run `npm run gen:relations` |
| `check:db` lists a missing `uq_*` | A migration dropped it — restore it in a new migration |
| Frontend bounced to `/forbidden` | Backend returned 403 for a business rule; should be 409 |
| e2e: "DATABASE_URL is not set" | No `.env`; `npm run db:start && npm run db:deploy` |
| `PLAN_ACCESS_DENIED` | `PLAN_ENTITLEMENTS_ENABLED` is not `false` and the plan lacks the menu/permission |
