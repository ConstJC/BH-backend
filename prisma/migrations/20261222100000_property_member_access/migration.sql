-- Property-scoped staff access. Additive only: one defaulted column and one
-- join table. Every existing member keeps access to every property
-- (hasAllProperties defaults to true), so nothing changes until an owner
-- narrows someone. Hand-written so Prisma's drift diff cannot propose dropping
-- the protected constraints (see prisma/migrations/README.md).

-- AlterTable
ALTER TABLE "property_group_members" ADD COLUMN "hasAllProperties" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "property_member_access" (
    "id" TEXT NOT NULL,
    "propertyGroupId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "property_member_access_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "property_member_access_memberId_propertyId_key" ON "property_member_access"("memberId", "propertyId");
CREATE INDEX "property_member_access_propertyGroupId_idx" ON "property_member_access"("propertyGroupId");
CREATE INDEX "property_member_access_propertyId_idx" ON "property_member_access"("propertyId");

-- AddForeignKey
ALTER TABLE "property_member_access" ADD CONSTRAINT "property_member_access_propertyGroupId_fkey" FOREIGN KEY ("propertyGroupId") REFERENCES "property_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "property_member_access" ADD CONSTRAINT "property_member_access_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "property_group_members"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "property_member_access" ADD CONSTRAINT "property_member_access_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE;
