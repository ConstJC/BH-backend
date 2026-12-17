import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { Prisma, PrismaClient } from '../generated/prisma/client';
import { orgScopeExtension } from './prisma-scope.extension';

/**
 * The one database client the application uses.
 *
 * Every model delegate is replaced with its organization-scoped counterpart, so
 * `this.prisma.unit.findMany()` in a service is already confined to the
 * caller's organization and already excludes soft-deleted rows. A service
 * cannot opt out by forgetting a filter — the only way to read across
 * organizations is to say so explicitly with `runAsSystem('<reason>', ...)`.
 *
 * v2.1 left this to per-service discipline, and three write endpoints shipped
 * with no membership check at all.
 */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly pool: Pool;

  constructor() {
    const pool = new Pool({
      // A pooled URL, when the host provides one, is for application traffic;
      // DATABASE_URL stays the direct one that migrations use.
      connectionString:
        process.env.DATABASE_URL_POOLED || process.env.DATABASE_URL,
      max: 10,
      idleTimeoutMillis: 5000,
      connectionTimeoutMillis: 5000,
    });
    super({ adapter: new PrismaPg(pool) });
    this.pool = pool;

    const scoped = this.$extends(orgScopeExtension());

    // Shadow the prototype's delegates with the extended client's. Assigning
    // own properties (rather than proxying the whole object) keeps the
    // substitution explicit and greppable, and leaves $connect/$disconnect and
    // the Nest lifecycle hooks on the base client where they belong.
    for (const modelName of Object.keys(Prisma.ModelName)) {
      const delegate = modelName.charAt(0).toLowerCase() + modelName.slice(1);
      Object.defineProperty(this, delegate, {
        value: (scoped as unknown as Record<string, unknown>)[delegate],
        enumerable: true,
        configurable: false,
        writable: false,
      });
    }

    // $transaction must come from the extended client too, or every query
    // inside an interactive transaction would silently bypass scoping — and
    // the spec requires the multi-step operations (commit a lease, record a
    // payment) to run inside one.
    Object.defineProperty(this, '$transaction', {
      value: scoped.$transaction.bind(scoped),
      enumerable: false,
      configurable: false,
      writable: false,
    });
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
    await this.pool.end();
  }
}
