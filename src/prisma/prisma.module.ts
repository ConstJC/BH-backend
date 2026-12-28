import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';

/**
 * One PrismaService, so one connection pool. Listing it in a feature module's
 * providers opens another pool and exhausts Postgres's connections.
 */
@Global()
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class PrismaModule {}
