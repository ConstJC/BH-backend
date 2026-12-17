import type { Prisma, PrismaClient } from '../src/generated/prisma/client'

/**
 * Rows the application cannot work without: org roles, plans and what each
 * plan unlocks, admin menus and roles, and the platform add-on catalog.
 * Contains no users and no demo data, and deletes nothing.
 *
 * `overwrite` resets existing rows to the values here (development seed). Left
 * false, rows that already exist are kept as they are, so edits made in the
 * admin screens survive a re-run.
 */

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

export async function seedReferenceData(
    prisma: PrismaClient,
    { overwrite = false }: { overwrite?: boolean } = {},
) {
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
            update: overwrite ? { ...plan } : {},
            create: { ...plan },
        })
        planByName.set(plan.planName, record)
    }

    const menuByCode = new Map<string, { id: string }>()
    for (const menu of menuCatalogSeed) {
        const record = await prisma.featureMenu.upsert({
            where: { code: menu.code }, update: overwrite ? { ...menu } : {}, create: { ...menu },
        })
        menuByCode.set(menu.code, record)
    }

    const permissionByCode = new Map<string, { id: string }>()
    for (const permission of permissionCatalogSeed) {
        const record = await prisma.featurePermission.upsert({
            where: { code: permission.code }, update: overwrite ? { ...permission } : {}, create: { ...permission },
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
                update: overwrite ? { isEnabled } : {},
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
                update: overwrite ? { isEnabled } : {},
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
    // Looked up first, so running this twice does not duplicate them.
    const platformAddon = async (data: Prisma.UnitAddonCatalogUncheckedCreateInput) =>
        (await prisma.unitAddonCatalog.findFirst({ where: { name: data.name, propertyGroupId: null } }))
        ?? prisma.unitAddonCatalog.create({ data })

    const [electricity, water, wifi, parking] = await Promise.all([
        platformAddon({ name: 'Electricity', category: 'utility', billingType: 'METERED', billingFrequency: 'MONTHLY', unitOfMeasure: 'kWh', defaultRate: 11.5 }),
        platformAddon({ name: 'Water', category: 'utility', billingType: 'METERED', billingFrequency: 'MONTHLY', unitOfMeasure: 'cubic_meter', defaultRate: 42 }),
        platformAddon({ name: 'WiFi', category: 'internet', billingType: 'FLAT_FEE', billingFrequency: 'MONTHLY', defaultRate: 500 }),
        platformAddon({ name: 'Parking Slot', category: 'parking', billingType: 'FLAT_FEE', billingFrequency: 'MONTHLY', defaultRate: 1500 }),
    ])
    console.log('   ✓ Electricity · Water · WiFi · Parking (platform-wide)\n')

    return { roleOwner, roleAdmin, roleStaff, planByName, electricity, water, wifi, parking }
}
