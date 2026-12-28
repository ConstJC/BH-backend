/**
 * Asserts that every database object Prisma cannot express actually exists.
 *
 * v4 §Database Design requires this: "Treat every statement below as part of
 * the migration that creates its table, and add a CI check asserting each
 * index exists." v2.1 carried three of these constraints as migration notes
 * and applied none of them — the check is what stops that recurring.
 *
 * Run: npm run check:db
 * Exits 1 and prints every missing object if anything is absent.
 */
import "dotenv/config";
import * as fs from "node:fs";
import * as path from "node:path";
import { Client } from "pg";

type Check = {
  /** The object name asserted in the database. */
  name: string;
  /** Which spec item it implements, for the failure message. */
  spec: string;
};

const INDEXES: Check[] = [
  { name: "uq_lease_unit_live", spec: "1 · one live lease per WHOLE unit" },
  { name: "uq_lease_slot_live", spec: "2 · one live lease per SLOT" },
  { name: "uq_invoice_lease_period", spec: "4 · one invoice per lease per period" },
  { name: "uq_invoice_number_org", spec: "5 · invoice numbers unique per org" },
  { name: "uq_unit_addon_live", spec: "6 · no duplicate live add-on per unit/slot" },
  { name: "uq_reading_meter_date", spec: "v4.1 · one actual reading per meter per date" },
  { name: "uq_meter_unit_live", spec: "v4.1 · one live submeter per room per utility" },
  { name: "uq_account_member_live", spec: "v4.1 · one live membership per account and unit" },
  { name: "uq_occupant_count_live", spec: "v4.1 · one open headcount row per lease" },
  { name: "uq_allocation_draft_account", spec: "v4.1 · one open draft run per account" },
  { name: "uq_user_default_address", spec: "extra · one default address per user" },
  { name: "uq_subscription_org_live", spec: "extra · one non-terminal subscription per org" },
  { name: "uq_tenant_email_org", spec: "extra · scoped tenant email identity" },
  { name: "uq_tenant_phone_org", spec: "extra · scoped tenant phone identity" },
  { name: "uq_member_user_org", spec: "extra · one live membership per (user, org)" },
  { name: "uq_unit_number_property", spec: "extra · unit identity within a property" },
  { name: "uq_slot_label_unit", spec: "extra · slot label within a unit" },
  { name: "uq_lease_number_org", spec: "extra · lease number unique per org" },
];

const FUNCTIONS: Check[] = [
  { name: "assert_lease_slot_matches_unit", spec: "3 · lease carries a slot iff unit is SLOTTED" },
  { name: "assert_allocation_within_payment", spec: "9 · a payment may never be over-allocated" },
  { name: "fn_meter_unit_in_property", spec: "v4.1 · meter unit is in its property" },
  { name: "fn_utility_member_rules", spec: "v4.1 · one account per room per utility" },
  { name: "assert_refund_within_payment", spec: "plans · refunds never exceed the captured amount" },
  { name: "forbid_refund_change", spec: "plans · refund records are append-only" },
];

const TRIGGERS: Check[] = [
  { name: "trg_lease_slot_matches_unit", spec: "3 · lease carries a slot iff unit is SLOTTED" },
  { name: "trg_allocation_within_payment", spec: "9 · a payment may never be over-allocated" },
  { name: "trg_meter_unit_in_property", spec: "v4.1 · meter unit is in its property" },
  { name: "trg_utility_member_rules", spec: "v4.1 · one account per room per utility" },
  { name: "trg_refund_within_payment", spec: "plans · refunds never exceed the captured amount" },
  { name: "trg_refund_append_only", spec: "plans · refund records are append-only" },
];

const CHECK_CONSTRAINTS: Check[] = [
  { name: "ck_reading_not_negative", spec: "8 · current reading >= previous reading" },
  { name: "ck_allocation_amount_positive", spec: "9 · allocation amount > 0" },
  { name: "chk_meter_kind_unit", spec: "v4.1 · only submeters have a unit" },
  { name: "chk_occupant_count_positive", spec: "v4.1 · headcount >= 1" },
  { name: "ck_refund_amount_positive", spec: "plans · refund amount > 0" },
];

/** Generated columns are the source of truth for computed money. */
const GENERATED_COLUMNS: { table: string; column: string; spec: string }[] = [
  { table: "utility_readings", column: "unitsConsumed", spec: "8 · units consumed" },
  { table: "utility_readings", column: "amountComputed", spec: "8 · amount computed" },
  { table: "invoices", column: "balance", spec: "8 · invoice balance" },
];

/** Read-only views that make the generated columns scopable Prisma reads. */
const VIEWS: Check[] = [
  { name: "v_invoice_balances", spec: "views · invoice balance without $queryRaw" },
  { name: "v_utility_readings", spec: "views · reading consumption without $queryRaw" },
];

/**
 * Prisma cannot express any of the objects above, so `migrate dev` and
 * `migrate diff` read them as drift and propose dropping every one of them in
 * the next migration they generate. Applying such a migration silently removes
 * the constraint that stops two concurrent requests putting an active lease on
 * the same unit — so the migration files are linted for those drops before
 * anyone applies them. See prisma/migrations/README.md.
 */
function lintMigrationsForProtectedDrops(): string[] {
  const migrationsDir = path.join(__dirname, "..", "prisma", "migrations");
  if (!fs.existsSync(migrationsDir)) return [];

  const protectedNames = [
    ...INDEXES.map((c) => c.name),
    ...FUNCTIONS.map((c) => c.name),
    ...TRIGGERS.map((c) => c.name),
    ...CHECK_CONSTRAINTS.map((c) => c.name),
    ...VIEWS.map((c) => c.name),
    ...GENERATED_COLUMNS.map((c) => c.column),
  ];

  const problems: string[] = [];

  for (const entry of fs.readdirSync(migrationsDir)) {
    const file = path.join(migrationsDir, entry, "migration.sql");
    if (!fs.existsSync(file)) continue;

    const sql = fs.readFileSync(file, "utf8");
    // Strip comments: the README and the constraints migration name these
    // objects in prose, and a comment cannot drop anything.
    const statements = sql
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");

    for (const name of protectedNames) {
      // Only flag a drop of this exact object, not a mention of it.
      const dropPattern = new RegExp(
        `DROP\\s+(INDEX|COLUMN|TRIGGER|FUNCTION|CONSTRAINT|VIEW)[^;]*?"?\\b${name}\\b"?`,
        "i",
      );
      if (dropPattern.test(statements)) {
        // Recreating it in the same migration is legitimate.
        const recreated = new RegExp(
          `(CREATE|ADD)\\s+[^;]*?"?\\b${name}\\b"?`,
          "i",
        ).test(statements);
        if (!recreated) {
          problems.push(
            `${entry}/migration.sql drops protected object "${name}" without recreating it`,
          );
        }
      }
    }
  }

  return problems;
}

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error("DATABASE_URL is not set.");
    process.exit(1);
  }

  const client = new Client({ connectionString });
  await client.connect();

  const missing: string[] = lintMigrationsForProtectedDrops();

  try {
    const version = await client.query<{ num: string }>(
      "SELECT current_setting('server_version_num') AS num",
    );
    if (Number(version.rows[0].num) < 150000) {
      missing.push(
        `PostgreSQL 15+ required (NULLS NOT DISTINCT); found ${version.rows[0].num}`,
      );
    }

    const indexes = await client.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE schemaname = 'public'",
    );
    const indexNames = new Set(indexes.rows.map((r) => r.indexname));
    for (const check of INDEXES) {
      if (!indexNames.has(check.name)) {
        missing.push(`index ${check.name} — spec ${check.spec}`);
      }
    }

    const functions = await client.query<{ proname: string }>(
      `SELECT p.proname FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'`,
    );
    const functionNames = new Set(functions.rows.map((r) => r.proname));
    for (const check of FUNCTIONS) {
      if (!functionNames.has(check.name)) {
        missing.push(`function ${check.name}() — spec ${check.spec}`);
      }
    }

    const triggers = await client.query<{ tgname: string }>(
      `SELECT t.tgname FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND NOT t.tgisinternal`,
    );
    const triggerNames = new Set(triggers.rows.map((r) => r.tgname));
    for (const check of TRIGGERS) {
      if (!triggerNames.has(check.name)) {
        missing.push(`trigger ${check.name} — spec ${check.spec}`);
      }
    }

    const constraints = await client.query<{ conname: string }>(
      `SELECT c.conname FROM pg_constraint c
       JOIN pg_namespace n ON n.oid = c.connamespace
       WHERE n.nspname = 'public' AND c.contype = 'c'`,
    );
    const constraintNames = new Set(constraints.rows.map((r) => r.conname));
    for (const check of CHECK_CONSTRAINTS) {
      if (!constraintNames.has(check.name)) {
        missing.push(`check constraint ${check.name} — spec ${check.spec}`);
      }
    }

    // A plain column with the right name is not enough: it has to actually be
    // GENERATED, or the value can be written to and drift from its inputs.
    const generated = await client.query<{
      table_name: string;
      column_name: string;
      is_generated: string;
    }>(
      `SELECT table_name, column_name, is_generated
       FROM information_schema.columns
       WHERE table_schema = 'public'`,
    );
    const generatedMap = new Map(
      generated.rows.map((r) => [`${r.table_name}.${r.column_name}`, r.is_generated]),
    );
    for (const col of GENERATED_COLUMNS) {
      const key = `${col.table}.${col.column}`;
      const state = generatedMap.get(key);
      if (state === undefined) {
        missing.push(`column ${key} — spec ${col.spec}`);
      } else if (state !== "ALWAYS") {
        missing.push(
          `column ${key} exists but is not GENERATED ALWAYS (is_generated=${state}) — spec ${col.spec}`,
        );
      }
    }

    const views = await client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.views WHERE table_schema = 'public'`,
    );
    const viewNames = new Set(views.rows.map((r) => r.table_name));
    for (const check of VIEWS) {
      if (!viewNames.has(check.name)) {
        missing.push(`view ${check.name} — spec ${check.spec}`);
      }
    }
  } finally {
    await client.end();
  }

  const total =
    INDEXES.length +
    FUNCTIONS.length +
    TRIGGERS.length +
    CHECK_CONSTRAINTS.length +
    GENERATED_COLUMNS.length +
    VIEWS.length;

  if (missing.length > 0) {
    console.error(
      `\n✗ ${missing.length} of ${total} required database objects are missing or wrong:\n`,
    );
    for (const item of missing) {
      console.error(`  · ${item}`);
    }
    console.error(
      "\nThese are enforced by prisma/migrations/*_v4_mandatory_constraints.\n" +
        "Run `npm run db:deploy` — or if the migration has drifted, fix it there.\n",
    );
    process.exit(1);
  }

  console.log(`✓ all ${total} required database objects present`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
