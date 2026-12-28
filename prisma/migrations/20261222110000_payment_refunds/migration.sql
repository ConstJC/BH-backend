-- Refund records. Additive only: one new table with its own constraints.
-- Hand-written so Prisma's drift diff cannot propose dropping the protected
-- constraints (see prisma/migrations/README.md).

-- CreateTable
CREATE TABLE "payment_refunds" (
    "id" TEXT NOT NULL,
    "propertyGroupId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "currencyCode" CHAR(3) NOT NULL DEFAULT 'PHP',
    "method" "payment_method_enum" NOT NULL,
    "refundedAt" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "reference" TEXT,
    "proofUrl" TEXT,
    "recordedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_refunds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "payment_refunds_paymentId_idx" ON "payment_refunds"("paymentId");
CREATE INDEX "payment_refunds_propertyGroupId_refundedAt_idx" ON "payment_refunds"("propertyGroupId", "refundedAt");

-- AddForeignKey
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_propertyGroupId_fkey" FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_recordedBy_fkey" FOREIGN KEY ("recordedBy") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A refund moves money, so it is never zero or negative.
ALTER TABLE "payment_refunds"
  ADD CONSTRAINT "ck_refund_amount_positive" CHECK ("amount" > 0);

-- The refunds on a payment may never add up to more than the payment captured,
-- and the money still allocated to invoices may never exceed what is left after
-- them (a refund has to take its share back off the invoices first, in the same
-- transaction). The payment row is locked first, so two refunds recorded at the
-- same moment queue up and the second one sees the first.
CREATE OR REPLACE FUNCTION assert_refund_within_payment() RETURNS trigger AS $$
DECLARE
  captured numeric;
  already numeric;
  allocated numeric;
BEGIN
  SELECT "amount" INTO captured FROM "payments" WHERE "id" = NEW."paymentId" FOR UPDATE;

  IF captured IS NULL THEN
    RAISE EXCEPTION 'refund references unknown payment %', NEW."paymentId";
  END IF;

  SELECT COALESCE(SUM("amount"), 0) INTO already
  FROM "payment_refunds"
  WHERE "paymentId" = NEW."paymentId";

  IF already + NEW."amount" > captured THEN
    RAISE EXCEPTION 'refunds (%) would exceed payment amount (%)', already + NEW."amount", captured;
  END IF;

  SELECT COALESCE(SUM("amount"), 0) INTO allocated
  FROM "payment_allocations"
  WHERE "paymentId" = NEW."paymentId" AND "deletedAt" IS NULL;

  IF allocated > captured - (already + NEW."amount") THEN
    RAISE EXCEPTION 'allocations (%) exceed what is left of the payment after refunds (%)',
      allocated, captured - (already + NEW."amount");
  END IF;

  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_refund_within_payment"
BEFORE INSERT ON "payment_refunds"
FOR EACH ROW EXECUTE FUNCTION assert_refund_within_payment();

-- Append-only. A refund is never edited or removed; a correction is a new
-- record. A delete that arrives from a foreign-key cascade (an organization or
-- payment being removed outright) runs one trigger level deeper and is allowed,
-- so the table cannot block removing its own parents.
CREATE OR REPLACE FUNCTION forbid_refund_change() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'payment_refunds is append-only; % is not allowed', TG_OP;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_refund_append_only"
BEFORE UPDATE OR DELETE ON "payment_refunds"
FOR EACH ROW EXECUTE FUNCTION forbid_refund_change();

-- Allocations are bounded by what is left of the payment after refunds, not by
-- the captured amount. Replaces the function from the mandatory-constraints
-- migration; the trigger that calls it is unchanged. Locking the payment row
-- serializes this with a refund being recorded at the same moment.
CREATE OR REPLACE FUNCTION assert_allocation_within_payment() RETURNS trigger AS $$
DECLARE
  allocated numeric;
  paid numeric;
  refunded numeric;
BEGIN
  SELECT "amount" INTO paid FROM "payments" WHERE "id" = NEW."paymentId" FOR UPDATE;

  SELECT COALESCE(SUM("amount"), 0) INTO allocated
  FROM "payment_allocations"
  WHERE "paymentId" = NEW."paymentId" AND "deletedAt" IS NULL;

  SELECT COALESCE(SUM("amount"), 0) INTO refunded
  FROM "payment_refunds"
  WHERE "paymentId" = NEW."paymentId";

  IF allocated > paid - refunded THEN
    RAISE EXCEPTION 'allocations (%) exceed payment amount (%) less refunds (%)', allocated, paid, refunded;
  END IF;

  RETURN NEW;
END $$ LANGUAGE plpgsql;
