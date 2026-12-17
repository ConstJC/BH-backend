import 'dotenv/config'
import { PrismaClient } from '../src/generated/prisma/client'
import { PrismaPg } from '@prisma/adapter-pg'
import { Pool } from 'pg'
import { seedReferenceData } from './reference-data'

/**
 * Production-safe seed for a new database. Creates reference rows only: no
 * accounts, no demo data, no deletes. Safe to run more than once.
 */
const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) })

seedReferenceData(prisma)
    .then(() => console.log('\n✅  Reference data is in place. No users were created.\n'))
    .catch((error) => {
        console.error(error)
        process.exitCode = 1
    })
    .finally(async () => {
        await prisma.$disconnect()
        await pool.end()
    })
