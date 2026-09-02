-- v4 §Database Design — "Mandatory Raw SQL — 9 constraints Prisma cannot express"
--
-- v2.1 carried three of these as "Raw SQL Migration Notes" and applied none of
-- them, leaving a live race in which two concurrent requests could both put an
-- active lease on the same unit. These are not optional and not advisory:
-- scripts/check-db-constraints.ts asserts every named object below exists, and
-- CI fails if one is missing.
--
-- Requires PostgreSQL 15+ (NULLS NOT DISTINCT) and 12+ (GENERATED ... STORED).
--
-- Identifier note: the spec writes these in snake_case. This codebase keeps
-- Prisma's camelCase column names (consistent with the eight pre-existing
-- migrations and the generated client), so column identifiers below are quoted
-- camelCase. Index, constraint, function and trigger NAMES are verbatim from
-- the spec, because the CI check asserts them by name.

-- Fail loudly rather than silently skipping a constraint on an old server.
DO $$
BEGIN
  IF current_setting('server_version_num')::int < 150000 THEN
    RAISE EXCEPTION 'RentHub requires PostgreSQL 15+ (NULLS NOT DISTINCT); found %',
      current_setting('server_version');
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 1. One live lease per WHOLE unit
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX "uq_lease_unit_live" ON "leases" ("unitId")
WHERE "unitSlotId" IS NULL
  AND "status" IN ('PENDING_MOVE_IN', 'ACTIVE')
  AND "deletedAt" IS NULL;

-- ---------------------------------------------------------------------------
-- 2. One live lease per SLOT
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX "uq_lease_slot_live" ON "leases" ("unitSlotId")
WHERE "unitSlotId" IS NOT NULL
  AND "status" IN ('PENDING_MOVE_IN', 'ACTIVE')
  AND "deletedAt" IS NULL;

-- ---------------------------------------------------------------------------
-- 3. A lease must carry a slot iff its unit is SLOTTED
--
-- Extends the spec's trigger with a same-unit check on the slot. Without it a
-- lease could reference another unit's slot, which would satisfy constraint 2
-- while still double-booking the bed it actually occupies.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION assert_lease_slot_matches_unit() RETURNS trigger AS $$
DECLARE
  v_mode text;
  v_slot_unit text;
BEGIN
  SELECT "occupancyMode"::text INTO v_mode FROM "units" WHERE "id" = NEW."unitId";

  IF v_mode IS NULL THEN
    RAISE EXCEPTION 'lease references unknown unit %', NEW."unitId";
  END IF;

  IF v_mode = 'SLOTTED' AND NEW."unitSlotId" IS NULL THEN
    RAISE EXCEPTION 'lease on slotted unit % requires unitSlotId', NEW."unitId";
  ELSIF v_mode = 'WHOLE' AND NEW."unitSlotId" IS NOT NULL THEN
    RAISE EXCEPTION 'lease on whole unit % must not set unitSlotId', NEW."unitId";
  END IF;

  IF NEW."unitSlotId" IS NOT NULL THEN
    SELECT "unitId" INTO v_slot_unit FROM "unit_slots" WHERE "id" = NEW."unitSlotId";
    IF v_slot_unit IS DISTINCT FROM NEW."unitId" THEN
      RAISE EXCEPTION 'slot % does not belong to unit %', NEW."unitSlotId", NEW."unitId";
    END IF;
  END IF;

  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_lease_slot_matches_unit"
BEFORE INSERT OR UPDATE OF "unitId", "unitSlotId" ON "leases"
FOR EACH ROW EXECUTE FUNCTION assert_lease_slot_matches_unit();

-- ---------------------------------------------------------------------------
-- 4. One invoice per lease per billing period — the idempotency guard that
--    makes a worker retry safe
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX "uq_invoice_lease_period" ON "invoices" ("leaseId", "periodStart")
WHERE "deletedAt" IS NULL;

-- ---------------------------------------------------------------------------
-- 5. Invoice numbers unique per org, only once issued
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX "uq_invoice_number_org" ON "invoices" ("propertyGroupId", "invoiceNumber")
WHERE "invoiceNumber" IS NOT NULL AND "deletedAt" IS NULL;

-- ---------------------------------------------------------------------------
-- 6. No duplicate live add-on per unit/slot
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX "uq_unit_addon_live"
ON "unit_addons" ("unitId", "unitSlotId", "addonCatalogId", "effectiveUntil")
NULLS NOT DISTINCT
WHERE "deletedAt" IS NULL;

-- ---------------------------------------------------------------------------
-- 7. One meter reading per add-on per date — blocks the duplicate-entry
--    mistake at the database, not in application code
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX "uq_reading_addon_date" ON "utility_readings" ("unitAddonId", "readingDate")
WHERE "deletedAt" IS NULL;

-- ---------------------------------------------------------------------------
-- 8. Computed columns
--
-- These stay the source of truth on the table. Prisma cannot select GENERATED
-- columns, so they are absent from schema.prisma and read through the two
-- views created at the bottom of this migration — rather than paying a
-- permanent $queryRaw tax that bypasses the ORM and its scoping extension.
-- ---------------------------------------------------------------------------
ALTER TABLE "utility_readings"
  ADD COLUMN "unitsConsumed" DECIMAL(12,4)
    GENERATED ALWAYS AS ("currentReading" - "previousReading") STORED,
  ADD COLUMN "amountComputed" DECIMAL(12,2)
    GENERATED ALWAYS AS (("currentReading" - "previousReading") * "ratePerUnit") STORED,
  ADD CONSTRAINT "ck_reading_not_negative" CHECK ("currentReading" >= "previousReading");

ALTER TABLE "invoices"
  ADD COLUMN "balance" DECIMAL(12,2)
    GENERATED ALWAYS AS ("total" - "amountPaid") STORED;

-- ---------------------------------------------------------------------------
-- 9. A payment may never be over-allocated
-- ---------------------------------------------------------------------------
ALTER TABLE "payment_allocations"
  ADD CONSTRAINT "ck_allocation_amount_positive" CHECK ("amount" > 0);

CREATE OR REPLACE FUNCTION assert_allocation_within_payment() RETURNS trigger AS $$
DECLARE
  allocated numeric;
  paid numeric;
BEGIN
  SELECT COALESCE(SUM("amount"), 0) INTO allocated
  FROM "payment_allocations"
  WHERE "paymentId" = NEW."paymentId" AND "deletedAt" IS NULL;

  SELECT "amount" INTO paid FROM "payments" WHERE "id" = NEW."paymentId";

  IF allocated > paid THEN
    RAISE EXCEPTION 'allocations (%) exceed payment amount (%)', allocated, paid;
  END IF;

  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_allocation_within_payment"
AFTER INSERT OR UPDATE ON "payment_allocations"
FOR EACH ROW EXECUTE FUNCTION assert_allocation_within_payment();

-- ---------------------------------------------------------------------------
-- Additional partial uniques the spec specifies in its table definitions
-- ---------------------------------------------------------------------------

-- One default address per user
CREATE UNIQUE INDEX "uq_user_default_address" ON "user_addresses" ("userId")
WHERE "isDefault" = true AND "deletedAt" IS NULL;

-- One non-terminal subscription per org
CREATE UNIQUE INDEX "uq_subscription_org_live" ON "subscriptions" ("propertyGroupId")
WHERE "status" NOT IN ('CANCELED', 'EXPIRED') AND "deletedAt" IS NULL;

-- Scoped tenant identity. Replaces the global uniqueness that leaked across
-- orgs and let one landlord's tenant block another's. Indexed rather than
-- scanned in memory.
CREATE UNIQUE INDEX "uq_tenant_email_org" ON "tenants" ("propertyGroupId", lower("email"))
WHERE "email" IS NOT NULL AND "deletedAt" IS NULL;

CREATE UNIQUE INDEX "uq_tenant_phone_org" ON "tenants" ("propertyGroupId", "phone")
WHERE "phone" IS NOT NULL AND "deletedAt" IS NULL;

-- One live membership per (user, org)
CREATE UNIQUE INDEX "uq_member_user_org" ON "property_group_members" ("propertyGroupId", "userId")
WHERE "deletedAt" IS NULL;

-- Unit identity within a property
CREATE UNIQUE INDEX "uq_unit_number_property" ON "units" ("propertyId", "unitName")
WHERE "deletedAt" IS NULL;

-- Slot label within a unit
CREATE UNIQUE INDEX "uq_slot_label_unit" ON "unit_slots" ("unitId", "slotLabel")
WHERE "deletedAt" IS NULL;

-- Human lease reference, unique per org
CREATE UNIQUE INDEX "uq_lease_number_org" ON "leases" ("propertyGroupId", "leaseNumber")
WHERE "deletedAt" IS NULL;

-- ---------------------------------------------------------------------------
-- Read-only views over the generated columns
--
-- Prisma Migrate does not manage views; they are created here and mapped as
-- read-only Prisma models (InvoiceBalanceView, UtilityReadingView) so the
-- generated columns become ordinary, scopable reads.
-- ---------------------------------------------------------------------------
CREATE VIEW "v_invoice_balances" AS
SELECT
  i."id",
  i."propertyGroupId",
  i."leaseId",
  i."invoiceNumber",
  i."status",
  i."currencyCode",
  i."periodStart",
  i."periodEnd",
  i."dueDate",
  i."issuedAt",
  i."subtotal",
  i."total",
  i."amountPaid",
  i."balance"
FROM "invoices" i
WHERE i."deletedAt" IS NULL;

CREATE VIEW "v_utility_readings" AS
SELECT
  r."id",
  r."propertyGroupId",
  r."unitAddonId",
  r."readingDate",
  r."previousReading",
  r."currentReading",
  r."ratePerUnit",
  r."unitsConsumed",
  r."amountComputed",
  r."invoiceLineId",
  r."photoUrl",
  r."readBy",
  r."createdAt"
FROM "utility_readings" r
WHERE r."deletedAt" IS NULL;
