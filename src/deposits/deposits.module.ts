import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AccessControlModule } from '../access-control/access-control.module';
import { DepositsController } from './deposits.controller';
import { DepositsService } from './deposits.service';

@Module({
  imports: [AccessControlModule],
  controllers: [DepositsController],
  providers: [PrismaService, DepositsService],
  exports: [DepositsService],
})
export class DepositsModule {}
