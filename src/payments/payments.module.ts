import { Module } from '@nestjs/common';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { PrismaService } from '../prisma/prisma.service';
import { AccessControlModule } from '../access-control/access-control.module';
import { BillingModule } from '../billing/billing.module';

/**
 * Payments depend on billing: recording money recomputes the status of every
 * invoice it settles, and that logic belongs with the invoice.
 *
 * The v2.1 `PaymentsCron` is gone. It generated bills from the payments table
 * on a bare @Cron in server time; billing now lives in BillingRunService,
 * which runs in the organization's timezone and is safe to re-run.
 */
@Module({
  imports: [AccessControlModule, BillingModule],
  controllers: [PaymentsController],
  providers: [PaymentsService, PrismaService],
  exports: [PaymentsService],
})
export class PaymentsModule {}
