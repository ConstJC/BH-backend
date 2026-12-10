-- Admin-managed roles and menus (Settings > Roles / Menus).
-- Additive only: three new tables and one enum. Hand-written so Prisma's
-- drift diff cannot propose dropping the protected constraints
-- (see prisma/migrations/README.md).

-- CreateEnum
CREATE TYPE "access_scope_enum" AS ENUM ('SYSTEM_ADMIN', 'LANDLORD', 'BOTH');

-- CreateTable
CREATE TABLE "access_roles" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "scope" "access_scope_enum" NOT NULL DEFAULT 'SYSTEM_ADMIN',
    "description" TEXT,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "access_roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "access_menus" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "scope" "access_scope_enum" NOT NULL DEFAULT 'SYSTEM_ADMIN',
    "routePattern" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "iconKey" TEXT,
    "isVisible" BOOLEAN NOT NULL DEFAULT true,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "access_menus_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "access_role_menus" (
    "id" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "menuId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "access_role_menus_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "access_roles_code_key" ON "access_roles"("code");

-- CreateIndex
CREATE INDEX "access_roles_scope_isActive_idx" ON "access_roles"("scope", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "access_menus_code_key" ON "access_menus"("code");

-- CreateIndex
CREATE INDEX "access_menus_scope_isActive_sortOrder_idx" ON "access_menus"("scope", "isActive", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "access_role_menus_roleId_menuId_key" ON "access_role_menus"("roleId", "menuId");

-- CreateIndex
CREATE INDEX "access_role_menus_menuId_idx" ON "access_role_menus"("menuId");

-- AddForeignKey
ALTER TABLE "access_role_menus" ADD CONSTRAINT "access_role_menus_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "access_roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "access_role_menus" ADD CONSTRAINT "access_role_menus_menuId_fkey" FOREIGN KEY ("menuId") REFERENCES "access_menus"("id") ON DELETE CASCADE ON UPDATE CASCADE;
