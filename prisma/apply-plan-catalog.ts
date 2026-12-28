import 'dotenv/config'
import { PrismaClient } from '../src/generated/prisma/client'
import { PrismaPg } from '@prisma/adapter-pg'
import { Pool } from 'pg'
import {
    planMenuMatrix,
    planPermissionMatrix,
    planSeedRecords,
    seedReferenceData,
} from './reference-data'

/**
 * Brings an EXISTING database's plan catalog up to prisma/reference-data.ts.
 *
 * Creates the reference rows on a new database, and overwrites the plan catalog
 * (plans, menus, permissions and the plan-menu / plan-permission matrices) on an
 * existing one. It also runs the rest of the reference seed (org roles, admin
 * menus and roles, add-ons). It does not touch users, organizations or
 * subscriptions.
 *
 *   npm run db:plans:diff    shows what would change, writes nothing (default)
 *   npm run db:plans:apply   applies it, then bumps accessPolicyVersion on every
 *                            plan whose values changed
 *
 * Run `db:deploy` first: the new columns (memberLimit, ...) must exist.
 * Back up the database before --apply. Never run `prisma:seed` on a shared DB.
 */
const apply = process.argv.includes('--apply')
const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) })

const COMPARED = [
    'planName', 'priceAmount', 'currencyCode', 'billingInterval', 'compareAtAmount', 'trialDays',
    'propertyLimit', 'unitLimit', 'unitLimitPerProperty', 'tenantLimit', 'memberLimit',
    'isPublic', 'sortOrder', 'tagline', 'highlightLabel', 'isActive',
] as const

const show = (v: unknown) => (v === null || v === undefined ? '—' : String(v))

/** "+A, B  −C": what the database lacks, then what it has beyond the seed. */
function setDiff(have: string[], want: readonly string[]) {
    const missing = want.filter((c) => !have.includes(c))
    const extra = have.filter((c) => !want.includes(c))
    if (!missing.length && !extra.length) return null
    return [
        missing.length ? `+${missing.join(', ')}` : '',
        extra.length ? `−${extra.join(', ')}` : '',
    ].filter(Boolean).join('  ')
}

async function diff() {
    const changed: string[] = []
    for (const seed of planSeedRecords) {
        const row = await prisma.subscriptionPlan.findUnique({ where: { slug: seed.slug } })
        if (!row) {
            console.log(`+ ${seed.slug}: new plan`)
            continue
        }
        const lines = COMPARED.flatMap((key) => {
            const want = (seed as Record<string, unknown>)[key]
            if (want === undefined) return []
            const have = (row as Record<string, unknown>)[key]
            return show(have) === show(want) ? [] : [`    ${key}: ${show(have)} → ${show(want)}`]
        })
        // What a plan includes lives in the plan-menu and plan-permission rows,
        // not in the plan row, so a change to the matrices would otherwise show
        // as "no change" and never bump the access cache version.
        const [menuRows, permissionRows] = await Promise.all([
            prisma.subscriptionPlanMenu.findMany({
                where: { subscriptionPlanId: row.id, deletedAt: null, isEnabled: true },
                select: { menu: { select: { code: true } } },
            }),
            prisma.subscriptionPlanPermission.findMany({
                where: { subscriptionPlanId: row.id, deletedAt: null, isEnabled: true },
                select: { permission: { select: { code: true } } },
            }),
        ])
        const menuChange = setDiff(menuRows.map((r) => r.menu.code), planMenuMatrix[seed.planName] ?? [])
        const permissionChange = setDiff(
            permissionRows.map((r) => r.permission.code),
            planPermissionMatrix[seed.planName] ?? [],
        )
        if (menuChange) lines.push(`    menus: ${menuChange}`)
        if (permissionChange) lines.push(`    permissions: ${permissionChange}`)

        if (lines.length) {
            changed.push(seed.slug)
            console.log(`~ ${seed.slug}\n${lines.join('\n')}`)
        } else {
            console.log(`= ${seed.slug}: no change`)
        }
    }
    return changed
}

async function main() {
    console.log(apply ? '\nAPPLYING plan catalog\n' : '\nDRY RUN: nothing is written (add --apply)\n')
    const changed = await diff()
    if (!apply) return
    await seedReferenceData(prisma, { overwrite: true })
    if (changed.length) {
        await prisma.subscriptionPlan.updateMany({
            where: { slug: { in: changed } },
            data: { accessPolicyVersion: { increment: 1 } },
        })
    }
    console.log(`\n✅  Catalog applied. ${changed.length} plan(s) had their values changed.\n`)
}

main()
    .catch((error) => {
        console.error(error)
        process.exitCode = 1
    })
    .finally(async () => {
        await prisma.$disconnect()
        await pool.end()
    })
