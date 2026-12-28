-- Team roles for RentHub staff. Additive only: three new tables, plus one
-- backfill so nobody loses access when enforcement turns on. Hand-written so
-- Prisma's drift diff cannot propose dropping the protected constraints
-- (see prisma/migrations/README.md).

-- CreateTable
CREATE TABLE "access_permissions" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "groupName" TEXT NOT NULL,
    "description" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "access_permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "access_role_permissions" (
    "id" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "permissionId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "access_role_permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_access_roles" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "assignedBy" TEXT,
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_access_roles_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "access_permissions_code_key" ON "access_permissions"("code");
CREATE INDEX "access_permissions_groupName_sortOrder_idx" ON "access_permissions"("groupName", "sortOrder");
CREATE UNIQUE INDEX "access_role_permissions_roleId_permissionId_key" ON "access_role_permissions"("roleId", "permissionId");
CREATE INDEX "access_role_permissions_permissionId_idx" ON "access_role_permissions"("permissionId");
CREATE UNIQUE INDEX "user_access_roles_userId_roleId_key" ON "user_access_roles"("userId", "roleId");
CREATE INDEX "user_access_roles_roleId_idx" ON "user_access_roles"("roleId");

-- AddForeignKey
ALTER TABLE "access_role_permissions" ADD CONSTRAINT "access_role_permissions_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "access_roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "access_role_permissions" ADD CONSTRAINT "access_role_permissions_permissionId_fkey" FOREIGN KEY ("permissionId") REFERENCES "access_permissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_access_roles" ADD CONSTRAINT "user_access_roles_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_access_roles" ADD CONSTRAINT "user_access_roles_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "access_roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Backfill. The SUPER_ADMIN role is created here if the reference-data seed has
-- not run yet (the seed keeps it afterwards: it is looked up by code). Every
-- existing RentHub team member then holds it, so turning the permission check
-- on locks nobody out. Narrow people down on purpose afterwards.
INSERT INTO "access_roles" ("id", "code", "name", "scope", "description", "isSystem", "isActive", "version", "createdAt", "updatedAt")
VALUES (gen_random_uuid()::text, 'SUPER_ADMIN', 'Super Admin', 'SYSTEM_ADMIN', 'Full platform access. Cannot be archived.', true, true, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "user_access_roles" ("id", "userId", "roleId", "assignedBy", "assignedAt")
SELECT gen_random_uuid()::text, u."id", r."id", NULL, CURRENT_TIMESTAMP
FROM "users" u
CROSS JOIN "access_roles" r
WHERE u."userType" = 'SYSTEM_ADMIN' AND u."deletedAt" IS NULL AND r."code" = 'SUPER_ADMIN'
ON CONFLICT ("userId", "roleId") DO NOTHING;
