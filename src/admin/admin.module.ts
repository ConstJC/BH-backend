import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { MailModule } from '../mail/mail.module';
import { AccessControlModule } from '../access-control/access-control.module';

@Module({
  imports: [AccessControlModule, MailModule],
  controllers: [AdminController],
  providers: [AdminService],
})
export class AdminModule {}
