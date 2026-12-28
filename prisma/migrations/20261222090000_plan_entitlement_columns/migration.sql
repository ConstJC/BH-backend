-- Subscription plan entitlement columns (slice 2 of the plans rollout).
-- Additive only: one enum, eight nullable/defaulted columns and two foreign
-- keys, plus three data backfills. Hand-written so Prisma's drift diff cannot
-- propose dropping the protected constraints (see prisma/migrations/README.md).

-- CreateEnum
-- Nonpayment is deliberately not a value: it is subscriptions.status = SUSPENDED.
CREATE TYPE "org_suspension_reason_enum" AS ENUM ('SECURITY', 'FRAUD', 'TERMS_VIOLATION', 'ADMINISTRATIVE_REVIEW', 'OTHER');

-- AlterTable: seat cap, total members including the owner. 0 = unlimited,
-- which is what every plan had before this column existed.
ALTER TABLE "subscription_plans" ADD COLUMN "memberLimit" INTEGER NOT NULL DEFAULT 0;

-- AlterTable: the price this organization actually pays. NULL = plan list price.
ALTER TABLE "subscriptions" ADD COLUMN "priceAmount" DECIMAL(12,2);

-- AlterTable: administrative hold detail beside the existing isSuspended
-- kill switch, and the once-per-organization trial marker.
ALTER TABLE "property_groups"
    ADD COLUMN "suspensionReason" "org_suspension_reason_enum",
    ADD COLUMN "suspendedAt" TIMESTAMP(3),
    ADD COLUMN "suspendedBy" TEXT,
    ADD COLUMN "suspensionNote" TEXT,
    ADD COLUMN "reinstatedAt" TIMESTAMP(3),
    ADD COLUMN "reinstatedBy" TEXT,
    ADD COLUMN "trialConsumedAt" TIMESTAMP(3);

-- AddForeignKey
ALTER TABLE "property_groups" ADD CONSTRAINT "property_groups_suspendedBy_fkey" FOREIGN KEY ("suspendedBy") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "property_groups" ADD CONSTRAINT "property_groups_reinstatedBy_fkey" FOREIGN KEY ("reinstatedBy") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill: seat caps for the catalog plans only. A plan this migration does
-- not know keeps 0 (unlimited), so no existing subscriber loses access.
UPDATE "subscription_plans" SET "memberLimit" = 1 WHERE "slug" IN ('free', 'basic', 'basic-annual');
UPDATE "subscription_plans" SET "memberLimit" = 2 WHERE "slug" IN ('pro', 'pro-annual');
UPDATE "subscription_plans" SET "memberLimit" = 6 WHERE "slug" IN ('business', 'business-annual');

-- Backfill: freeze the list price for self-serve subscribers so a later plan
-- price edit cannot change what they owe. ADMIN_ASSIGNED rows stay NULL: their
-- real price is agreed offline and is not knowable from the plan.
UPDATE "subscriptions" AS s
SET "priceAmount" = p."priceAmount"
FROM "subscription_plans" AS p
WHERE s."subscriptionPlanId" = p."id"
  AND s."provisioningMode" = 'SELF_SERVE'
  AND s."priceAmount" IS NULL;

-- Backfill: an organization that already had a trial must not get another.
UPDATE "property_groups" AS g
SET "trialConsumedAt" = t."firstTrialAt"
FROM (
    SELECT "propertyGroupId", MIN("createdAt") AS "firstTrialAt"
    FROM "subscriptions"
    WHERE "trialEndsAt" IS NOT NULL
    GROUP BY "propertyGroupId"
) AS t
WHERE g."id" = t."propertyGroupId"
  AND g."trialConsumedAt" IS NULL;
