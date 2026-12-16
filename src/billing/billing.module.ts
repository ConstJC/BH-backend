import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AccessControlModule } from '../access-control/access-control.module';
import { UtilitiesModule } from '../utilities/utilities.module';
import { AddonFlatContributor } from '../utilities/contributors/addon-flat.contributor';
import { UtilityShareContributor } from '../utilities/contributors/utility-share.contributor';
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
 * The contributor array is the seam: rent, flat add-ons and metered utility
 * shares each own their lines and know nothing about one another.
 */
@Module({
  imports: [AccessControlModule, UtilitiesModule],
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
      useFactory: (
        rent: RentLineContributor,
        addons: AddonFlatContributor,
        utilities: UtilityShareContributor,
      ) => [rent, addons, utilities],
      inject: [
        RentLineContributor,
        AddonFlatContributor,
        UtilityShareContributor,
      ],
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
