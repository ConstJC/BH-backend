import { Module } from '@nestjs/common';
import { PropertiesController } from './properties.controller';
import { PropertiesService } from './properties.service';
import { UnitSlotsService } from './unit-slots.service';
import { PrismaService } from '../prisma/prisma.service';
import { AccessControlModule } from '../access-control/access-control.module';
import { BillingModule } from '../billing/billing.module';
import { StorageModule } from '../storage/storage.module';

/**
 * BillingModule is imported for syncUnitStatus: unit status is derived from
 * its slots and live leases, so slot changes recompute it rather than letting
 * a caller set it by hand.
 */
@Module({
  imports: [AccessControlModule, BillingModule, StorageModule],
  controllers: [PropertiesController],
  providers: [PropertiesService, UnitSlotsService, PrismaService],
  exports: [PropertiesService, UnitSlotsService],
})
export class PropertiesModule {}
