import 'dotenv/config'
import { PrismaClient } from '../src/generated/prisma/client'
import { PrismaPg } from '@prisma/adapter-pg'
import { Pool } from 'pg'
import * as bcrypt from 'bcrypt'
import { seedReferenceData } from './reference-data'

/**
 * Minimal test data: one landlord with an organization and an active
 * subscription, plus one property with five units. No deletes. Safe to run
 * more than once: each piece is only created if missing.
 *
 * Requires SEED_LANDLORD_EMAIL and SEED_LANDLORD_PASSWORD. Optional:
 * SEED_LANDLORD_FIRST_NAME, SEED_LANDLORD_LAST_NAME, SEED_LANDLORD_ORG_NAME,
 * SEED_LANDLORD_PLAN (a plan name from the catalog, default Pro).
 */
const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) })

const env = (name: string) => {
    const value = process.env[name]
    if (!value) throw new Error(`Set ${name} in .env to seed the test landlord.`)
    return value
}

async function main() {
    const { roleOwner, planByName } = await seedReferenceData(prisma)
    const email = env('SEED_LANDLORD_EMAIL')
    const password = await bcrypt.hash(env('SEED_LANDLORD_PASSWORD'), 12)

    const planName = process.env.SEED_LANDLORD_PLAN ?? 'Pro'
    const plan = planByName.get(planName)
    if (!plan) throw new Error(`SEED_LANDLORD_PLAN "${planName}" is not in the plan catalog.`)

    const firstName = process.env.SEED_LANDLORD_FIRST_NAME ?? 'Landlord'
    const lastName = process.env.SEED_LANDLORD_LAST_NAME ?? 'Owner'
    const admin = await prisma.user.findFirst({ where: { userType: 'SYSTEM_ADMIN' } })
    const now = new Date()
    const periodEnd = new Date(now)
    periodEnd.setFullYear(now.getFullYear() + 1) // ponytail: admin-assigned, 1-year window; extend from the admin screen

    // Each step only runs when its row is missing, so a partial earlier run is completed, never duplicated.
    await prisma.$transaction(async (tx) => {
        const landlord =
            (await tx.user.findUnique({ where: { email } })) ??
            (await tx.user.create({
                data: { email, password, firstName, lastName, userType: 'LANDLORD', isEmailVerified: true },
            }))

        const membership = await tx.propertyGroupMember.findFirst({ where: { userId: landlord.id, roleId: roleOwner.id } })
        const orgId =
            membership?.propertyGroupId ??
            (await tx.propertyGroup.create({
                data: { groupName: process.env.SEED_LANDLORD_ORG_NAME ?? `${lastName} Properties`, createdBy: landlord.id },
            })).id
        if (!membership) {
            await tx.propertyGroupMember.create({
                data: { propertyGroupId: orgId, userId: landlord.id, roleId: roleOwner.id, acceptedAt: now },
            })
        }

        if (!(await tx.subscription.findFirst({ where: { propertyGroupId: orgId } }))) {
            const subscription = await tx.subscription.create({
                data: {
                    propertyGroupId: orgId, subscriptionPlanId: plan.id,
                    status: 'ACTIVE', provisioningMode: 'ADMIN_ASSIGNED',
                    currentPeriodStart: now, currentPeriodEnd: periodEnd,
                },
            })
            await tx.subscriptionEvent.create({
                data: { subscriptionId: subscription.id, eventType: 'CREATED', toPlanId: plan.id, effectiveAt: now, actorUserId: admin?.id },
            })
        }

        if (!(await tx.property.findFirst({ where: { propertyGroupId: orgId } }))) {
            const property = await tx.property.create({
                data: {
                    propertyGroupId: orgId, propertyType: 'APARTMENT_BUILDING',
                    propertyName: 'Test Apartments',
                    addressLine: '123 Rizal Street, Brgy. Silangan',
                    city: 'Quezon City', province: 'Metro Manila', postalCode: '1100',
                },
            })
            await tx.unit.createMany({
                data: [1, 2, 3, 4, 5].map((n) => ({
                    propertyId: property.id, propertyGroupId: orgId,
                    unitType: 'STUDIO' as const, unitName: `10${n}`, monthlyRent: 8000 + n * 500,
                    floorNumber: 1, maxOccupants: 2,
                })),
            })
        }
    })
}

main()
    .then(() => console.log('\n✅  Test landlord, subscription, 1 property and 5 units are in place.\n'))
    .catch((error) => {
        console.error(error)
        process.exitCode = 1
    })
    .finally(async () => {
        await prisma.$disconnect()
        await pool.end()
    })
