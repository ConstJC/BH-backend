import { Module } from '@nestjs/common';
import { AccessControlService } from './access-control.service';
import { PlanAccessGuard } from './plan-access.guard';

@Module({
  providers: [AccessControlService, PlanAccessGuard],
  exports: [AccessControlService, PlanAccessGuard],
})
export class AccessControlModule {}
