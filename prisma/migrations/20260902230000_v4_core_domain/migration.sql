-- CreateEnum
CREATE TYPE "occupancy_mode_enum" AS ENUM ('WHOLE', 'SLOTTED');

-- CreateEnum
CREATE TYPE "slot_status_enum" AS ENUM ('AVAILABLE', 'RESERVED', 'OCCUPIED', 'MAINTENANCE');

-- CreateEnum
CREATE TYPE "document_type_enum" AS ENUM ('LEASE_AGREEMENT', 'ID_PROOF', 'INSPECTION_REPORT', 'RECEIPT', 'OTHER');

-- CreateEnum
CREATE TYPE "inquiry_status_enum" AS ENUM ('NEW', 'CONTACTED', 'VIEWING_SCHEDULED', 'CONVERTED', 'CLOSED');

-- CreateEnum
CREATE TYPE "termination_reason_enum" AS ENUM ('END_OF_TERM', 'TENANT_NOTICE', 'LANDLORD_NOTICE', 'BREACH', 'EVICTION', 'MUTUAL', 'ABANDONMENT');

-- CreateEnum
CREATE TYPE "proration_method_enum" AS ENUM ('DAILY', 'NONE');

-- CreateEnum
CREATE TYPE "deposit_entry_type_enum" AS ENUM ('COLLECTED', 'DEDUCTION', 'REFUND', 'FORFEITURE', 'APPLIED_TO_RENT', 'CARRIED_FORWARD');

-- CreateEnum
CREATE TYPE "late_fee_type_enum" AS ENUM ('FLAT', 'PERCENT');

-- CreateEnum
CREATE TYPE "invoice_status_enum" AS ENUM ('DRAFT', 'ISSUED', 'PARTIAL', 'PAID', 'OVERDUE', 'VOID');

-- CreateEnum
CREATE TYPE "invoice_line_type_enum" AS ENUM ('RENT', 'PRORATED_RENT', 'ADVANCE_RENT', 'SECURITY_DEPOSIT', 'ADDON_FLAT', 'ADDON_METERED', 'ADDON_AMENITY', 'LATE_FEE', 'TERMINATION_FEE', 'ADJUSTMENT', 'CREDIT');

-- CreateEnum
CREATE TYPE "cost_split_mode_enum" AS ENUM ('WHOLE_UNIT', 'PER_OCCUPIED_SLOT', 'PER_CAPACITY');

-- CreateEnum
CREATE TYPE "provisioning_mode_enum" AS ENUM ('SELF_SERVE', 'ADMIN_ASSIGNED', 'COMPLIMENTARY');

-- CreateEnum
CREATE TYPE "billing_interval_enum" AS ENUM ('MONTHLY', 'ANNUAL');

-- CreateEnum
CREATE TYPE "subscription_event_type_enum" AS ENUM ('CREATED', 'PLAN_CHANGED', 'RENEWED', 'PAYMENT_FAILED', 'SUSPENDED', 'RESUMED', 'CANCELED');

-- CreateEnum
CREATE TYPE "notification_channel_enum" AS ENUM ('IN_APP', 'EMAIL', 'SMS', 'PUSH');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "lease_status_enum" ADD VALUE 'DRAFT';
ALTER TYPE "lease_status_enum" ADD VALUE 'PENDING_MOVE_IN';
ALTER TYPE "lease_status_enum" ADD VALUE 'TERMINATED';
ALTER TYPE "lease_status_enum" ADD VALUE 'CANCELLED';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "notification_type_enum" ADD VALUE 'INVOICE_ISSUED';
ALTER TYPE "notification_type_enum" ADD VALUE 'LEASE_EXPIRING';
ALTER TYPE "notification_type_enum" ADD VALUE 'DEPOSIT_SETTLED';
ALTER TYPE "notification_type_enum" ADD VALUE 'INQUIRY_RECEIVED';
ALTER TYPE "notification_type_enum" ADD VALUE 'SUBSCRIPTION_PAST_DUE';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "payment_method_enum" ADD VALUE 'MAYA';
ALTER TYPE "payment_method_enum" ADD VALUE 'INSTAPAY';

-- AlterEnum
BEGIN;
CREATE TYPE "payment_status_enum_new" AS ENUM ('PENDING_REVIEW', 'CONFIRMED', 'REJECTED', 'REFUNDED');
ALTER TABLE "public"."payments" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "payments" ALTER COLUMN "status" TYPE "payment_status_enum_new" USING ("status"::text::"payment_status_enum_new");
ALTER TYPE "payment_status_enum" RENAME TO "payment_status_enum_old";
ALTER TYPE "payment_status_enum_new" RENAME TO "payment_status_enum";
DROP TYPE "public"."payment_status_enum_old";
ALTER TABLE "payments" ALTER COLUMN "status" SET DEFAULT 'CONFIRMED';
COMMIT;

-- AlterEnum
BEGIN;
CREATE TYPE "subscription_status_enum_new" AS ENUM ('TRIALING', 'ACTIVE', 'PAST_DUE', 'GRACE', 'SUSPENDED', 'CANCELED', 'EXPIRED');
ALTER TABLE "public"."subscriptions" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "subscriptions" ALTER COLUMN "status" TYPE "subscription_status_enum_new" USING ("status"::text::"subscription_status_enum_new");
ALTER TYPE "subscription_status_enum" RENAME TO "subscription_status_enum_old";
ALTER TYPE "subscription_status_enum_new" RENAME TO "subscription_status_enum";
DROP TYPE "public"."subscription_status_enum_old";
ALTER TABLE "subscriptions" ALTER COLUMN "status" SET DEFAULT 'TRIALING';
COMMIT;

-- AlterEnum
ALTER TYPE "tenant_status_enum" ADD VALUE 'PROSPECT';

-- AlterEnum
ALTER TYPE "transaction_status_enum" ADD VALUE 'EXPIRED';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "unit_status_enum" ADD VALUE 'RESERVED';
ALTER TYPE "unit_status_enum" ADD VALUE 'PARTIALLY_OCCUPIED';

-- DropForeignKey
ALTER TABLE "lease_addon_bills" DROP CONSTRAINT "lease_addon_bills_leaseId_fkey";

-- DropForeignKey
ALTER TABLE "lease_addon_bills" DROP CONSTRAINT "lease_addon_bills_propertyGroupId_fkey";

-- DropForeignKey
ALTER TABLE "lease_addon_bills" DROP CONSTRAINT "lease_addon_bills_unitAddonId_fkey";

-- DropForeignKey
ALTER TABLE "lease_addon_bills" DROP CONSTRAINT "lease_addon_bills_utilityReadingId_fkey";

-- DropForeignKey
ALTER TABLE "utility_readings" DROP CONSTRAINT "utility_readings_leaseId_fkey";

-- DropIndex
DROP INDEX "payments_leaseId_periodStart_key";

-- DropIndex
DROP INDEX "payments_propertyGroupId_status_dueDate_idx";

-- DropIndex
DROP INDEX "property_group_members_propertyGroupId_userId_key";

-- DropIndex
DROP INDEX "utility_readings_leaseId_idx";

-- AlterTable
ALTER TABLE "audit_trail" DROP COLUMN "updatedAt",
ADD COLUMN     "propertyGroupId" TEXT,
ADD COLUMN     "userAgent" TEXT;

-- AlterTable
ALTER TABLE "leases" ADD COLUMN     "billingCutoffDays" INTEGER NOT NULL DEFAULT 3,
ADD COLUMN     "endDate" DATE,
ADD COLUMN     "lateFeeType" "late_fee_type_enum",
ADD COLUMN     "lateFeeValue" DECIMAL(12,2),
ADD COLUMN     "leaseNumber" TEXT NOT NULL,
ADD COLUMN     "prorationMethod" "proration_method_enum" NOT NULL DEFAULT 'DAILY',
ADD COLUMN     "renewedFromLeaseId" TEXT,
ADD COLUMN     "startDate" DATE NOT NULL,
ADD COLUMN     "terminatedAt" TIMESTAMP(3),
ADD COLUMN     "terminationFee" DECIMAL(12,2),
ADD COLUMN     "terminationReason" "termination_reason_enum",
ADD COLUMN     "unitSlotId" TEXT,
ALTER COLUMN "securityDeposit" SET DEFAULT 0,
ALTER COLUMN "status" SET DEFAULT 'DRAFT';

-- AlterTable
ALTER TABLE "notifications" ADD COLUMN     "actionUrl" TEXT,
ADD COLUMN     "attemptCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "failedAt" TIMESTAMP(3),
ADD COLUMN     "lastError" TEXT,
ADD COLUMN     "sentAt" TIMESTAMP(3),
DROP COLUMN "channel",
ADD COLUMN     "channel" "notification_channel_enum" NOT NULL DEFAULT 'IN_APP';

-- AlterTable
ALTER TABLE "payment_transactions" ADD COLUMN     "propertyGroupId" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "payments" DROP COLUMN "amountDue",
DROP COLUMN "amountPaid",
DROP COLUMN "datePaid",
DROP COLUMN "dueDate",
DROP COLUMN "paymentDetails",
DROP COLUMN "paymentMethod",
DROP COLUMN "periodEnd",
DROP COLUMN "periodStart",
ADD COLUMN     "amount" DECIMAL(12,2) NOT NULL,
ADD COLUMN     "confirmedBy" TEXT,
ADD COLUMN     "currencyCode" CHAR(3) NOT NULL DEFAULT 'PHP',
ADD COLUMN     "idempotencyKey" TEXT,
ADD COLUMN     "method" "payment_method_enum" NOT NULL,
ADD COLUMN     "proofUrl" TEXT,
ADD COLUMN     "receivedAt" TIMESTAMP(3) NOT NULL,
ADD COLUMN     "recordedBy" TEXT,
ADD COLUMN     "reference" TEXT,
ADD COLUMN     "rejectionReason" TEXT,
ALTER COLUMN "status" SET DEFAULT 'CONFIRMED';

-- AlterTable
ALTER TABLE "properties" ADD COLUMN     "isListedPublicly" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "latitude" DECIMAL(10,8),
ADD COLUMN     "longitude" DECIMAL(11,8);

-- AlterTable
ALTER TABLE "property_group_members" ADD COLUMN     "acceptedAt" TIMESTAMP(3),
ADD COLUMN     "invitedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "property_groups" ADD COLUMN     "defaultBillingCutoffDays" INTEGER NOT NULL DEFAULT 3,
ADD COLUMN     "defaultBillingDay" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "defaultGraceDays" INTEGER NOT NULL DEFAULT 3,
ADD COLUMN     "defaultProrationMethod" "proration_method_enum" NOT NULL DEFAULT 'DAILY',
ADD COLUMN     "isSuspended" BOOLEAN NOT NULL DEFAULT false,
ALTER COLUMN "currencyCode" SET DATA TYPE CHAR(3);

-- AlterTable
ALTER TABLE "subscription_plans" DROP COLUMN "priceMonthly",
ADD COLUMN     "billingInterval" "billing_interval_enum" NOT NULL DEFAULT 'MONTHLY',
ADD COLUMN     "compareAtAmount" DECIMAL(12,2),
ADD COLUMN     "currencyCode" CHAR(3) NOT NULL DEFAULT 'PHP',
ADD COLUMN     "highlightLabel" TEXT,
ADD COLUMN     "isActive" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "isPublic" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "priceAmount" DECIMAL(12,2) NOT NULL,
ADD COLUMN     "slug" TEXT NOT NULL,
ADD COLUMN     "sortOrder" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "tagline" TEXT,
ADD COLUMN     "trialDays" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "subscriptions" DROP COLUMN "cancelledAt",
DROP COLUMN "endsAt",
DROP COLUMN "startedAt",
ADD COLUMN     "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "canceledAt" TIMESTAMP(3),
ADD COLUMN     "currentPeriodEnd" TIMESTAMP(3) NOT NULL,
ADD COLUMN     "currentPeriodStart" TIMESTAMP(3) NOT NULL,
ADD COLUMN     "externalCustomerId" TEXT,
ADD COLUMN     "externalSubscriptionId" TEXT,
ADD COLUMN     "gracePeriodEndsAt" TIMESTAMP(3),
ADD COLUMN     "isOverLimit" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "provisioningMode" "provisioning_mode_enum" NOT NULL DEFAULT 'SELF_SERVE',
ADD COLUMN     "trialEndsAt" TIMESTAMP(3),
ALTER COLUMN "status" SET DEFAULT 'TRIALING';

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "propertyGroupId" TEXT NOT NULL,
ADD COLUMN     "sourceInquiryId" TEXT;

-- AlterTable
ALTER TABLE "unit_addons" ADD COLUMN     "costSplitMode" "cost_split_mode_enum" NOT NULL DEFAULT 'WHOLE_UNIT',
ADD COLUMN     "unitSlotId" TEXT;

-- AlterTable
ALTER TABLE "units" ADD COLUMN     "capacity" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "isListedPublicly" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "occupancyMode" "occupancy_mode_enum" NOT NULL DEFAULT 'WHOLE',
ADD COLUMN     "propertyGroupId" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "utility_readings" DROP COLUMN "leaseId",
ADD COLUMN     "invoiceLineId" TEXT;

-- DropTable
DROP TABLE "lease_addon_bills";

-- DropEnum
DROP TYPE "addon_bill_status";

-- CreateTable
CREATE TABLE "subscription_invoices" (
    "id" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "propertyGroupId" TEXT NOT NULL,
    "invoiceNumber" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "subtotal" DECIMAL(12,2) NOT NULL,
    "prorationAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(12,2) NOT NULL,
    "amountPaid" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "currencyCode" CHAR(3) NOT NULL DEFAULT 'PHP',
    "status" "invoice_status_enum" NOT NULL DEFAULT 'ISSUED',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "lastAttemptAt" TIMESTAMP(3),
    "nextRetryAt" TIMESTAMP(3),
    "externalInvoiceId" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "subscription_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscription_events" (
    "id" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "eventType" "subscription_event_type_enum" NOT NULL,
    "fromPlanId" TEXT,
    "toPlanId" TEXT,
    "effectiveAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "prorationAmount" DECIMAL(12,2),
    "actorUserId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscription_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "unit_slots" (
    "id" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "propertyGroupId" TEXT NOT NULL,
    "slotLabel" TEXT NOT NULL,
    "monthlyRent" DECIMAL(12,2),
    "status" "slot_status_enum" NOT NULL DEFAULT 'AVAILABLE',
    "isListedPublicly" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "unit_slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lease_rent_schedule" (
    "id" TEXT NOT NULL,
    "leaseId" TEXT NOT NULL,
    "propertyGroupId" TEXT NOT NULL,
    "rentAmount" DECIMAL(12,2) NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "effectiveUntil" DATE,
    "reason" TEXT,
    "changedBy" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "lease_rent_schedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lease_documents" (
    "id" TEXT NOT NULL,
    "leaseId" TEXT NOT NULL,
    "propertyGroupId" TEXT NOT NULL,
    "documentType" "document_type_enum" NOT NULL,
    "fileUrl" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "isTenantVisible" BOOLEAN NOT NULL DEFAULT false,
    "uploadedBy" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "lease_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoices" (
    "id" TEXT NOT NULL,
    "leaseId" TEXT NOT NULL,
    "propertyGroupId" TEXT NOT NULL,
    "invoiceNumber" TEXT,
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "issuedAt" TIMESTAMP(3),
    "dueDate" DATE,
    "status" "invoice_status_enum" NOT NULL DEFAULT 'DRAFT',
    "currencyCode" CHAR(3) NOT NULL DEFAULT 'PHP',
    "subtotal" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "amountPaid" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "voidReason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_lines" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "propertyGroupId" TEXT NOT NULL,
    "lineType" "invoice_line_type_enum" NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" DECIMAL(12,4) NOT NULL DEFAULT 1,
    "unitRate" DECIMAL(12,4) NOT NULL DEFAULT 0,
    "amount" DECIMAL(12,2) NOT NULL,
    "sourceType" TEXT,
    "sourceId" TEXT,
    "periodStart" DATE,
    "periodEnd" DATE,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "invoice_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_allocations" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "propertyGroupId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "allocatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "allocatedBy" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "payment_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deposit_ledger" (
    "id" TEXT NOT NULL,
    "leaseId" TEXT NOT NULL,
    "propertyGroupId" TEXT NOT NULL,
    "entryType" "deposit_entry_type_enum" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "evidenceUrl" TEXT,
    "relatedInvoiceId" TEXT,
    "relatedLeaseId" TEXT,
    "createdBy" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "deposit_ledger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "move_out_inspections" (
    "id" TEXT NOT NULL,
    "leaseId" TEXT NOT NULL,
    "propertyGroupId" TEXT NOT NULL,
    "inspectedAt" TIMESTAMP(3) NOT NULL,
    "inspectedBy" TEXT NOT NULL,
    "items" JSONB NOT NULL,
    "photoUrls" TEXT[],
    "tenantAcknowledgedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "move_out_inspections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inquiries" (
    "id" TEXT NOT NULL,
    "propertyGroupId" TEXT NOT NULL,
    "unitId" TEXT,
    "unitSlotId" TEXT,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "message" TEXT NOT NULL,
    "status" "inquiry_status_enum" NOT NULL DEFAULT 'NEW',
    "convertedTenantId" TEXT,
    "sourcePath" TEXT,
    "utm" JSONB,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "inquiries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "subscription_invoices_invoiceNumber_key" ON "subscription_invoices"("invoiceNumber");

-- CreateIndex
CREATE INDEX "subscription_invoices_propertyGroupId_status_idx" ON "subscription_invoices"("propertyGroupId", "status");

-- CreateIndex
CREATE INDEX "subscription_invoices_status_nextRetryAt_idx" ON "subscription_invoices"("status", "nextRetryAt");

-- CreateIndex
CREATE INDEX "subscription_events_subscriptionId_effectiveAt_idx" ON "subscription_events"("subscriptionId", "effectiveAt");

-- CreateIndex
CREATE INDEX "subscription_events_eventType_effectiveAt_idx" ON "subscription_events"("eventType", "effectiveAt");

-- CreateIndex
CREATE INDEX "unit_slots_unitId_idx" ON "unit_slots"("unitId");

-- CreateIndex
CREATE INDEX "unit_slots_propertyGroupId_idx" ON "unit_slots"("propertyGroupId");

-- CreateIndex
CREATE INDEX "unit_slots_status_idx" ON "unit_slots"("status");

-- CreateIndex
CREATE INDEX "lease_rent_schedule_leaseId_effectiveFrom_idx" ON "lease_rent_schedule"("leaseId", "effectiveFrom");

-- CreateIndex
CREATE INDEX "lease_rent_schedule_propertyGroupId_idx" ON "lease_rent_schedule"("propertyGroupId");

-- CreateIndex
CREATE INDEX "lease_documents_leaseId_documentType_idx" ON "lease_documents"("leaseId", "documentType");

-- CreateIndex
CREATE INDEX "lease_documents_propertyGroupId_idx" ON "lease_documents"("propertyGroupId");

-- CreateIndex
CREATE INDEX "invoices_propertyGroupId_status_dueDate_idx" ON "invoices"("propertyGroupId", "status", "dueDate");

-- CreateIndex
CREATE INDEX "invoices_leaseId_periodStart_idx" ON "invoices"("leaseId", "periodStart");

-- CreateIndex
CREATE INDEX "invoices_status_dueDate_idx" ON "invoices"("status", "dueDate");

-- CreateIndex
CREATE INDEX "invoice_lines_invoiceId_idx" ON "invoice_lines"("invoiceId");

-- CreateIndex
CREATE INDEX "invoice_lines_propertyGroupId_idx" ON "invoice_lines"("propertyGroupId");

-- CreateIndex
CREATE INDEX "invoice_lines_sourceType_sourceId_idx" ON "invoice_lines"("sourceType", "sourceId");

-- CreateIndex
CREATE INDEX "payment_allocations_paymentId_idx" ON "payment_allocations"("paymentId");

-- CreateIndex
CREATE INDEX "payment_allocations_invoiceId_idx" ON "payment_allocations"("invoiceId");

-- CreateIndex
CREATE INDEX "payment_allocations_propertyGroupId_idx" ON "payment_allocations"("propertyGroupId");

-- CreateIndex
CREATE INDEX "deposit_ledger_leaseId_createdAt_idx" ON "deposit_ledger"("leaseId", "createdAt");

-- CreateIndex
CREATE INDEX "deposit_ledger_propertyGroupId_idx" ON "deposit_ledger"("propertyGroupId");

-- CreateIndex
CREATE INDEX "move_out_inspections_leaseId_idx" ON "move_out_inspections"("leaseId");

-- CreateIndex
CREATE INDEX "move_out_inspections_propertyGroupId_idx" ON "move_out_inspections"("propertyGroupId");

-- CreateIndex
CREATE INDEX "inquiries_propertyGroupId_status_idx" ON "inquiries"("propertyGroupId", "status");

-- CreateIndex
CREATE INDEX "inquiries_createdAt_idx" ON "inquiries"("createdAt");

-- CreateIndex
CREATE INDEX "audit_trail_propertyGroupId_createdAt_idx" ON "audit_trail"("propertyGroupId", "createdAt");

-- CreateIndex
CREATE INDEX "leases_unitSlotId_status_idx" ON "leases"("unitSlotId", "status");

-- CreateIndex
CREATE INDEX "leases_status_endDate_idx" ON "leases"("status", "endDate");

-- CreateIndex
CREATE INDEX "leases_status_moveInDate_idx" ON "leases"("status", "moveInDate");

-- CreateIndex
CREATE INDEX "notifications_channel_sentAt_failedAt_idx" ON "notifications"("channel", "sentAt", "failedAt");

-- CreateIndex
CREATE INDEX "payment_transactions_propertyGroupId_idx" ON "payment_transactions"("propertyGroupId");

-- CreateIndex
CREATE UNIQUE INDEX "payments_idempotencyKey_key" ON "payments"("idempotencyKey");

-- CreateIndex
CREATE INDEX "payments_propertyGroupId_status_receivedAt_idx" ON "payments"("propertyGroupId", "status", "receivedAt");

-- CreateIndex
CREATE INDEX "properties_isListedPublicly_city_idx" ON "properties"("isListedPublicly", "city");

-- CreateIndex
CREATE INDEX "property_group_members_propertyGroupId_idx" ON "property_group_members"("propertyGroupId");

-- CreateIndex
CREATE INDEX "property_groups_isSuspended_idx" ON "property_groups"("isSuspended");

-- CreateIndex
CREATE UNIQUE INDEX "subscription_plans_slug_key" ON "subscription_plans"("slug");

-- CreateIndex
CREATE INDEX "subscription_plans_isPublic_isActive_sortOrder_idx" ON "subscription_plans"("isPublic", "isActive", "sortOrder");

-- CreateIndex
CREATE INDEX "subscriptions_status_currentPeriodEnd_idx" ON "subscriptions"("status", "currentPeriodEnd");

-- CreateIndex
CREATE UNIQUE INDEX "tenants_sourceInquiryId_key" ON "tenants"("sourceInquiryId");

-- CreateIndex
CREATE INDEX "tenants_propertyGroupId_status_idx" ON "tenants"("propertyGroupId", "status");

-- CreateIndex
CREATE INDEX "units_propertyGroupId_idx" ON "units"("propertyGroupId");

-- CreateIndex
CREATE INDEX "units_isListedPublicly_idx" ON "units"("isListedPublicly");

-- CreateIndex
CREATE INDEX "utility_readings_propertyGroupId_idx" ON "utility_readings"("propertyGroupId");

-- CreateIndex
CREATE INDEX "utility_readings_invoiceLineId_idx" ON "utility_readings"("invoiceLineId");

-- AddForeignKey
ALTER TABLE "subscription_invoices" ADD CONSTRAINT "subscription_invoices_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_invoices" ADD CONSTRAINT "subscription_invoices_propertyGroupId_fkey" FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_events" ADD CONSTRAINT "subscription_events_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_events" ADD CONSTRAINT "subscription_events_fromPlanId_fkey" FOREIGN KEY ("fromPlanId") REFERENCES "subscription_plans"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_events" ADD CONSTRAINT "subscription_events_toPlanId_fkey" FOREIGN KEY ("toPlanId") REFERENCES "subscription_plans"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_events" ADD CONSTRAINT "subscription_events_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "units" ADD CONSTRAINT "units_propertyGroupId_fkey" FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "unit_slots" ADD CONSTRAINT "unit_slots_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "units"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "unit_slots" ADD CONSTRAINT "unit_slots_propertyGroupId_fkey" FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_propertyGroupId_fkey" FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_sourceInquiryId_fkey" FOREIGN KEY ("sourceInquiryId") REFERENCES "inquiries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leases" ADD CONSTRAINT "leases_unitSlotId_fkey" FOREIGN KEY ("unitSlotId") REFERENCES "unit_slots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leases" ADD CONSTRAINT "leases_renewedFromLeaseId_fkey" FOREIGN KEY ("renewedFromLeaseId") REFERENCES "leases"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lease_rent_schedule" ADD CONSTRAINT "lease_rent_schedule_leaseId_fkey" FOREIGN KEY ("leaseId") REFERENCES "leases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lease_rent_schedule" ADD CONSTRAINT "lease_rent_schedule_propertyGroupId_fkey" FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lease_rent_schedule" ADD CONSTRAINT "lease_rent_schedule_changedBy_fkey" FOREIGN KEY ("changedBy") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lease_documents" ADD CONSTRAINT "lease_documents_leaseId_fkey" FOREIGN KEY ("leaseId") REFERENCES "leases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lease_documents" ADD CONSTRAINT "lease_documents_propertyGroupId_fkey" FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lease_documents" ADD CONSTRAINT "lease_documents_uploadedBy_fkey" FOREIGN KEY ("uploadedBy") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_leaseId_fkey" FOREIGN KEY ("leaseId") REFERENCES "leases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_propertyGroupId_fkey" FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_propertyGroupId_fkey" FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_recordedBy_fkey" FOREIGN KEY ("recordedBy") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_confirmedBy_fkey" FOREIGN KEY ("confirmedBy") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_propertyGroupId_fkey" FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_allocatedBy_fkey" FOREIGN KEY ("allocatedBy") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_propertyGroupId_fkey" FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deposit_ledger" ADD CONSTRAINT "deposit_ledger_leaseId_fkey" FOREIGN KEY ("leaseId") REFERENCES "leases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deposit_ledger" ADD CONSTRAINT "deposit_ledger_propertyGroupId_fkey" FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deposit_ledger" ADD CONSTRAINT "deposit_ledger_relatedInvoiceId_fkey" FOREIGN KEY ("relatedInvoiceId") REFERENCES "invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deposit_ledger" ADD CONSTRAINT "deposit_ledger_relatedLeaseId_fkey" FOREIGN KEY ("relatedLeaseId") REFERENCES "leases"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deposit_ledger" ADD CONSTRAINT "deposit_ledger_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "move_out_inspections" ADD CONSTRAINT "move_out_inspections_leaseId_fkey" FOREIGN KEY ("leaseId") REFERENCES "leases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "move_out_inspections" ADD CONSTRAINT "move_out_inspections_propertyGroupId_fkey" FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "move_out_inspections" ADD CONSTRAINT "move_out_inspections_inspectedBy_fkey" FOREIGN KEY ("inspectedBy") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "unit_addons" ADD CONSTRAINT "unit_addons_unitSlotId_fkey" FOREIGN KEY ("unitSlotId") REFERENCES "unit_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "utility_readings" ADD CONSTRAINT "utility_readings_invoiceLineId_fkey" FOREIGN KEY ("invoiceLineId") REFERENCES "invoice_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inquiries" ADD CONSTRAINT "inquiries_propertyGroupId_fkey" FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inquiries" ADD CONSTRAINT "inquiries_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "units"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inquiries" ADD CONSTRAINT "inquiries_unitSlotId_fkey" FOREIGN KEY ("unitSlotId") REFERENCES "unit_slots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inquiries" ADD CONSTRAINT "inquiries_convertedTenantId_fkey" FOREIGN KEY ("convertedTenantId") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_trail" ADD CONSTRAINT "audit_trail_propertyGroupId_fkey" FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;
