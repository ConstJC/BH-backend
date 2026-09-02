import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AccessControlModule } from '../access-control/access-control.module';
import { BillingRunService } from './billing-run.service';
import { RentLineContributor } from './contributors/rent-line.contributor';
import { InvoiceAssemblyService } from './invoice-assembly.service';
import { InvoiceNumberService } from './invoice-number.service';
import { InvoicesController } from './invoices.controller';
import { InvoicesService } from './invoices.service';
import { INVOICE_LINE_CONTRIBUTORS } from './invoice-line-contributor';

/**
 * Invoicing and the billing run.
 *
 * The contributor array is the Phase 1 / Phase 2 seam. Phase 1 registers rent
 * only. Phase 2 adds the add-on and utility contributors to this array and
 * nothing else in this module changes — which is what makes the spec's "Phase 1
 * no longer depends on Phase 2" true in code rather than on paper.
 */
@Module({
  imports: [AccessControlModule],
  controllers: [InvoicesController],
  providers: [
    PrismaService,
    InvoicesService,
    InvoiceAssemblyService,
    InvoiceNumberService,
    BillingRunService,
    RentLineContributor,
    {
      provide: INVOICE_LINE_CONTRIBUTORS,
      useFactory: (rent: RentLineContributor) => [rent],
      inject: [RentLineContributor],
    },
  ],
  exports: [
    InvoicesService,
    InvoiceAssemblyService,
    InvoiceNumberService,
    BillingRunService,
  ],
})
export class BillingModule {}
