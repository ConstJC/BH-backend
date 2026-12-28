import { Module } from '@nestjs/common';
import { AccessControlModule } from '../access-control/access-control.module';
import { StorageModule } from '../storage/storage.module';
import { AccountsService } from './accounts.service';
import { AssignmentsService } from './assignments.service';
import { AddonFlatContributor } from './contributors/addon-flat.contributor';
import { UtilityShareContributor } from './contributors/utility-share.contributor';
import { MetersService } from './meters.service';
import { RunsService } from './runs.service';
import { UtilitySetupService } from './setup.service';
import { UtilitiesController } from './utilities.controller';

@Module({
  imports: [StorageModule, AccessControlModule],
  controllers: [UtilitiesController],
  providers: [
    MetersService,
    AccountsService,
    RunsService,
    AssignmentsService,
    UtilitySetupService,
    AddonFlatContributor,
    UtilityShareContributor,
  ],
  exports: [RunsService, AddonFlatContributor, UtilityShareContributor],
})
export class UtilitiesModule {}
