import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StorageModule } from '../storage/storage.module';
import { AccountsService } from './accounts.service';
import { AssignmentsService } from './assignments.service';
import { AddonFlatContributor } from './contributors/addon-flat.contributor';
import { UtilityShareContributor } from './contributors/utility-share.contributor';
import { MetersService } from './meters.service';
import { RunsService } from './runs.service';
import { UtilitiesController } from './utilities.controller';

@Module({
  imports: [StorageModule],
  controllers: [UtilitiesController],
  providers: [
    PrismaService,
    MetersService,
    AccountsService,
    RunsService,
    AssignmentsService,
    AddonFlatContributor,
    UtilityShareContributor,
  ],
  exports: [RunsService, AddonFlatContributor, UtilityShareContributor],
})
export class UtilitiesModule {}
