-- Make the property_group foreign key behave the same on every scoped table.
--
-- payments, unit_addons and utility_readings were left on the default RESTRICT
-- while the other seventeen scoped tables cascade, so deleting an organization
-- failed halfway through and left a partially-removed org behind.
--
-- Hand-written on purpose: `prisma migrate diff` also proposed dropping the
-- fourteen partial unique indexes and three generated columns created by
-- 20260902231500_v4_mandatory_constraints, because Prisma cannot express them
-- and therefore reads them as drift. See prisma/migrations/README.md.

ALTER TABLE "payments" DROP CONSTRAINT "payments_propertyGroupId_fkey";
ALTER TABLE "payments" ADD CONSTRAINT "payments_propertyGroupId_fkey"
  FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "unit_addons" DROP CONSTRAINT "unit_addons_propertyGroupId_fkey";
ALTER TABLE "unit_addons" ADD CONSTRAINT "unit_addons_propertyGroupId_fkey"
  FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "utility_readings" DROP CONSTRAINT "utility_readings_propertyGroupId_fkey";
ALTER TABLE "utility_readings" ADD CONSTRAINT "utility_readings_propertyGroupId_fkey"
  FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
