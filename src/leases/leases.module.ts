import { Module } from '@nestjs/common';
import { LeasesController } from './leases.controller';
import { LeasesService } from './leases.service';
import { PrismaService } from '../prisma/prisma.service';
import { AccessControlModule } from '../access-control/access-control.module';
import { BillingModule } from '../billing/billing.module';
import { DepositsModule } from '../deposits/deposits.module';

/**
 * The lease state machine depends on billing (commit issues the deposit and
 * advance invoice, activate assembles the first prorated invoice) and on
 * deposits (close is gated on a zero ledger balance).
 */
@Module({
  imports: [AccessControlModule, BillingModule, DepositsModule],
  controllers: [LeasesController],
  providers: [LeasesService, PrismaService],
  exports: [LeasesService],
})
export class LeasesModule {}
