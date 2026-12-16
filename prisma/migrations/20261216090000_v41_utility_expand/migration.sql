-- v4.1 U1/U2 expand + backfill. See docs/utility-allocation-spec.md (legacy docs).

ALTER TYPE "notification_type_enum" ADD VALUE 'UTILITY_RUN_REVIEW';

CREATE TYPE "meter_kind_enum" AS ENUM ('MAIN', 'SUBMETER', 'COMMON_AREA');
CREATE TYPE "reading_kind_enum" AS ENUM ('INITIAL', 'REGULAR', 'FINAL', 'ESTIMATE');
CREATE TYPE "reading_status_enum" AS ENUM ('RECORDED', 'DISPUTED', 'VOIDED');
CREATE TYPE "reading_source_enum" AS ENUM ('CARETAKER', 'STAFF', 'OWNER', 'TENANT', 'SYSTEM_ESTIMATE', 'IMPORT');
CREATE TYPE "utility_pricing_mode_enum" AS ENUM ('TARIFF', 'PROVIDER_BILL');
CREATE TYPE "account_member_role_enum" AS ENUM ('METERED', 'RESIDUAL', 'INCLUDED', 'EXCLUDED');
CREATE TYPE "allocation_run_status_enum" AS ENUM ('DRAFT', 'FINALIZED', 'VOID');
CREATE TYPE "allocation_component_enum" AS ENUM ('METERED', 'COMMON_AREA', 'RESIDUAL', 'LOSS', 'TRUE_UP');
CREATE TYPE "share_disposition_enum" AS ENUM ('BILL_TENANT', 'DEPOSIT_DEDUCTION', 'OWNER_ABSORBS');
CREATE TYPE "addon_charge_basis_enum" AS ENUM ('PER_UNIT', 'PER_OCCUPANT');

CREATE TABLE "meters" (
  "id" TEXT NOT NULL,
  "propertyGroupId" TEXT NOT NULL,
  "propertyId" TEXT NOT NULL,
  "unitId" TEXT,
  "addonCatalogId" TEXT NOT NULL,
  "kind" "meter_kind_enum" NOT NULL,
  "serialNumber" TEXT,
  "label" TEXT NOT NULL,
  "multiplier" DECIMAL(12,4) NOT NULL DEFAULT 1,
  "installedAt" DATE NOT NULL,
  "removedAt" DATE,
  "replacedByMeterId" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "deletedAt" TIMESTAMP(3),
  CONSTRAINT "meters_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "meters_replacedByMeterId_key" ON "meters" ("replacedByMeterId");
CREATE INDEX "meters_propertyGroupId_propertyId_idx" ON "meters" ("propertyGroupId", "propertyId");
CREATE INDEX "meters_unitId_idx" ON "meters" ("unitId");

CREATE TABLE "utility_accounts" (
  "id" TEXT NOT NULL,
  "propertyGroupId" TEXT NOT NULL,
  "propertyId" TEXT NOT NULL,
  "addonCatalogId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "pricingMode" "utility_pricing_mode_enum" NOT NULL DEFAULT 'TARIFF',
  "tariffRate" DECIMAL(12,4),
  "departedSharePolicy" "share_disposition_enum" NOT NULL DEFAULT 'DEPOSIT_DEDUCTION',
  "departedAbsorbBelow" DECIMAL(12,2) NOT NULL DEFAULT 50,
  "autoFinalize" BOOLEAN NOT NULL DEFAULT true,
  "readingDayOfMonth" INTEGER,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "deletedAt" TIMESTAMP(3),
  CONSTRAINT "utility_accounts_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "utility_accounts_propertyGroupId_propertyId_idx" ON "utility_accounts" ("propertyGroupId", "propertyId");

CREATE TABLE "utility_account_members" (
  "id" TEXT NOT NULL,
  "propertyGroupId" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "unitId" TEXT NOT NULL,
  "role" "account_member_role_enum" NOT NULL DEFAULT 'METERED',
  "costSplitMode" "cost_split_mode_enum" NOT NULL DEFAULT 'PER_OCCUPIED_SLOT',
  "effectiveFrom" DATE NOT NULL,
  "effectiveUntil" DATE,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "deletedAt" TIMESTAMP(3),
  CONSTRAINT "utility_account_members_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "utility_account_members_accountId_effectiveFrom_idx" ON "utility_account_members" ("accountId", "effectiveFrom");
CREATE INDEX "utility_account_members_unitId_idx" ON "utility_account_members" ("unitId");

CREATE TABLE "allocation_runs" (
  "id" TEXT NOT NULL,
  "propertyGroupId" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "periodStart" DATE NOT NULL,
  "periodEnd" DATE NOT NULL,
  "status" "allocation_run_status_enum" NOT NULL DEFAULT 'DRAFT',
  "effectiveRate" DECIMAL(12,4) NOT NULL,
  "tenantBilledAmount" DECIMAL(12,2) NOT NULL,
  "ownerAbsorbedAmount" DECIMAL(12,2) NOT NULL,
  "alerts" JSONB NOT NULL,
  "policySnapshot" JSONB NOT NULL,
  "inputHash" CHAR(64) NOT NULL,
  "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finalizedAt" TIMESTAMP(3),
  "finalizedBy" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "deletedAt" TIMESTAMP(3),
  CONSTRAINT "allocation_runs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "allocation_runs_accountId_periodStart_idx" ON "allocation_runs" ("accountId", "periodStart");
CREATE INDEX "allocation_runs_propertyGroupId_status_idx" ON "allocation_runs" ("propertyGroupId", "status");

CREATE TABLE "allocation_shares" (
  "id" TEXT NOT NULL,
  "propertyGroupId" TEXT NOT NULL,
  "runId" TEXT NOT NULL,
  "unitId" TEXT NOT NULL,
  "leaseId" TEXT,
  "unitSlotId" TEXT,
  "meterId" TEXT NOT NULL,
  "component" "allocation_component_enum" NOT NULL,
  "segmentStart" DATE NOT NULL,
  "segmentEnd" DATE NOT NULL,
  "quantity" DECIMAL(12,4) NOT NULL,
  "unitRate" DECIMAL(12,4) NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "disposition" "share_disposition_enum" NOT NULL,
  "computation" JSONB NOT NULL,
  "invoiceLineId" TEXT,
  "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "allocation_shares_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "allocation_shares_leaseId_disposition_idx" ON "allocation_shares" ("leaseId", "disposition");
CREATE INDEX "allocation_shares_runId_idx" ON "allocation_shares" ("runId");
CREATE INDEX "allocation_shares_invoiceLineId_idx" ON "allocation_shares" ("invoiceLineId");

CREATE TABLE "lease_occupant_counts" (
  "id" TEXT NOT NULL,
  "propertyGroupId" TEXT NOT NULL,
  "leaseId" TEXT NOT NULL,
  "occupantCount" INTEGER NOT NULL,
  "effectiveFrom" DATE NOT NULL,
  "effectiveUntil" DATE,
  "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "lease_occupant_counts_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "lease_occupant_counts_leaseId_effectiveFrom_idx" ON "lease_occupant_counts" ("leaseId", "effectiveFrom");

ALTER TABLE "meters" ADD CONSTRAINT "meters_propertyGroupId_fkey" FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "utility_accounts" ADD CONSTRAINT "utility_accounts_propertyGroupId_fkey" FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "utility_account_members" ADD CONSTRAINT "utility_account_members_propertyGroupId_fkey" FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "allocation_runs" ADD CONSTRAINT "allocation_runs_propertyGroupId_fkey" FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "allocation_shares" ADD CONSTRAINT "allocation_shares_propertyGroupId_fkey" FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "lease_occupant_counts" ADD CONSTRAINT "lease_occupant_counts_propertyGroupId_fkey" FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "meters" ADD CONSTRAINT "meters_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "meters" ADD CONSTRAINT "meters_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "units"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "meters" ADD CONSTRAINT "meters_addonCatalogId_fkey" FOREIGN KEY ("addonCatalogId") REFERENCES "unit_addon_catalog"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "meters" ADD CONSTRAINT "meters_replacedByMeterId_fkey" FOREIGN KEY ("replacedByMeterId") REFERENCES "meters"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "utility_accounts" ADD CONSTRAINT "utility_accounts_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "utility_accounts" ADD CONSTRAINT "utility_accounts_addonCatalogId_fkey" FOREIGN KEY ("addonCatalogId") REFERENCES "unit_addon_catalog"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "utility_account_members" ADD CONSTRAINT "utility_account_members_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "utility_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "utility_account_members" ADD CONSTRAINT "utility_account_members_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "units"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "allocation_runs" ADD CONSTRAINT "allocation_runs_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "utility_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "allocation_shares" ADD CONSTRAINT "allocation_shares_runId_fkey" FOREIGN KEY ("runId") REFERENCES "allocation_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "allocation_shares" ADD CONSTRAINT "allocation_shares_leaseId_fkey" FOREIGN KEY ("leaseId") REFERENCES "leases"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "allocation_shares" ADD CONSTRAINT "allocation_shares_unitSlotId_fkey" FOREIGN KEY ("unitSlotId") REFERENCES "unit_slots"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "allocation_shares" ADD CONSTRAINT "allocation_shares_invoiceLineId_fkey" FOREIGN KEY ("invoiceLineId") REFERENCES "invoice_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "lease_occupant_counts" ADD CONSTRAINT "lease_occupant_counts_leaseId_fkey" FOREIGN KEY ("leaseId") REFERENCES "leases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "unit_addons" ADD COLUMN "chargeBasis" "addon_charge_basis_enum" NOT NULL DEFAULT 'PER_UNIT';

-- Readings become measurements: a quantity, priced later by a run. The
-- generated amountComputed column is deliberately left alone (NULL rate =>
-- NULL amount), so no protected object is dropped.
ALTER TABLE "utility_readings"
  ADD COLUMN "meterId" TEXT,
  ADD COLUMN "kind" "reading_kind_enum" NOT NULL DEFAULT 'REGULAR',
  ADD COLUMN "status" "reading_status_enum" NOT NULL DEFAULT 'RECORDED',
  ADD COLUMN "source" "reading_source_enum" NOT NULL DEFAULT 'STAFF',
  ADD COLUMN "allocationRunId" TEXT,
  ALTER COLUMN "unitAddonId" DROP NOT NULL,
  ALTER COLUMN "ratePerUnit" DROP NOT NULL;
ALTER TABLE "utility_readings" DROP CONSTRAINT "utility_readings_unitAddonId_fkey";
ALTER TABLE "utility_readings" ADD CONSTRAINT "utility_readings_unitAddonId_fkey" FOREIGN KEY ("unitAddonId") REFERENCES "unit_addons"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "utility_readings" ADD CONSTRAINT "utility_readings_meterId_fkey" FOREIGN KEY ("meterId") REFERENCES "meters"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "utility_readings" ADD CONSTRAINT "utility_readings_allocationRunId_fkey" FOREIGN KEY ("allocationRunId") REFERENCES "allocation_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "utility_readings_meterId_readingDate_idx" ON "utility_readings" ("meterId", "readingDate");

CREATE UNIQUE INDEX "uq_meter_unit_live" ON "meters" ("unitId", "addonCatalogId")
  WHERE "kind" = 'SUBMETER' AND "removedAt" IS NULL AND "deletedAt" IS NULL;
ALTER TABLE "meters" ADD CONSTRAINT "chk_meter_kind_unit"
  CHECK (("kind" = 'SUBMETER') = ("unitId" IS NOT NULL));
CREATE UNIQUE INDEX "uq_account_member_live" ON "utility_account_members" ("accountId", "unitId")
  WHERE "effectiveUntil" IS NULL AND "deletedAt" IS NULL;
CREATE UNIQUE INDEX "uq_occupant_count_live" ON "lease_occupant_counts" ("leaseId")
  WHERE "effectiveUntil" IS NULL;
ALTER TABLE "lease_occupant_counts" ADD CONSTRAINT "chk_occupant_count_positive" CHECK ("occupantCount" >= 1);
-- Double billing is prevented per reading (allocationRunId); this keeps a
-- single open draft per account so two computes cannot both claim them.
CREATE UNIQUE INDEX "uq_allocation_draft_account" ON "allocation_runs" ("accountId")
  WHERE "status" = 'DRAFT' AND "deletedAt" IS NULL;

CREATE FUNCTION "fn_meter_unit_in_property"() RETURNS trigger AS $$
BEGIN
  IF NEW."unitId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "units" u WHERE u."id" = NEW."unitId" AND u."propertyId" = NEW."propertyId"
  ) THEN
    RAISE EXCEPTION 'meter unit % is not in property %', NEW."unitId", NEW."propertyId";
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "trg_meter_unit_in_property" BEFORE INSERT OR UPDATE ON "meters"
  FOR EACH ROW EXECUTE FUNCTION "fn_meter_unit_in_property"();

-- The member's room must be in the account's property, and a room may be a
-- live member of only one account per utility (or it would be billed twice).
CREATE FUNCTION "fn_utility_member_rules"() RETURNS trigger AS $$
DECLARE acct RECORD;
BEGIN
  SELECT "propertyId", "addonCatalogId" INTO acct FROM "utility_accounts" WHERE "id" = NEW."accountId";
  IF NOT EXISTS (SELECT 1 FROM "units" u WHERE u."id" = NEW."unitId" AND u."propertyId" = acct."propertyId") THEN
    RAISE EXCEPTION 'member unit % is not in the account property', NEW."unitId";
  END IF;
  IF NEW."effectiveUntil" IS NULL AND NEW."deletedAt" IS NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext(NEW."unitId" || acct."addonCatalogId"));
    IF EXISTS (
      SELECT 1 FROM "utility_account_members" m
      JOIN "utility_accounts" a ON a."id" = m."accountId"
      WHERE m."unitId" = NEW."unitId" AND m."id" <> NEW."id"
        AND m."effectiveUntil" IS NULL AND m."deletedAt" IS NULL
        AND a."deletedAt" IS NULL AND a."addonCatalogId" = acct."addonCatalogId"
    ) THEN
      RAISE EXCEPTION 'uq_unit_catalog_member_live: unit % already belongs to an account for this utility', NEW."unitId";
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "trg_utility_member_rules" BEFORE INSERT OR UPDATE ON "utility_account_members"
  FOR EACH ROW EXECUTE FUNCTION "fn_utility_member_rules"();

-- ---------------------------------------------------------------------------
-- Backfill. Legacy METERED add-ons (and any add-on that has readings) become a
-- TARIFF account, a submeter and a METERED membership. Ids are derived so the
-- statements stay consistent with one another.
-- ---------------------------------------------------------------------------
CREATE TEMPORARY TABLE "_legacy_meter" AS
SELECT DISTINCT ON (ua."unitId", ua."addonCatalogId")
  ua."unitId", ua."addonCatalogId", ua."propertyGroupId", u."propertyId", u."unitName",
  ua."meterNumber", ua."costSplitMode", ua."effectiveFrom", ua."effectiveUntil",
  COALESCE(ua."rate", c."defaultRate", 0) AS "rate", c."name" AS "catalogName",
  'mtr_' || md5(ua."unitId" || ua."addonCatalogId") AS "meterId",
  'uac_' || md5(u."propertyId" || ua."addonCatalogId") AS "accountId"
FROM "unit_addons" ua
JOIN "units" u ON u."id" = ua."unitId"
JOIN "unit_addon_catalog" c ON c."id" = ua."addonCatalogId"
WHERE (c."billingType" = 'METERED' AND ua."deletedAt" IS NULL)
   OR EXISTS (SELECT 1 FROM "utility_readings" r WHERE r."unitAddonId" = ua."id")
ORDER BY ua."unitId", ua."addonCatalogId", ua."effectiveFrom" DESC;

INSERT INTO "utility_accounts" ("id","propertyGroupId","propertyId","addonCatalogId","name","tariffRate","autoFinalize","updatedAt")
SELECT DISTINCT ON ("accountId") "accountId","propertyGroupId","propertyId","addonCatalogId","catalogName","rate",false,CURRENT_TIMESTAMP
FROM "_legacy_meter" ORDER BY "accountId", "effectiveFrom" DESC;

INSERT INTO "meters" ("id","propertyGroupId","propertyId","unitId","addonCatalogId","kind","serialNumber","label","installedAt","updatedAt")
SELECT "meterId","propertyGroupId","propertyId","unitId","addonCatalogId",'SUBMETER',"meterNumber","unitName","effectiveFrom",CURRENT_TIMESTAMP
FROM "_legacy_meter";

INSERT INTO "utility_account_members" ("id","propertyGroupId","accountId","unitId","role","costSplitMode","effectiveFrom","effectiveUntil","updatedAt")
SELECT 'uam_' || md5("accountId" || "unitId"),"propertyGroupId","accountId","unitId",'METERED',"costSplitMode","effectiveFrom","effectiveUntil",CURRENT_TIMESTAMP
FROM "_legacy_meter";

UPDATE "utility_readings" r SET "meterId" = 'mtr_' || md5(ua."unitId" || ua."addonCatalogId")
FROM "unit_addons" ua WHERE ua."id" = r."unitAddonId";

-- A reading already on a live invoice line is billed. Without this link the
-- first allocation run would charge it a second time.
UPDATE "utility_readings" r SET "invoiceLineId" = l."id"
FROM "invoice_lines" l JOIN "invoices" i ON i."id" = l."invoiceId"
WHERE l."sourceType" = 'utility_reading' AND l."sourceId" = r."id"
  AND l."deletedAt" IS NULL AND i."status" <> 'VOID' AND r."invoiceLineId" IS NULL;

INSERT INTO "lease_occupant_counts" ("id","propertyGroupId","leaseId","occupantCount","effectiveFrom")
SELECT 'loc_' || md5("id"),"propertyGroupId","id",1,"moveInDate" FROM "leases" WHERE "deletedAt" IS NULL;

DROP TABLE "_legacy_meter";
