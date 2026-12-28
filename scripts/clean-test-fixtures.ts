/**
 * Removes org-graph fixture rows left behind by an interrupted test run.
 *
 * The suites tear their own graphs down in afterAll, but a run killed mid-flight
 * (Ctrl-C, a crashed worker) leaves users and property groups whose emails and
 * names are unique — so the next run fails at fixture setup rather than on any
 * real assertion. Safe to run any time: it only matches the fixture naming.
 *
 * Run: npm run clean:fixtures
 */
import 'dotenv/config';
import { Client } from 'pg';

/** Mirrors TEST_ADDON_PREFIX in test/addon-catalog.e2e-spec.ts. */
const TEST_ADDON_PREFIX = '[test] ';

async function main() {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();

  try {
    // Roles/menus created by test/admin-settings.e2e-spec.ts. Runs before the
    // early return below, since these rows belong to no org or fixture user.
    await client.query(`DELETE FROM access_roles WHERE code LIKE 'ZZTEST\\_%'`);
    await client.query(`DELETE FROM access_menus WHERE code LIKE 'ZZTEST\\_%'`);

    // Fixture plans are named "Plan <slug>" with slug "plan-<slug>". They are
    // not tied to an org row, so they outlive a run whose teardown failed, and
    // this must run even when no org or user is left (the early return below).
    const fixturePlans = `SELECT id FROM subscription_plans WHERE slug LIKE 'plan-%' AND "planName" LIKE 'Plan %'`;
    await client.query(
      `DELETE FROM subscription_events WHERE "fromPlanId" IN (${fixturePlans}) OR "toPlanId" IN (${fixturePlans})`,
    );
    await client.query(
      `DELETE FROM subscriptions WHERE "subscriptionPlanId" IN (${fixturePlans})`,
    );
    const removedPlans = await client.query(
      `DELETE FROM subscription_plans WHERE slug LIKE 'plan-%' AND "planName" LIKE 'Plan %'`,
    );
    if (removedPlans.rowCount) {
      console.log(`\u2713 removed ${removedPlans.rowCount} fixture plan(s)`);
    }

    const { rows: orgs } = await client.query<{ id: string }>(
      `SELECT id FROM property_groups WHERE "groupName" LIKE 'Org %'`,
    );
    const { rows: users } = await client.query<{ id: string }>(
      `SELECT id FROM users WHERE email LIKE '%@example.test'`,
    );

    if (orgs.length === 0 && users.length === 0) {
      console.log('\u2713 no leftover fixture rows');
      return;
    }

    for (const org of orgs) {
      // property_groups cascades to every scoped table; audit_trail and
      // notifications null their org out instead, so they go first.
      await client.query(
        `DELETE FROM audit_trail WHERE "propertyGroupId" = $1`,
        [org.id],
      );
      await client.query(
        `DELETE FROM notifications WHERE "propertyGroupId" = $1`,
        [org.id],
      );
      await client.query(`DELETE FROM property_groups WHERE id = $1`, [org.id]);
    }
    await client.query(`DELETE FROM users WHERE email LIKE '%@example.test'`);
    // Platform add-ons carry a NULL propertyGroupId, so the org cascade above
    // never reaches them. The suite prefixes every row it creates, which is
    // what makes deleting them here safe against real catalog entries.
    await client.query(
      `DELETE FROM unit_addon_catalog WHERE name LIKE '${TEST_ADDON_PREFIX}%'`,
    );

    console.log(
      `\u2713 removed ${orgs.length} fixture org(s) and ${users.length} fixture user(s)`,
    );
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
