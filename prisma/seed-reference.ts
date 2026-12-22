import 'dotenv/config'
import { PrismaClient } from '../src/generated/prisma/client'
import { PrismaPg } from '@prisma/adapter-pg'
import { Pool } from 'pg'
import * as bcrypt from 'bcrypt'
import { seedReferenceData } from './reference-data'

/**
 * Production-safe seed for a new database. Creates reference rows plus the one
 * initial platform admin: no demo data, no deletes. Safe to run more than once
 * (an existing admin is left untouched, including its password).
 *
 * Requires SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD, so no credential is committed.
 */
const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) })

async function seedAdmin() {
    const email = process.env.SEED_ADMIN_EMAIL
    const password = process.env.SEED_ADMIN_PASSWORD
    if (!email || !password) throw new Error('Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD to create the initial admin.')
    await prisma.user.upsert({
        where: { email },
        update: {},
        create: {
            email, password: await bcrypt.hash(password, 12),
            firstName: 'System', lastName: 'Admin',
            role: 'ADMIN', userType: 'SYSTEM_ADMIN', isEmailVerified: true,
        },
    })
}

seedReferenceData(prisma)
    .then(seedAdmin)
    .then(() => console.log('\n✅  Reference data and initial admin are in place.\n'))
    .catch((error) => {
        console.error(error)
        process.exitCode = 1
    })
    .finally(async () => {
        await prisma.$disconnect()
        await pool.end()
    })
