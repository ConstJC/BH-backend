import { Module } from '@nestjs/common';
import { PropertyGroupsController } from './property-groups.controller';
import { PropertyGroupsService } from './property-groups.service';
import { MailModule } from '../mail/mail.module';
import { AccessControlModule } from '../access-control/access-control.module';
import { ReportsController } from './reports/reports.controller';
import { ReportsService } from './reports/reports.service';

@Module({
  imports: [MailModule, AccessControlModule],
  controllers: [PropertyGroupsController, ReportsController],
  providers: [PropertyGroupsService, ReportsService],
  exports: [PropertyGroupsService],
})
export class PropertyGroupsModule {}
