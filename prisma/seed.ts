import 'dotenv/config'
import { PrismaClient, type UnitSlot } from '../src/generated/prisma/client'
import { PrismaPg } from '@prisma/adapter-pg'
import { Pool } from 'pg'
import * as bcrypt from 'bcrypt'

/**
 * Development seeder — realistic Philippine data for the v4 domain.
 *
 * Uses the raw PrismaClient rather than PrismaService on purpose: the seeder
 * deliberately writes across every organization, so it must not go through the
 * organization-scoping extension.
 *
 * The dataset exercises the parts of v4 that v2.1 could not express: all seven
 * lease states, bed-slot leasing in a boarding house, an effective-dated rent
 * change, invoices with typed lines in every status, a partial payment settled
 * through an allocation, a deposit ledger that resolves to zero and one that
 * does not, metered utilities on a shared meter, and a public inquiry.
 */
const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) })

// ── Plan catalog ────────────────────────────────────────────────────────────
// The public pricing page renders from these rows, so an annual tier is its own
// row with its own price — one source of truth for what a plan costs.
const planSeedRecords = [
    {
        planName: 'Free', slug: 'free', priceAmount: 0,
        billingInterval: 'MONTHLY' as const, trialDays: 0,
        propertyLimit: 1, unitLimit: 20, unitLimitPerProperty: 20, tenantLimit: 20,
        isPublic: true, sortOrder: 10,
        tagline: 'One property, everything you need to start',
    },
    {
        planName: 'Basic', slug: 'basic', priceAmount: 499,
        billingInterval: 'MONTHLY' as const, trialDays: 14,
        propertyLimit: 3, unitLimit: 150, unitLimitPerProperty: 50, tenantLimit: 120,
        isPublic: true, sortOrder: 20,
        tagline: 'For a small portfolio',
    },
    {
        planName: 'Pro', slug: 'pro', priceAmount: 999,
        billingInterval: 'MONTHLY' as const, trialDays: 14,
        propertyLimit: 10, unitLimit: 600, unitLimitPerProperty: 120, tenantLimit: 500,
        isPublic: true, sortOrder: 30,
        tagline: 'Utilities, add-ons and e-payment',
        highlightLabel: 'Most popular',
    },
    {
        planName: 'Business', slug: 'business', priceAmount: 1799,
        billingInterval: 'MONTHLY' as const, trialDays: 14,
        propertyLimit: 30, unitLimit: 2500, unitLimitPerProperty: 300, tenantLimit: 2000,
        isPublic: true, sortOrder: 40,
        tagline: 'Reports, staff roles and settings',
    },
    {
        planName: 'Enterprise', slug: 'enterprise', priceAmount: 2499,
        billingInterval: 'MONTHLY' as const, trialDays: 0,
        propertyLimit: 0, unitLimit: 0, unitLimitPerProperty: 0, tenantLimit: 0,
        isPublic: true, sortOrder: 50,
        tagline: 'Unlimited everything',
    },
    // Annual tiers: two months free, with the monthly equivalent struck through.
    {
        planName: 'Basic Annual', slug: 'basic-annual', priceAmount: 4990,
        compareAtAmount: 5988, billingInterval: 'ANNUAL' as const, trialDays: 14,
        propertyLimit: 3, unitLimit: 150, unitLimitPerProperty: 50, tenantLimit: 120,
        isPublic: true, sortOrder: 21,
        tagline: 'Basic, billed yearly — two months free',
    },
    {
        planName: 'Pro Annual', slug: 'pro-annual', priceAmount: 9990,
        compareAtAmount: 11988, billingInterval: 'ANNUAL' as const, trialDays: 14,
        propertyLimit: 10, unitLimit: 600, unitLimitPerProperty: 120, tenantLimit: 500,
        isPublic: true, sortOrder: 31,
        tagline: 'Pro, billed yearly — two months free',
    },
    {
        planName: 'Business Annual', slug: 'business-annual', priceAmount: 17990,
        compareAtAmount: 21588, billingInterval: 'ANNUAL' as const, trialDays: 14,
        propertyLimit: 30, unitLimit: 2500, unitLimitPerProperty: 300, tenantLimit: 2000,
        isPublic: true, sortOrder: 41,
        tagline: 'Business, billed yearly — two months free',
    },
] as const

// Every menu code must map to a route that exists. v2.1 seeded ten codes for
// features that were never built; each of these resolves to a real page under
// app/(landlord)/[pgId]/.
const menuCatalogSeed = [
    { code: 'LANDLORD_DASHBOARD', label: 'Dashboard', routePattern: '/:pgId/overview', sortOrder: 10 },
    { code: 'LANDLORD_PROPERTIES', label: 'Properties', routePattern: '/:pgId/properties*', sortOrder: 20 },
    { code: 'LANDLORD_TENANTS', label: 'Tenants', routePattern: '/:pgId/tenants*', sortOrder: 30 },
    { code: 'LANDLORD_LEASES', label: 'Tenant Leases', routePattern: '/:pgId/leases*', sortOrder: 40 },
    { code: 'LANDLORD_PAYMENTS', label: 'Payments', routePattern: '/:pgId/payments*', sortOrder: 50 },
    { code: 'LANDLORD_ADDONS', label: 'Add-ons', routePattern: '/:pgId/addons*', sortOrder: 60 },
    { code: 'LANDLORD_UTILITIES', label: 'Utilities', routePattern: '/:pgId/utilities*', sortOrder: 70 },
    { code: 'LANDLORD_REPORTS', label: 'Reports', routePattern: '/:pgId/reports*', sortOrder: 80 },
    { code: 'LANDLORD_SUBSCRIPTION', label: 'Subscription', routePattern: '/:pgId/subscription*', sortOrder: 90 },
    { code: 'LANDLORD_SETTINGS', label: 'Settings', routePattern: '/:pgId/settings*', sortOrder: 100 },
] as const

const permissionCatalogSeed = [
    { moduleCode: 'PROPERTIES', code: 'PROPERTY_VIEW', action: 'VIEW' },
    { moduleCode: 'PROPERTIES', code: 'PROPERTY_CREATE', action: 'CREATE' },
    { moduleCode: 'PROPERTIES', code: 'PROPERTY_UPDATE', action: 'UPDATE' },
    { moduleCode: 'PROPERTIES', code: 'PROPERTY_DELETE', action: 'DELETE' },
    { moduleCode: 'UNITS', code: 'UNIT_VIEW', action: 'VIEW' },
    { moduleCode: 'UNITS', code: 'UNIT_CREATE', action: 'CREATE' },
    { moduleCode: 'UNITS', code: 'UNIT_UPDATE', action: 'UPDATE' },
    { moduleCode: 'UNITS', code: 'UNIT_DELETE', action: 'DELETE' },
    { moduleCode: 'SLOTS', code: 'SLOT_VIEW', action: 'VIEW' },
    { moduleCode: 'SLOTS', code: 'SLOT_MANAGE', action: 'MANAGE' },
    { moduleCode: 'TENANTS', code: 'TENANT_VIEW', action: 'VIEW' },
    { moduleCode: 'TENANTS', code: 'TENANT_CREATE', action: 'CREATE' },
    { moduleCode: 'TENANTS', code: 'TENANT_UPDATE', action: 'UPDATE' },
    { moduleCode: 'TENANTS', code: 'TENANT_DELETE', action: 'DELETE' },
    { moduleCode: 'LEASES', code: 'LEASE_VIEW', action: 'VIEW' },
    { moduleCode: 'LEASES', code: 'LEASE_CREATE', action: 'CREATE' },
    { moduleCode: 'LEASES', code: 'LEASE_UPDATE', action: 'UPDATE' },
    { moduleCode: 'LEASES', code: 'LEASE_COMMIT', action: 'COMMIT' },
    { moduleCode: 'LEASES', code: 'LEASE_TERMINATE', action: 'TERMINATE' },
    { moduleCode: 'LEASES', code: 'LEASE_RENEW', action: 'RENEW' },
    { moduleCode: 'LEASES', code: 'LEASE_CLOSE', action: 'CLOSE' },
    { moduleCode: 'INVOICES', code: 'INVOICE_VIEW', action: 'VIEW' },
    { moduleCode: 'INVOICES', code: 'INVOICE_MANAGE', action: 'MANAGE' },
    { moduleCode: 'INVOICES', code: 'INVOICE_ISSUE', action: 'ISSUE' },
    { moduleCode: 'INVOICES', code: 'INVOICE_VOID', action: 'VOID' },
    { moduleCode: 'PAYMENTS', code: 'PAYMENT_VIEW', action: 'VIEW' },
    { moduleCode: 'PAYMENTS', code: 'PAYMENT_RECORD_MANUAL', action: 'RECORD_MANUAL' },
    { moduleCode: 'PAYMENTS', code: 'PAYMENT_CONFIRM', action: 'CONFIRM' },
    { moduleCode: 'PAYMENTS', code: 'PAYMENT_REFUND', action: 'REFUND' },
    { moduleCode: 'DEPOSITS', code: 'DEPOSIT_VIEW', action: 'VIEW' },
    { moduleCode: 'DEPOSITS', code: 'DEPOSIT_MANAGE', action: 'MANAGE' },
    { moduleCode: 'ADDONS', code: 'ADDON_VIEW', action: 'VIEW' },
    { moduleCode: 'ADDONS', code: 'ADDON_MANAGE', action: 'MANAGE' },
    { moduleCode: 'UTILITIES', code: 'UTILITY_READING_VIEW', action: 'VIEW' },
    { moduleCode: 'UTILITIES', code: 'UTILITY_READING_RECORD', action: 'RECORD' },
    { moduleCode: 'REPORTS', code: 'REPORT_VIEW', action: 'VIEW' },
    { moduleCode: 'REPORTS', code: 'REPORT_EXPORT', action: 'EXPORT' },
    { moduleCode: 'MEMBERS', code: 'MEMBER_VIEW', action: 'VIEW' },
    { moduleCode: 'MEMBERS', code: 'MEMBER_INVITE', action: 'INVITE' },
    { moduleCode: 'MEMBERS', code: 'MEMBER_ROLE_UPDATE', action: 'ROLE_UPDATE' },
] as const

const freeMenuCodes = [
    'LANDLORD_DASHBOARD',
    'LANDLORD_PROPERTIES',
    'LANDLORD_TENANTS',
    'LANDLORD_LEASES',
    'LANDLORD_SUBSCRIPTION',
] as const

const proMenuCodes = [...freeMenuCodes, 'LANDLORD_PAYMENTS', 'LANDLORD_ADDONS', 'LANDLORD_UTILITIES'] as const
const businessMenuCodes = [...proMenuCodes, 'LANDLORD_REPORTS', 'LANDLORD_SETTINGS'] as const

const freePermissionCodes = [
    'PROPERTY_VIEW', 'PROPERTY_CREATE', 'PROPERTY_UPDATE',
    'UNIT_VIEW', 'UNIT_CREATE', 'UNIT_UPDATE',
    'SLOT_VIEW', 'SLOT_MANAGE',
    'TENANT_VIEW', 'TENANT_CREATE', 'TENANT_UPDATE',
    'LEASE_VIEW', 'LEASE_CREATE', 'LEASE_UPDATE', 'LEASE_COMMIT',
    'INVOICE_VIEW', 'INVOICE_MANAGE', 'INVOICE_ISSUE',
    'DEPOSIT_VIEW',
] as const

const basicPermissionCodes = [
    ...freePermissionCodes,
    'PROPERTY_DELETE', 'UNIT_DELETE', 'TENANT_DELETE',
    'LEASE_TERMINATE', 'LEASE_RENEW', 'LEASE_CLOSE',
    'DEPOSIT_MANAGE',
] as const

const proPermissionCodes = [
    ...basicPermissionCodes,
    'INVOICE_VOID',
    'PAYMENT_VIEW', 'PAYMENT_RECORD_MANUAL', 'PAYMENT_CONFIRM', 'PAYMENT_REFUND',
    'ADDON_VIEW', 'ADDON_MANAGE',
    'UTILITY_READING_VIEW', 'UTILITY_READING_RECORD',
] as const

const businessPermissionCodes = [
    ...proPermissionCodes,
    'REPORT_VIEW', 'REPORT_EXPORT',
    'MEMBER_VIEW', 'MEMBER_INVITE', 'MEMBER_ROLE_UPDATE',
] as const

const allMenuCodes: readonly string[] = menuCatalogSeed.map((menu) => menu.code)
const allPermissionCodes: readonly string[] = permissionCatalogSeed.map((p) => p.code)

const planMenuMatrix: Record<string, readonly string[]> = {
    Free: freeMenuCodes,
    Basic: freeMenuCodes,
    'Basic Annual': freeMenuCodes,
    Pro: proMenuCodes,
    'Pro Annual': proMenuCodes,
    Business: businessMenuCodes,
    'Business Annual': businessMenuCodes,
    Enterprise: allMenuCodes,
}

const planPermissionMatrix: Record<string, readonly string[]> = {
    Free: freePermissionCodes,
    Basic: basicPermissionCodes,
    'Basic Annual': basicPermissionCodes,
    Pro: proPermissionCodes,
    'Pro Annual': proPermissionCodes,
    Business: businessPermissionCodes,
    'Business Annual': businessPermissionCodes,
    Enterprise: allPermissionCodes,
}

// ── Date helpers ────────────────────────────────────────────────────────────
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`)
/** Last day of the month containing `date`. */
const endOfMonth = (date: Date) =>
    new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0))

// ── Admin roles and menus (Settings > Roles / Menus) ────────────────────────
// Mirrors the admin sidebar. SUPER_ADMIN is a system role: it cannot be
// archived, and the seed always re-grants it every menu.
const adminMenuSeed = [
    { code: 'ADMIN_DASHBOARD', label: 'Dashboard', routePattern: '/dashboard', sortOrder: 10, iconKey: 'LayoutDashboard' },
    { code: 'ADMIN_PROPERTY_GROUPS', label: 'Property Groups', routePattern: '/dashboard/property-groups', sortOrder: 20, iconKey: 'Building2' },
    { code: 'ADMIN_USERS', label: 'Users', routePattern: '/dashboard/users', sortOrder: 30, iconKey: 'Users' },
    { code: 'ADMIN_SUBSCRIPTIONS', label: 'Subscriptions', routePattern: '/dashboard/subscriptions', sortOrder: 40, iconKey: 'CreditCard' },
    { code: 'ADMIN_SUBSCRIPTION_PLANS', label: 'Subscription Plans', routePattern: '/dashboard/subscription-plans', sortOrder: 50, iconKey: 'BadgeDollarSign' },
    { code: 'ADMIN_REPORTS', label: 'Reports', routePattern: '/dashboard/reports', sortOrder: 60, iconKey: 'BarChart3' },
    { code: 'ADMIN_SETTINGS_ROLES', label: 'Roles', routePattern: '/dashboard/settings/roles', sortOrder: 70, iconKey: 'Settings' },
    { code: 'ADMIN_SETTINGS_MENUS', label: 'Menus', routePattern: '/dashboard/settings/menus', sortOrder: 80, iconKey: 'Settings' },
]
const adminRoleSeed = [
    { code: 'SUPER_ADMIN', name: 'Super Admin', isSystem: true, description: 'Full platform access. Cannot be archived.', menus: 'ALL' as const },
    { code: 'SUPPORT', name: 'Support', isSystem: false, description: 'Helps landlords and users.', menus: ['ADMIN_DASHBOARD', 'ADMIN_PROPERTY_GROUPS', 'ADMIN_USERS'] },
    { code: 'FINANCE', name: 'Finance', isSystem: false, description: 'Subscriptions, plans and reporting.', menus: ['ADMIN_DASHBOARD', 'ADMIN_SUBSCRIPTIONS', 'ADMIN_SUBSCRIPTION_PLANS', 'ADMIN_REPORTS'] },
]

async function main() {
    console.log('\n🌱  Seeding RentHub (v4 domain)\n')

    // ── 0. Clear the demo dataset ─────────────────────────────────────────
    // property_groups cascades to every scoped table; audit and notification
    // rows null out their org instead, so they go first. The plan and feature
    // catalogs are upserted rather than wiped, so entitlement ids stay stable.
    console.log('🧹  Clearing previous demo data...')
    await prisma.$executeRaw`TRUNCATE audit_trail`
    await prisma.$executeRaw`DELETE FROM notifications`
    await prisma.$executeRaw`DELETE FROM property_groups`
    await prisma.$executeRaw`DELETE FROM unit_addon_catalog WHERE "propertyGroupId" IS NULL`
    await prisma.$executeRaw`DELETE FROM users`
    console.log('   ✓ cleared\n')

    // ── 1. Org roles ──────────────────────────────────────────────────────
    console.log('🔑  Org roles...')
    const [roleOwner, roleAdmin, roleStaff] = await Promise.all([
        prisma.orgRole.upsert({ where: { code: 'OWNER' }, update: { name: 'Owner' }, create: { code: 'OWNER', name: 'Owner' } }),
        prisma.orgRole.upsert({ where: { code: 'ADMIN' }, update: { name: 'Administrator' }, create: { code: 'ADMIN', name: 'Administrator' } }),
        prisma.orgRole.upsert({ where: { code: 'STAFF' }, update: { name: 'Staff' }, create: { code: 'STAFF', name: 'Staff' } }),
    ])
    console.log('   ✓ OWNER · ADMIN · STAFF\n')

    // ── 2. Plans, menus, permissions ──────────────────────────────────────
    console.log('💳  Plan and entitlement catalog...')
    const planByName = new Map<string, { id: string }>()
    for (const plan of planSeedRecords) {
        const record = await prisma.subscriptionPlan.upsert({
            where: { slug: plan.slug },
            update: { ...plan },
            create: { ...plan },
        })
        planByName.set(plan.planName, record)
    }

    const menuByCode = new Map<string, { id: string }>()
    for (const menu of menuCatalogSeed) {
        const record = await prisma.featureMenu.upsert({
            where: { code: menu.code }, update: { ...menu }, create: { ...menu },
        })
        menuByCode.set(menu.code, record)
    }

    const permissionByCode = new Map<string, { id: string }>()
    for (const permission of permissionCatalogSeed) {
        const record = await prisma.featurePermission.upsert({
            where: { code: permission.code }, update: { ...permission }, create: { ...permission },
        })
        permissionByCode.set(permission.code, record)
    }

    // Carry a row for every menu and permission on every plan, with isEnabled
    // reflecting the tier. That is the spec's point: re-enabling a feature is a
    // flag flip rather than a row insert.
    let menuMappings = 0
    let permissionMappings = 0
    for (const plan of planSeedRecords) {
        const planRecord = planByName.get(plan.planName)!

        for (const code of allMenuCodes) {
            const isEnabled = planMenuMatrix[plan.planName].includes(code)
            await prisma.subscriptionPlanMenu.upsert({
                where: {
                    subscriptionPlanId_menuId: {
                        subscriptionPlanId: planRecord.id,
                        menuId: menuByCode.get(code)!.id,
                    },
                },
                update: { isEnabled },
                create: { subscriptionPlanId: planRecord.id, menuId: menuByCode.get(code)!.id, isEnabled },
            })
            menuMappings += 1
        }

        for (const code of allPermissionCodes) {
            const isEnabled = planPermissionMatrix[plan.planName].includes(code)
            await prisma.subscriptionPlanPermission.upsert({
                where: {
                    subscriptionPlanId_permissionId: {
                        subscriptionPlanId: planRecord.id,
                        permissionId: permissionByCode.get(code)!.id,
                    },
                },
                update: { isEnabled },
                create: { subscriptionPlanId: planRecord.id, permissionId: permissionByCode.get(code)!.id, isEnabled },
            })
            permissionMappings += 1
        }
    }
    console.log(`   ✓ ${planSeedRecords.length} plans · ${menuCatalogSeed.length} menus · ${permissionCatalogSeed.length} permissions`)
    console.log(`   ✓ ${menuMappings} plan-menu · ${permissionMappings} plan-permission rows\n`)

    // ── 2b. Admin roles and menus ─────────────────────────────────────────
    console.log('🧭  Admin roles and menus...')
    const accessMenuByCode = new Map<string, { id: string }>()
    for (const menu of adminMenuSeed) {
        // update omits `scope`/`isVisible` so an admin's edits survive a reseed.
        const record = await prisma.accessMenu.upsert({
            where: { code: menu.code },
            update: { label: menu.label, routePattern: menu.routePattern, sortOrder: menu.sortOrder },
            create: { ...menu, scope: 'SYSTEM_ADMIN' },
        })
        accessMenuByCode.set(menu.code, record)
    }
    for (const role of adminRoleSeed) {
        const record = await prisma.accessRole.upsert({
            where: { code: role.code },
            update: { isSystem: role.isSystem },
            create: { code: role.code, name: role.name, description: role.description, isSystem: role.isSystem, scope: 'SYSTEM_ADMIN' },
        })
        const codes = role.menus === 'ALL' ? adminMenuSeed.map((m) => m.code) : role.menus
        await prisma.accessRoleMenu.createMany({
            data: codes.map((c) => ({ roleId: record.id, menuId: accessMenuByCode.get(c)!.id })),
            skipDuplicates: true,
        })
    }
    console.log(`   ✓ ${adminMenuSeed.length} menus · ${adminRoleSeed.length} roles\n`)

    // ── 3. Platform add-on catalog ────────────────────────────────────────
    console.log('⚡  Platform add-on catalog...')
    const [electricity, water, wifi, parking] = await Promise.all([
        prisma.unitAddonCatalog.create({ data: { name: 'Electricity', category: 'utility', billingType: 'METERED', billingFrequency: 'MONTHLY', unitOfMeasure: 'kWh', defaultRate: 11.5 } }),
        prisma.unitAddonCatalog.create({ data: { name: 'Water', category: 'utility', billingType: 'METERED', billingFrequency: 'MONTHLY', unitOfMeasure: 'cubic_meter', defaultRate: 42 } }),
        prisma.unitAddonCatalog.create({ data: { name: 'WiFi', category: 'internet', billingType: 'FLAT_FEE', billingFrequency: 'MONTHLY', defaultRate: 500 } }),
        prisma.unitAddonCatalog.create({ data: { name: 'Parking Slot', category: 'parking', billingType: 'FLAT_FEE', billingFrequency: 'MONTHLY', defaultRate: 1500 } }),
    ])
    console.log('   ✓ Electricity · Water · WiFi · Parking (platform-wide)\n')

    // ── 4. Users ──────────────────────────────────────────────────────────
    console.log('👤  Users...')
    const HASH = await bcrypt.hash('password', 12)

    const admin = await prisma.user.create({
        data: {
            email: 'admin@renthub.com', password: HASH,
            firstName: 'System', lastName: 'Admin',
            role: 'ADMIN', userType: 'SYSTEM_ADMIN', isEmailVerified: true,
        },
    })
    const landlord1 = await prisma.user.create({
        data: {
            email: 'landlord1@renthub.com', password: HASH,
            firstName: 'Juan', lastName: 'dela Cruz',
            userType: 'LANDLORD', phone: '09171234567', isEmailVerified: true,
        },
    })
    const landlord2 = await prisma.user.create({
        data: {
            email: 'landlord2@renthub.com', password: HASH,
            firstName: 'Maria', lastName: 'Santos',
            userType: 'LANDLORD', phone: '09181234567', isEmailVerified: true,
        },
    })
    const landlord3 = await prisma.user.create({
        data: {
            email: 'landlord3@renthub.com', password: HASH,
            firstName: 'Carlos', lastName: 'Lim',
            userType: 'LANDLORD', phone: '09172223333', isEmailVerified: true,
        },
    })
    const staffUser = await prisma.user.create({
        data: {
            email: 'staff@renthub.com', password: HASH,
            firstName: 'Pedro', lastName: 'Reyes',
            userType: 'LANDLORD', phone: '09191234567', isEmailVerified: true,
        },
    })
    const tenantUser1 = await prisma.user.create({
        data: {
            email: 'tenant1@renthub.com', password: HASH,
            firstName: 'Ana', lastName: 'Garcia',
            userType: 'TENANT', phone: '09201234567', isEmailVerified: true,
        },
    })
    const tenantUser2 = await prisma.user.create({
        data: {
            email: 'tenant2@renthub.com', password: HASH,
            firstName: 'Jose', lastName: 'Mendoza',
            userType: 'TENANT', phone: '09211234567', isEmailVerified: true,
        },
    })
    console.log('   ✓ 1 system admin · 4 landlord-side · 2 tenant portal users\n')

    // ── 5. Organizations, members, subscriptions ──────────────────────────
    console.log('🏢  Organizations...')
    const pg1 = await prisma.propertyGroup.create({
        data: {
            groupName: 'dela Cruz Properties', createdBy: landlord1.id,
            defaultBillingDay: 1, defaultGraceDays: 3, defaultBillingCutoffDays: 3,
        },
    })
    const pg2 = await prisma.propertyGroup.create({
        data: {
            groupName: 'Santos Residences', createdBy: landlord2.id,
            defaultBillingDay: 5, defaultGraceDays: 5, defaultBillingCutoffDays: 2,
        },
    })
    const pg3 = await prisma.propertyGroup.create({
        data: {
            groupName: 'Lim Property Holdings', createdBy: landlord3.id,
            defaultBillingDay: 15, defaultGraceDays: 3, defaultBillingCutoffDays: 3,
        },
    })

    await prisma.propertyGroupMember.createMany({
        data: [
            { propertyGroupId: pg1.id, userId: landlord1.id, roleId: roleOwner.id, acceptedAt: day('2026-01-15') },
            { propertyGroupId: pg1.id, userId: staffUser.id, roleId: roleAdmin.id, acceptedAt: day('2026-02-01') },
            { propertyGroupId: pg2.id, userId: landlord2.id, roleId: roleOwner.id, acceptedAt: day('2026-01-20') },
            { propertyGroupId: pg3.id, userId: landlord3.id, roleId: roleOwner.id, acceptedAt: day('2026-03-01') },
            // A pending invite: acceptedAt is null, so OrgScopeGuard rejects it.
            { propertyGroupId: pg3.id, userId: staffUser.id, roleId: roleStaff.id, invitedAt: day('2026-08-20') },
        ],
    })

    // An org-owned add-on alongside the platform ones. A propertyGroupId here
    // is what separates "this landlord's own" from the shared catalog: only
    // these are editable from the landlord's Add-ons screen.
    await prisma.unitAddonCatalog.create({
        data: {
            propertyGroupId: pg1.id, name: 'Laundry', category: 'laundry',
            billingType: 'METERED', billingFrequency: 'MONTHLY',
            unitOfMeasure: 'load', defaultRate: 80,
        },
    })

    const periodStart = day('2026-09-01')
    const periodEnd = day('2026-10-01')

    const sub1 = await prisma.subscription.create({
        data: {
            propertyGroupId: pg1.id, subscriptionPlanId: planByName.get('Pro')!.id,
            status: 'ACTIVE', provisioningMode: 'SELF_SERVE',
            currentPeriodStart: periodStart, currentPeriodEnd: periodEnd,
        },
    })
    // Admin-assigned: a first-class path, not a workaround. No gateway ids.
    const sub2 = await prisma.subscription.create({
        data: {
            propertyGroupId: pg2.id, subscriptionPlanId: planByName.get('Basic')!.id,
            status: 'ACTIVE', provisioningMode: 'ADMIN_ASSIGNED',
            currentPeriodStart: periodStart, currentPeriodEnd: periodEnd,
        },
    })
    // In dunning, so the admin queue and retry schedule have something real.
    const sub3 = await prisma.subscription.create({
        data: {
            propertyGroupId: pg3.id, subscriptionPlanId: planByName.get('Business')!.id,
            status: 'PAST_DUE', provisioningMode: 'SELF_SERVE',
            currentPeriodStart: day('2026-08-15'), currentPeriodEnd: day('2026-09-15'),
        },
    })

    await prisma.subscriptionEvent.createMany({
        data: [
            { subscriptionId: sub1.id, eventType: 'CREATED', toPlanId: planByName.get('Free')!.id, effectiveAt: day('2026-01-15'), actorUserId: landlord1.id },
            { subscriptionId: sub1.id, eventType: 'PLAN_CHANGED', fromPlanId: planByName.get('Free')!.id, toPlanId: planByName.get('Pro')!.id, effectiveAt: day('2026-04-01'), prorationAmount: 640, actorUserId: landlord1.id },
            { subscriptionId: sub2.id, eventType: 'CREATED', toPlanId: planByName.get('Basic')!.id, effectiveAt: day('2026-01-20'), actorUserId: admin.id },
            { subscriptionId: sub3.id, eventType: 'CREATED', toPlanId: planByName.get('Business')!.id, effectiveAt: day('2026-03-01'), actorUserId: landlord3.id },
            { subscriptionId: sub3.id, eventType: 'PAYMENT_FAILED', effectiveAt: day('2026-09-15'), metadata: { failureReason: 'card_declined' } },
        ],
    })

    await prisma.subscriptionInvoice.createMany({
        data: [
            { subscriptionId: sub1.id, propertyGroupId: pg1.id, invoiceNumber: 'PLT-2026-0001', periodStart, periodEnd, issuedAt: periodStart, dueAt: day('2026-09-08'), subtotal: 999, total: 999, amountPaid: 999, status: 'PAID' },
            { subscriptionId: sub3.id, propertyGroupId: pg3.id, invoiceNumber: 'PLT-2026-0002', periodStart: day('2026-08-15'), periodEnd: day('2026-09-15'), issuedAt: day('2026-08-15'), dueAt: day('2026-08-22'), subtotal: 1799, total: 1799, amountPaid: 0, status: 'OVERDUE', attemptCount: 2, lastAttemptAt: day('2026-08-25'), nextRetryAt: day('2026-09-01') },
        ],
    })
    console.log('   ✓ 3 orgs · 5 memberships (1 pending) · 3 subscriptions · 5 events · 2 platform invoices\n')

    // ── 6. Properties, units, bed slots ───────────────────────────────────
    console.log('🏠  Properties, units and bed slots...')
    const prop1 = await prisma.property.create({
        data: {
            propertyGroupId: pg1.id, propertyType: 'BOARDING_HOUSE',
            propertyName: 'DC Pension House',
            addressLine: '123 Rizal Street, Brgy. Silangan',
            city: 'Quezon City', province: 'Metro Manila', postalCode: '1100',
            latitude: 14.676, longitude: 121.0437, isListedPublicly: true,
            metadata: { amenities: ['WiFi', 'CCTV', 'Laundry Area'], floors: 2 },
        },
    })
    const prop2 = await prisma.property.create({
        data: {
            propertyGroupId: pg1.id, propertyType: 'APARTMENT_BUILDING',
            propertyName: 'dela Cruz Apartments',
            addressLine: '456 Mabini Avenue, Brgy. Batasan',
            city: 'Quezon City', province: 'Metro Manila', postalCode: '1126',
            metadata: { amenities: ['Parking', 'Security Guard', 'Elevator'], floors: 4 },
        },
    })
    const prop3 = await prisma.property.create({
        data: {
            propertyGroupId: pg2.id, propertyType: 'BOARDING_HOUSE',
            propertyName: 'Santos Boarding House',
            addressLine: '789 Luna Street, Brgy. Payatas',
            city: 'Quezon City', province: 'Metro Manila', postalCode: '1119',
            isListedPublicly: true,
            metadata: { amenities: ['WiFi', 'Water Refilling'], floors: 2 },
        },
    })

    // A slotted dorm — the case v2.1 could not express, where SHARED_ROOM and
    // DORM units were declared shareable but only one lease could exist.
    const dorm = await prisma.unit.create({
        data: {
            propertyId: prop1.id, propertyGroupId: pg1.id,
            unitType: 'DORM', unitName: 'Dorm A', monthlyRent: 3500,
            floorNumber: 2, maxOccupants: 4,
            occupancyMode: 'SLOTTED', capacity: 4, status: 'PARTIALLY_OCCUPIED',
            isListedPublicly: true,
            metadata: { furnished: true, sqm: 28, air_conditioned: false, beds: 4 },
        },
    })
    const slotSeeds = [
        { slotLabel: 'Bed 1 (lower, window)', monthlyRent: 3800, status: 'OCCUPIED' as const },
        { slotLabel: 'Bed 2 (upper, window)', monthlyRent: 3500, status: 'OCCUPIED' as const },
        { slotLabel: 'Bed 3 (lower, corner)', monthlyRent: 3300, status: 'AVAILABLE' as const },
        { slotLabel: 'Bed 4 (upper, corner)', monthlyRent: 3300, status: 'AVAILABLE' as const },
    ]
    const slots: UnitSlot[] = []
    for (const slot of slotSeeds) {
        slots.push(
            await prisma.unitSlot.create({
                data: {
                    unitId: dorm.id, propertyGroupId: pg1.id, ...slot,
                    isListedPublicly: slot.status === 'AVAILABLE',
                },
            }),
        )
    }

    const whole101 = await prisma.unit.create({
        data: {
            propertyId: prop2.id, propertyGroupId: pg1.id,
            unitType: 'STUDIO', unitName: '101', monthlyRent: 12000,
            floorNumber: 1, maxOccupants: 2,
            occupancyMode: 'WHOLE', capacity: 1, status: 'OCCUPIED', isFeatured: true,
            metadata: { furnished: true, sqm: 24, air_conditioned: true, parking: false },
        },
    })
    const whole102 = await prisma.unit.create({
        data: {
            propertyId: prop2.id, propertyGroupId: pg1.id,
            unitType: 'STUDIO', unitName: '102', monthlyRent: 12500,
            floorNumber: 1, maxOccupants: 2,
            occupancyMode: 'WHOLE', capacity: 1, status: 'RESERVED',
            metadata: { furnished: true, sqm: 26, air_conditioned: true },
        },
    })
    const whole201 = await prisma.unit.create({
        data: {
            propertyId: prop2.id, propertyGroupId: pg1.id,
            unitType: 'BEDROOM', unitName: '201', monthlyRent: 9500,
            floorNumber: 2, maxOccupants: 2,
            occupancyMode: 'WHOLE', capacity: 1, status: 'AVAILABLE',
            isListedPublicly: true,
            metadata: { furnished: false, sqm: 20, air_conditioned: false },
        },
    })
    const whole202 = await prisma.unit.create({
        data: {
            propertyId: prop2.id, propertyGroupId: pg1.id,
            unitType: 'BEDROOM', unitName: '202', monthlyRent: 9500,
            floorNumber: 2, maxOccupants: 2,
            occupancyMode: 'WHOLE', capacity: 1, status: 'MAINTENANCE',
            metadata: { furnished: false, sqm: 20, air_conditioned: false },
        },
    })
    const santosRoom = await prisma.unit.create({
        data: {
            propertyId: prop3.id, propertyGroupId: pg2.id,
            unitType: 'SHARED_ROOM', unitName: 'Room 1', monthlyRent: 4000,
            floorNumber: 1, maxOccupants: 2,
            occupancyMode: 'SLOTTED', capacity: 2, status: 'AVAILABLE',
            isListedPublicly: true,
        },
    })
    const santosSlots: UnitSlot[] = []
    for (const slotLabel of ['Bed A', 'Bed B']) {
        santosSlots.push(
            await prisma.unitSlot.create({
                data: { unitId: santosRoom.id, propertyGroupId: pg2.id, slotLabel, isListedPublicly: true },
            }),
        )
    }
    console.log('   ✓ 3 properties · 6 units (2 slotted) · 6 bed slots\n')

    // ── 7. Tenants ────────────────────────────────────────────────────────
    console.log('👥  Tenants...')
    const tenantAna = await prisma.tenant.create({
        data: {
            propertyGroupId: pg1.id, userId: tenantUser1.id,
            firstName: 'Ana', lastName: 'Garcia', phone: '09201234567', email: 'tenant1@renthub.com',
            status: 'ACTIVE',
            emergencyContact: { name: 'Rosa Garcia', relationship: 'Mother', phone: '09209876543' },
        },
    })
    const tenantJose = await prisma.tenant.create({
        data: {
            propertyGroupId: pg1.id, userId: tenantUser2.id,
            firstName: 'Jose', lastName: 'Mendoza', phone: '09211234567', email: 'tenant2@renthub.com',
            status: 'ACTIVE',
            emergencyContact: { name: 'Elena Mendoza', relationship: 'Sister', phone: '09219876543' },
        },
    })
    const tenantMiguel = await prisma.tenant.create({
        data: {
            propertyGroupId: pg1.id,
            firstName: 'Miguel', lastName: 'Torres', phone: '09221234567', email: 'miguel.torres@example.com',
            status: 'ACTIVE',
            internalNotes: 'Pays reliably but always two days late. Never expose this to the portal.',
        },
    })
    const tenantLuz = await prisma.tenant.create({
        data: {
            propertyGroupId: pg1.id,
            firstName: 'Luz', lastName: 'Bautista', phone: '09231234567', email: 'luz.bautista@example.com',
            status: 'MOVED_OUT',
            internalNotes: 'Moved out at end of term. Deposit settled in full.',
        },
    })
    // A tenant with no lease at all. Under v2.1 this row was invisible to its
    // own organization, because org membership was derived through leases.
    const tenantProspect = await prisma.tenant.create({
        data: {
            propertyGroupId: pg1.id,
            firstName: 'Nina', lastName: 'Villanueva', phone: '09241234567', email: 'nina.v@example.com',
            status: 'PROSPECT',
        },
    })
    // The same email and phone in a different org — now permitted, because
    // tenant uniqueness is scoped per organization rather than global.
    const tenantSantos = await prisma.tenant.create({
        data: {
            propertyGroupId: pg2.id,
            firstName: 'Ana', lastName: 'Garcia', phone: '09201234567', email: 'tenant1@renthub.com',
            status: 'ACTIVE',
        },
    })
    console.log('   ✓ 6 tenants (1 with no lease, 1 sharing an email across orgs)\n')

    // ── 8. Leases — all seven states ──────────────────────────────────────
    console.log('📋  Leases...')

    // ACTIVE, whole unit, mid-term, with a rent increase in its history.
    const leaseAna = await prisma.lease.create({
        data: {
            propertyGroupId: pg1.id, propertyId: prop2.id, tenantId: tenantAna.id, unitId: whole101.id,
            leaseNumber: 'LSE-2026-0001', status: 'ACTIVE', leaseType: 'MONTHLY',
            startDate: day('2026-03-01'), endDate: day('2027-02-28'), moveInDate: day('2026-03-01'),
            billingDay: 1, billingCutoffDays: 3, gracePeriodDays: 3, prorationMethod: 'DAILY',
            rentAmount: 11500, securityDeposit: 12000, advanceMonths: 1,
            lateFeeType: 'PERCENT', lateFeeValue: 2,
        },
    })
    await prisma.leaseRentSchedule.createMany({
        data: [
            { leaseId: leaseAna.id, propertyGroupId: pg1.id, rentAmount: 11500, effectiveFrom: day('2026-03-01'), effectiveUntil: day('2026-08-31'), reason: 'Opening rent', changedBy: landlord1.id },
            { leaseId: leaseAna.id, propertyGroupId: pg1.id, rentAmount: 12000, effectiveFrom: day('2026-09-01'), reason: 'Annual escalation', changedBy: landlord1.id },
        ],
    })

    // ACTIVE on a bed slot — billed per bed, not per room.
    const leaseJose = await prisma.lease.create({
        data: {
            propertyGroupId: pg1.id, propertyId: prop1.id, tenantId: tenantJose.id,
            unitId: dorm.id, unitSlotId: slots[0].id,
            leaseNumber: 'LSE-2026-0002', status: 'ACTIVE', leaseType: 'MONTHLY',
            startDate: day('2026-06-01'), endDate: day('2027-05-31'), moveInDate: day('2026-06-01'),
            billingDay: 1, gracePeriodDays: 3,
            rentAmount: 3800, securityDeposit: 3800, advanceMonths: 1,
            lateFeeType: 'FLAT', lateFeeValue: 200,
        },
    })
    await prisma.leaseRentSchedule.create({
        data: { leaseId: leaseJose.id, propertyGroupId: pg1.id, rentAmount: 3800, effectiveFrom: day('2026-06-01'), reason: 'Opening rent', changedBy: landlord1.id },
    })

    // ACTIVE on the second bed of the same room — beds are independent.
    const leaseMiguel = await prisma.lease.create({
        data: {
            propertyGroupId: pg1.id, propertyId: prop1.id, tenantId: tenantMiguel.id,
            unitId: dorm.id, unitSlotId: slots[1].id,
            leaseNumber: 'LSE-2026-0003', status: 'ACTIVE', leaseType: 'MONTHLY',
            startDate: day('2026-07-15'), endDate: day('2027-07-14'), moveInDate: day('2026-07-15'),
            billingDay: 15, gracePeriodDays: 3,
            rentAmount: 3500, securityDeposit: 3500, advanceMonths: 1,
        },
    })
    await prisma.leaseRentSchedule.create({
        data: { leaseId: leaseMiguel.id, propertyGroupId: pg1.id, rentAmount: 3500, effectiveFrom: day('2026-07-15'), reason: 'Opening rent', changedBy: landlord1.id },
    })

    // DRAFT — editable, reserves nothing, bills nothing.
    await prisma.lease.create({
        data: {
            propertyGroupId: pg1.id, propertyId: prop1.id, tenantId: tenantProspect.id,
            unitId: dorm.id, unitSlotId: slots[2].id,
            leaseNumber: 'LSE-2026-0004', status: 'DRAFT', leaseType: 'MONTHLY',
            startDate: day('2026-10-01'), endDate: day('2027-09-30'), moveInDate: day('2026-10-01'),
            billingDay: 1, rentAmount: 3300, securityDeposit: 3300, advanceMonths: 1,
        },
    })

    // PENDING_MOVE_IN — signed now for a move-in next month. The slot is
    // reserved and the deposit invoice is issued, but no rent accrues yet.
    const leasePending = await prisma.lease.create({
        data: {
            propertyGroupId: pg1.id, propertyId: prop2.id, tenantId: tenantProspect.id,
            unitId: whole102.id,
            leaseNumber: 'LSE-2026-0005', status: 'PENDING_MOVE_IN', leaseType: 'FIXED',
            startDate: day('2026-10-01'), endDate: day('2027-09-30'), moveInDate: day('2026-10-01'),
            billingDay: 1, rentAmount: 12500, securityDeposit: 12500, advanceMonths: 1,
        },
    })

    // CLOSED — accounting finished, deposit ledger resolved to exactly zero.
    const leaseClosed = await prisma.lease.create({
        data: {
            propertyGroupId: pg1.id, propertyId: prop2.id, tenantId: tenantLuz.id, unitId: whole201.id,
            leaseNumber: 'LSE-2024-0031', status: 'CLOSED', leaseType: 'FIXED',
            startDate: day('2024-08-01'), endDate: day('2025-07-31'),
            moveInDate: day('2024-08-01'), moveOutDate: day('2025-07-31'),
            billingDay: 1, rentAmount: 8500, securityDeposit: 8500, advanceMonths: 1,
        },
    })

    // EXPIRED — the state v2.1 could never reach, so leases billed forever and
    // units were never freed. Deposit settlement is still open on this one, so
    // close must reject it at 422. Also the successor of the closed lease,
    // which is what preserves tenure and deposit continuity across a renewal.
    const leaseExpired = await prisma.lease.create({
        data: {
            propertyGroupId: pg1.id, propertyId: prop2.id, tenantId: tenantLuz.id, unitId: whole201.id,
            leaseNumber: 'LSE-2025-0009', status: 'EXPIRED', leaseType: 'FIXED',
            startDate: day('2025-08-01'), endDate: day('2026-07-31'),
            moveInDate: day('2025-08-01'), moveOutDate: day('2026-07-31'),
            billingDay: 1, rentAmount: 9000, securityDeposit: 9000, advanceMonths: 1,
            renewedFromLeaseId: leaseClosed.id,
        },
    })

    // TERMINATED — ended early, with a reason and an early-termination fee.
    const leaseTerminated = await prisma.lease.create({
        data: {
            propertyGroupId: pg1.id, propertyId: prop2.id, tenantId: tenantLuz.id, unitId: whole202.id,
            leaseNumber: 'LSE-2026-0006', status: 'TERMINATED', leaseType: 'FIXED',
            startDate: day('2026-02-01'), endDate: day('2027-01-31'),
            moveInDate: day('2026-02-01'), moveOutDate: day('2026-06-15'),
            billingDay: 1, rentAmount: 9500, securityDeposit: 9500, advanceMonths: 1,
            terminationReason: 'TENANT_NOTICE', terminatedAt: day('2026-06-15'), terminationFee: 4750,
        },
    })

    // CANCELLED — abandoned before move-in, slot released.
    await prisma.lease.create({
        data: {
            propertyGroupId: pg1.id, propertyId: prop1.id, tenantId: tenantProspect.id,
            unitId: dorm.id, unitSlotId: slots[3].id,
            leaseNumber: 'LSE-2026-0007', status: 'CANCELLED', leaseType: 'MONTHLY',
            startDate: day('2026-08-01'), endDate: day('2027-07-31'), moveInDate: day('2026-08-01'),
            billingDay: 1, rentAmount: 3300, securityDeposit: 3300, advanceMonths: 1,
        },
    })
    console.log('   ✓ 9 leases covering all 7 states, incl. a renewal chain and two beds in one room\n')

    // ── 9. Lease documents ────────────────────────────────────────────────
    await prisma.leaseDocument.createMany({
        data: [
            { leaseId: leaseAna.id, propertyGroupId: pg1.id, documentType: 'LEASE_AGREEMENT', fileUrl: 's3://renthub-dev/leases/LSE-2026-0001/agreement.pdf', fileName: 'agreement.pdf', mimeType: 'application/pdf', sizeBytes: 184_320, isTenantVisible: true, uploadedBy: landlord1.id },
            { leaseId: leaseAna.id, propertyGroupId: pg1.id, documentType: 'ID_PROOF', fileUrl: 's3://renthub-dev/leases/LSE-2026-0001/id.jpg', fileName: 'id.jpg', mimeType: 'image/jpeg', sizeBytes: 92_160, isTenantVisible: false, uploadedBy: landlord1.id },
            { leaseId: leaseJose.id, propertyGroupId: pg1.id, documentType: 'LEASE_AGREEMENT', fileUrl: 's3://renthub-dev/leases/LSE-2026-0002/agreement.pdf', fileName: 'agreement.pdf', mimeType: 'application/pdf', sizeBytes: 176_128, isTenantVisible: true, uploadedBy: landlord1.id },
        ],
    })

    // ── 10. Add-on assignments and meter readings ─────────────────────────
    console.log('⚡  Add-on assignments and meter readings...')
    const anaElectricity = await prisma.unitAddon.create({
        data: {
            unitId: whole101.id, addonCatalogId: electricity.id, propertyGroupId: pg1.id,
            rate: 11.5, meterNumber: 'MER-101-E', costSplitMode: 'WHOLE_UNIT',
            effectiveFrom: day('2026-03-01'),
        },
    })
    const anaWater = await prisma.unitAddon.create({
        data: {
            unitId: whole101.id, addonCatalogId: water.id, propertyGroupId: pg1.id,
            rate: 42, meterNumber: 'MER-101-W', costSplitMode: 'WHOLE_UNIT',
            effectiveFrom: day('2026-03-01'),
        },
    })
    await prisma.unitAddon.create({
        data: {
            unitId: whole101.id, addonCatalogId: wifi.id, propertyGroupId: pg1.id,
            rate: 500, costSplitMode: 'WHOLE_UNIT', effectiveFrom: day('2026-03-01'),
        },
    })
    // One shared dorm meter, split across occupied beds. Without a split mode a
    // slotted unit cannot bill utilities at all.
    const dormElectricity = await prisma.unitAddon.create({
        data: {
            unitId: dorm.id, addonCatalogId: electricity.id, propertyGroupId: pg1.id,
            rate: 11.5, meterNumber: 'MER-DORMA-E', costSplitMode: 'PER_OCCUPIED_SLOT',
            effectiveFrom: day('2026-06-01'),
        },
    })
    // A per-bed amenity, included at no charge.
    await prisma.unitAddon.create({
        data: {
            unitId: dorm.id, unitSlotId: slots[0].id, addonCatalogId: parking.id,
            propertyGroupId: pg1.id, isIncluded: true, rate: 0,
            costSplitMode: 'WHOLE_UNIT', effectiveFrom: day('2026-06-01'),
            notes: 'Motorcycle slot included with Bed 1',
        },
    })

    // Meters, and a fixed-rate account per utility. autoFinalize is off so the
    // demo shows the review step before anything reaches an invoice.
    const meterFor = async (unit: { id: string; propertyId: string }, catalogId: string, label: string, serialNumber: string) =>
        prisma.meter.create({
            data: { propertyGroupId: pg1.id, propertyId: unit.propertyId, unitId: unit.id, addonCatalogId: catalogId, kind: 'SUBMETER', label, serialNumber, installedAt: day('2026-03-01') },
        })
    const meter101E = await meterFor(whole101, electricity.id, '101 electric', 'MER-101-E')
    const meter101W = await meterFor(whole101, water.id, '101 water', 'MER-101-W')
    const meterDormE = await meterFor(dorm, electricity.id, 'Dorm A electric', 'MER-DORMA-E')
    for (const [catalog, name, rate, unit] of [
        [electricity, 'Electricity', 11.5, whole101],
        [water, 'Water', 42, whole101],
        [electricity, 'Dorm electricity', 11.5, dorm],
    ] as const) {
        const account = await prisma.utilityAccount.create({
            data: { propertyGroupId: pg1.id, propertyId: unit.propertyId, addonCatalogId: catalog.id, name, tariffRate: rate, autoFinalize: false },
        })
        await prisma.utilityAccountMember.create({
            data: { propertyGroupId: pg1.id, accountId: account.id, unitId: unit.id, effectiveFrom: day('2026-03-01') },
        })
    }

    const readingJulyElectric = await prisma.utilityReading.create({
        data: { unitAddonId: anaElectricity.id, meterId: meter101E.id, propertyGroupId: pg1.id, readingDate: day('2026-07-31'), previousReading: 820, currentReading: 962, ratePerUnit: 11.5, readBy: staffUser.id },
    })
    const readingAugElectric = await prisma.utilityReading.create({
        data: { unitAddonId: anaElectricity.id, meterId: meter101E.id, propertyGroupId: pg1.id, readingDate: day('2026-08-31'), previousReading: 962, currentReading: 1104, ratePerUnit: 11.5, readBy: staffUser.id },
    })
    const readingAugWater = await prisma.utilityReading.create({
        data: { unitAddonId: anaWater.id, meterId: meter101W.id, propertyGroupId: pg1.id, readingDate: day('2026-08-31'), previousReading: 41, currentReading: 48, ratePerUnit: 42, readBy: staffUser.id },
    })
    // Left unbilled on purpose: this is what the unbilled-readings worklist is
    // meant to surface before a billing cutoff passes.
    await prisma.utilityReading.create({
        data: { unitAddonId: dormElectricity.id, meterId: meterDormE.id, propertyGroupId: pg1.id, readingDate: day('2026-08-31'), previousReading: 300, currentReading: 512, ratePerUnit: 11.5, readBy: staffUser.id },
    })
    console.log('   ✓ 5 add-on assignments · 3 meters · 3 utility accounts · 4 readings\n')

    // ── 11. Invoices, lines, payments, allocations ────────────────────────
    console.log('🧾  Invoices and payments...')

    // PAID: July rent, settled in full.
    const julyStart = day('2026-07-01')
    const invoiceJuly = await prisma.invoice.create({
        data: {
            leaseId: leaseAna.id, propertyGroupId: pg1.id, invoiceNumber: 'INV-2026-0001',
            periodStart: julyStart, periodEnd: endOfMonth(julyStart),
            issuedAt: julyStart, dueDate: day('2026-07-05'),
            status: 'PAID', subtotal: 13633, total: 13633, amountPaid: 13633,
            lines: {
                create: [
                    { propertyGroupId: pg1.id, lineType: 'RENT', description: 'Rent for July 2026', quantity: 1, unitRate: 11500, amount: 11500, sourceType: 'lease_rent_schedule' },
                    { propertyGroupId: pg1.id, lineType: 'ADDON_METERED', description: 'Electricity 142 kWh @ ₱11.50', quantity: 142, unitRate: 11.5, amount: 1633, sourceType: 'utility_reading', sourceId: readingJulyElectric.id, periodStart: day('2026-06-30'), periodEnd: day('2026-07-31') },
                    { propertyGroupId: pg1.id, lineType: 'ADDON_FLAT', description: 'WiFi — July 2026', quantity: 1, unitRate: 500, amount: 500, sourceType: 'unit_addon' },
                ],
            },
        },
    })

    // PARTIAL: August rent, half settled. One payment, one allocation.
    const augStart = day('2026-08-01')
    const invoiceAug = await prisma.invoice.create({
        data: {
            leaseId: leaseAna.id, propertyGroupId: pg1.id, invoiceNumber: 'INV-2026-0002',
            periodStart: augStart, periodEnd: endOfMonth(augStart),
            issuedAt: augStart, dueDate: day('2026-08-05'),
            status: 'PARTIAL', subtotal: 14127, total: 14127, amountPaid: 7000,
            lines: {
                create: [
                    { propertyGroupId: pg1.id, lineType: 'RENT', description: 'Rent for August 2026', quantity: 1, unitRate: 11500, amount: 11500, sourceType: 'lease_rent_schedule' },
                    { propertyGroupId: pg1.id, lineType: 'ADDON_METERED', description: 'Electricity 142 kWh @ ₱11.50', quantity: 142, unitRate: 11.5, amount: 1633, sourceType: 'utility_reading', sourceId: readingAugElectric.id },
                    { propertyGroupId: pg1.id, lineType: 'ADDON_METERED', description: 'Water 7 m³ @ ₱42.00', quantity: 7, unitRate: 42, amount: 294, sourceType: 'utility_reading', sourceId: readingAugWater.id },
                    { propertyGroupId: pg1.id, lineType: 'ADDON_FLAT', description: 'WiFi — August 2026', quantity: 1, unitRate: 500, amount: 500, sourceType: 'unit_addon' },
                    { propertyGroupId: pg1.id, lineType: 'LATE_FEE', description: 'Late fee — 2% of overdue balance', quantity: 1, unitRate: 200, amount: 200, sourceType: 'lease_late_fee' },
                ],
            },
        },
    })

    // OVERDUE: September rent, past due plus grace, nothing paid.
    const sepStart = day('2026-09-01')
    await prisma.invoice.create({
        data: {
            leaseId: leaseAna.id, propertyGroupId: pg1.id, invoiceNumber: 'INV-2026-0003',
            periodStart: sepStart, periodEnd: endOfMonth(sepStart),
            issuedAt: sepStart, dueDate: day('2026-09-05'),
            status: 'OVERDUE', subtotal: 12500, total: 12500, amountPaid: 0,
            lines: {
                create: [
                    { propertyGroupId: pg1.id, lineType: 'RENT', description: 'Rent for September 2026', quantity: 1, unitRate: 12000, amount: 12000, sourceType: 'lease_rent_schedule' },
                    { propertyGroupId: pg1.id, lineType: 'ADDON_FLAT', description: 'WiFi — September 2026', quantity: 1, unitRate: 500, amount: 500, sourceType: 'unit_addon' },
                ],
            },
        },
    })

    // DRAFT: still assembling, no number assigned yet, fully editable.
    await prisma.invoice.create({
        data: {
            leaseId: leaseJose.id, propertyGroupId: pg1.id,
            periodStart: sepStart, periodEnd: endOfMonth(sepStart),
            status: 'DRAFT', subtotal: 3800, total: 3800,
            lines: {
                create: [
                    { propertyGroupId: pg1.id, lineType: 'RENT', description: 'Bed 1 rent for September 2026', quantity: 1, unitRate: 3800, amount: 3800, sourceType: 'lease_rent_schedule' },
                ],
            },
        },
    })

    // ISSUED: the deposit + advance invoice a commit produces, before any rent.
    await prisma.invoice.create({
        data: {
            leaseId: leasePending.id, propertyGroupId: pg1.id, invoiceNumber: 'INV-2026-0004',
            periodStart: day('2026-09-15'), periodEnd: day('2026-09-30'),
            issuedAt: day('2026-09-15'), dueDate: day('2026-09-22'),
            status: 'ISSUED', subtotal: 25000, total: 25000,
            lines: {
                create: [
                    { propertyGroupId: pg1.id, lineType: 'SECURITY_DEPOSIT', description: 'Security deposit — 1 month', quantity: 1, unitRate: 12500, amount: 12500 },
                    { propertyGroupId: pg1.id, lineType: 'ADVANCE_RENT', description: 'Advance rent — 1 month', quantity: 1, unitRate: 12500, amount: 12500 },
                ],
            },
        },
    })

    // A prorated first period: moved in mid-month, so only part is billed.
    const invoiceProrated = await prisma.invoice.create({
        data: {
            leaseId: leaseMiguel.id, propertyGroupId: pg1.id, invoiceNumber: 'INV-2026-0005',
            periodStart: day('2026-07-15'), periodEnd: day('2026-07-31'),
            issuedAt: day('2026-07-15'), dueDate: day('2026-07-18'),
            status: 'PAID', subtotal: 1919.35, total: 1919.35, amountPaid: 1919.35,
            lines: {
                create: [
                    { propertyGroupId: pg1.id, lineType: 'PRORATED_RENT', description: 'Rent 15–31 July 2026 (17/31 days)', quantity: 17, unitRate: 112.9032, amount: 1919.35, sourceType: 'lease_rent_schedule', periodStart: day('2026-07-15'), periodEnd: day('2026-07-31') },
                ],
            },
        },
    })

    // Payments are receipts now, and allocations decide which invoice each peso
    // settles — so a partial payment across rent and add-ons is expressible.
    const paymentJuly = await prisma.payment.create({
        data: {
            propertyGroupId: pg1.id, leaseId: leaseAna.id, amount: 13633,
            method: 'GCASH', receivedAt: day('2026-07-03'), reference: 'GC-8842013',
            status: 'CONFIRMED', recordedBy: staffUser.id, confirmedBy: staffUser.id,
        },
    })
    await prisma.paymentAllocation.create({
        data: { paymentId: paymentJuly.id, invoiceId: invoiceJuly.id, propertyGroupId: pg1.id, amount: 13633, allocatedBy: staffUser.id },
    })

    const paymentAug = await prisma.payment.create({
        data: {
            propertyGroupId: pg1.id, leaseId: leaseAna.id, amount: 7000,
            method: 'CASH', receivedAt: day('2026-08-06'), reference: 'OR-004512',
            status: 'CONFIRMED', recordedBy: staffUser.id, confirmedBy: staffUser.id,
        },
    })
    await prisma.paymentAllocation.create({
        data: { paymentId: paymentAug.id, invoiceId: invoiceAug.id, propertyGroupId: pg1.id, amount: 7000, allocatedBy: staffUser.id },
    })

    const paymentProrated = await prisma.payment.create({
        data: {
            propertyGroupId: pg1.id, leaseId: leaseMiguel.id, amount: 1919.35,
            method: 'BANK_TRANSFER', receivedAt: day('2026-07-16'), reference: 'BPI-771204',
            status: 'CONFIRMED', recordedBy: staffUser.id, confirmedBy: staffUser.id,
        },
    })
    await prisma.paymentAllocation.create({
        data: { paymentId: paymentProrated.id, invoiceId: invoiceProrated.id, propertyGroupId: pg1.id, amount: 1919.35, allocatedBy: staffUser.id },
    })

    // A tenant-uploaded proof awaiting staff review. recordedBy is null because
    // the tenant initiated it, which is what distinguishes it in the queue.
    const paymentPendingProof = await prisma.payment.create({
        data: {
            propertyGroupId: pg1.id, leaseId: leaseJose.id, amount: 3800,
            method: 'GCASH', receivedAt: day('2026-09-02'), reference: 'GC-9911002',
            status: 'PENDING_REVIEW', proofUrl: 's3://renthub-dev/payments/proof-9911002.jpg',
        },
    })
    await prisma.paymentTransaction.create({
        data: {
            paymentId: paymentPendingProof.id, propertyGroupId: pg1.id,
            transactionRef: 'pi_dev_9911002', gatewayName: 'paymongo',
            amount: 3800, status: 'PENDING', expiresAt: day('2026-09-03'),
        },
    })
    console.log('   ✓ 6 invoices (DRAFT/ISSUED/PARTIAL/PAID/OVERDUE) · 4 payments · 3 allocations · 1 proof under review\n')

    // Billed readings point at their line, so they are not allocated again.
    for (const reading of [readingJulyElectric, readingAugElectric, readingAugWater]) {
        const line = await prisma.invoiceLine.findFirstOrThrow({ where: { sourceType: 'utility_reading', sourceId: reading.id } })
        await prisma.utilityReading.update({ where: { id: reading.id }, data: { invoiceLineId: line.id } })
    }

    // ── 12. Deposit ledger and move-out inspection ────────────────────────
    console.log('🛡️   Deposit ledger and inspection...')
    await prisma.depositLedger.createMany({
        data: [
            { leaseId: leaseAna.id, propertyGroupId: pg1.id, entryType: 'COLLECTED', amount: 12000, reason: 'Security deposit collected at commit', createdBy: landlord1.id },
            { leaseId: leaseJose.id, propertyGroupId: pg1.id, entryType: 'COLLECTED', amount: 3800, reason: 'Security deposit collected at commit', createdBy: landlord1.id },
            { leaseId: leaseMiguel.id, propertyGroupId: pg1.id, entryType: 'COLLECTED', amount: 3500, reason: 'Security deposit collected at commit', createdBy: landlord1.id },
            // EXPIRED lease with 6,500 unresolved — close must reject it at 422.
            { leaseId: leaseExpired.id, propertyGroupId: pg1.id, entryType: 'COLLECTED', amount: 9000, reason: 'Security deposit collected at commit', createdBy: landlord1.id },
            { leaseId: leaseExpired.id, propertyGroupId: pg1.id, entryType: 'DEDUCTION', amount: -2500, reason: 'Repainting of bedroom wall — see move-out inspection', evidenceUrl: 's3://renthub-dev/inspections/LSE-2025-0009/wall.jpg', createdBy: landlord1.id },
            // CLOSED lease, resolved to exactly zero: 8,500 in, 1,500 deducted,
            // 7,000 refunded. This is what the close gate checks for.
            { leaseId: leaseClosed.id, propertyGroupId: pg1.id, entryType: 'COLLECTED', amount: 8500, reason: 'Security deposit collected at commit', createdBy: landlord1.id },
            { leaseId: leaseClosed.id, propertyGroupId: pg1.id, entryType: 'DEDUCTION', amount: -1500, reason: 'Cleaning and minor repairs', createdBy: landlord1.id },
            { leaseId: leaseClosed.id, propertyGroupId: pg1.id, entryType: 'REFUND', amount: -7000, reason: 'Balance refunded via bank transfer', createdBy: landlord1.id },
            // TERMINATED lease: part of the deposit paid the termination fee.
            { leaseId: leaseTerminated.id, propertyGroupId: pg1.id, entryType: 'COLLECTED', amount: 9500, reason: 'Security deposit collected at commit', createdBy: landlord1.id },
            { leaseId: leaseTerminated.id, propertyGroupId: pg1.id, entryType: 'APPLIED_TO_RENT', amount: -4750, reason: 'Applied to early-termination fee', createdBy: landlord1.id },
        ],
    })

    await prisma.moveOutInspection.create({
        data: {
            leaseId: leaseExpired.id, propertyGroupId: pg1.id,
            inspectedAt: day('2026-07-31'), inspectedBy: landlord1.id,
            items: [
                { area: 'Bedroom', condition: 'DAMAGED', damageNote: 'Wall scuffed and marked', proposedDeduction: 2500 },
                { area: 'Bathroom', condition: 'GOOD', damageNote: null, proposedDeduction: 0 },
                { area: 'Kitchen', condition: 'FAIR', damageNote: 'Worn countertop, normal wear', proposedDeduction: 0 },
            ],
            photoUrls: [
                's3://renthub-dev/inspections/LSE-2025-0009/wall.jpg',
                's3://renthub-dev/inspections/LSE-2025-0009/kitchen.jpg',
            ],
        },
    })
    console.log('   ✓ 10 ledger entries (1 lease unresolved at ₱6,500, 1 exactly zero) · 1 inspection\n')

    // ── 13. Inquiries and notifications ───────────────────────────────────
    console.log('📨  Inquiries and notifications...')
    await prisma.inquiry.create({
        data: {
            propertyGroupId: pg1.id, unitId: dorm.id, unitSlotId: slots[2].id,
            name: 'Kiko Ramos', email: 'kiko.ramos@example.com', phone: '09251234567',
            message: 'Is Bed 3 still available for October? I am a student at UP.',
            status: 'NEW', sourcePath: '/explore', utm: { source: 'facebook', campaign: 'qc-dorms' },
        },
    })
    await prisma.inquiry.create({
        data: {
            propertyGroupId: pg2.id, unitId: santosRoom.id, unitSlotId: santosSlots[0].id,
            name: 'Divina Cruz', email: 'divina@example.com',
            message: 'Do you allow pets in the shared room?',
            status: 'CONTACTED', sourcePath: '/explore/santos-room-1',
        },
    })

    await prisma.notification.createMany({
        data: [
            { userId: tenantUser1.id, propertyGroupId: pg1.id, type: 'OVERDUE_ALERT', channel: 'EMAIL', title: 'September rent is overdue', body: 'Invoice INV-2026-0003 for ₱12,500.00 is past its due date.', actionUrl: '/portal/invoices', sentAt: day('2026-09-09'), attemptCount: 1 },
            { userId: tenantUser1.id, propertyGroupId: pg1.id, type: 'PAYMENT_RECEIVED', channel: 'IN_APP', title: 'Payment received', body: '₱7,000.00 was applied to invoice INV-2026-0002.', actionUrl: '/portal/payments', readAt: day('2026-08-07'), sentAt: day('2026-08-06'), attemptCount: 1 },
            { userId: landlord1.id, propertyGroupId: pg1.id, type: 'INQUIRY_RECEIVED', channel: 'EMAIL', title: 'New inquiry for Dorm A, Bed 3', body: 'Kiko Ramos asked about availability for October.', actionUrl: `/${pg1.id}/inquiries`, sentAt: day('2026-09-01'), attemptCount: 1 },
            // A failed send that must stay visible and retriable, not swallowed.
            { userId: tenantUser2.id, propertyGroupId: pg1.id, type: 'INVOICE_ISSUED', channel: 'SMS', title: 'Invoice issued', body: 'Your September bed rent is ready.', failedAt: day('2026-09-01'), attemptCount: 3, lastError: 'Semaphore: insufficient credits' },
            { userId: landlord3.id, propertyGroupId: pg3.id, type: 'SUBSCRIPTION_PAST_DUE', channel: 'EMAIL', title: 'Subscription payment failed', body: 'We could not charge your card for the Business plan. We will retry.', actionUrl: `/${pg3.id}/subscription`, sentAt: day('2026-09-15'), attemptCount: 1 },
        ],
    })
    console.log('   ✓ 2 inquiries · 5 notifications (1 failed, retriable)\n')

    // ── Summary ───────────────────────────────────────────────────────────
    const [users, orgs, properties, units, unitSlots, tenants, leases, invoices, lines, payments, allocations, deposits, readings] =
        await Promise.all([
            prisma.user.count(), prisma.propertyGroup.count(), prisma.property.count(),
            prisma.unit.count(), prisma.unitSlot.count(), prisma.tenant.count(),
            prisma.lease.count(), prisma.invoice.count(), prisma.invoiceLine.count(),
            prisma.payment.count(), prisma.paymentAllocation.count(),
            prisma.depositLedger.count(), prisma.utilityReading.count(),
        ])

    console.log('✅  Seed complete\n')
    console.log(`    users ${users} · orgs ${orgs} · properties ${properties} · units ${units} · slots ${unitSlots}`)
    console.log(`    tenants ${tenants} · leases ${leases} · invoices ${invoices} (${lines} lines)`)
    console.log(`    payments ${payments} · allocations ${allocations} · deposit entries ${deposits} · readings ${readings}\n`)
    console.log('    Sign in with any of these — password: password')
    console.log('      admin@renthub.com      SYSTEM_ADMIN  → /dashboard')
    console.log('      landlord1@renthub.com  LANDLORD      → /{pgId}/overview   (Pro · 2 properties · 1 overdue invoice)')
    console.log('      landlord2@renthub.com  LANDLORD      → Basic, admin-assigned')
    console.log('      landlord3@renthub.com  LANDLORD      → subscription PAST_DUE')
    console.log('      staff@renthub.com      LANDLORD      → org ADMIN at dela Cruz, pending invite at Lim')
    console.log('      tenant1@renthub.com    TENANT        → /portal\n')
}

main()
    .catch((error) => {
        console.error('\n❌  Seeding failed\n', error)
        process.exit(1)
    })
    .finally(async () => {
        await prisma.$disconnect()
        await pool.end()
    })
