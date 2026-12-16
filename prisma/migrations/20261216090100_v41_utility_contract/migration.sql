-- v4.1 contract: every reading now belongs to a meter. Forward-only.
ALTER TABLE "utility_readings" ALTER COLUMN "meterId" SET NOT NULL;

-- Superseded by uq_reading_meter_date: uniqueness belongs to the device.
DROP INDEX "uq_reading_addon_date";
CREATE UNIQUE INDEX "uq_reading_meter_date" ON "utility_readings" ("meterId", "readingDate")
  WHERE "kind" <> 'ESTIMATE' AND "status" <> 'VOIDED' AND "deletedAt" IS NULL;
