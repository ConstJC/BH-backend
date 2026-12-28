# Migrations — working with the hand-written constraints

`20260902231500_v4_mandatory_constraints` creates database objects that Prisma
cannot express in `schema.prisma`:

- 14 **partial unique indexes** (`WHERE ... deletedAt IS NULL`) — Prisma has no
  syntax for a filtered index
- 3 **generated columns** (`invoices.balance`,
  `utility_readings.unitsConsumed`, `utility_readings.amountComputed`)
- 2 **trigger functions** and their triggers (plus 2 more functions and triggers for refund records, added later)
- 2 **check constraints**
- 2 **views** (`v_invoice_balances`, `v_utility_readings`)

These are mandatory. v4 §Database Design: *"v2.1 carried three of these as 'Raw
SQL Migration Notes.' None of the three were ever applied."*

## The drift trap

Because Prisma does not know about them, `prisma migrate dev` and
`prisma migrate diff` see them as drift and **propose dropping every one of
them** in the next migration they generate. Applying such a migration silently
removes the constraint that stops two concurrent requests putting an active
lease on the same unit.

## The workflow

1. Generate a candidate migration:

   ```bash
   npm run db:create -- --name my_change      # or: prisma migrate diff ...
   ```

2. **Read the generated SQL before applying it.** Delete any statement that
   drops a protected object — `DROP INDEX "uq_*"`, `DROP COLUMN "balance"`,
   `DROP COLUMN "unitsConsumed"`, `DROP COLUMN "amountComputed"`,
   `DROP TRIGGER "trg_*"`, `DROP FUNCTION assert_*`,
   `DROP CONSTRAINT "ck_*"`, `DROP VIEW "v_*"`.

   If a change genuinely needs to replace one of these objects, recreate it in
   the same migration.

3. Apply and verify:

   ```bash
   npm run db:deploy
   npm run check:db
   ```

## What enforces this

- `npm run check:db` (`scripts/check-db-constraints.ts`) asserts every
  protected object exists, and that the generated columns really are
  `GENERATED ALWAYS` rather than ordinary writable columns.
- The same script lints every file in `prisma/migrations/**` for statements
  that drop a protected object, so a bad migration fails CI before anyone
  applies it.

Run both in CI on every pull request.
