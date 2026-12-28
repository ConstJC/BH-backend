-- A platform admin can create a property group before it has a landlord.
ALTER TABLE "property_groups" ALTER COLUMN "createdBy" DROP NOT NULL;
