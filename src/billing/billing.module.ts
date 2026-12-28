import { Module } from '@nestjs/common';
import { AccessControlModule } from '../access-control/access-control.module';
import { UtilitiesModule } from '../utilities/utilities.module';
import { AddonFlatContributor } from '../utilities/contributors/addon-flat.contributor';
import { UtilityShareContributor } from '../utilities/contributors/utility-share.contributor';
import { BillingRunService } from './billing-run.service';
import { AdvanceRentContributor } from './contributors/advance-rent.contributor';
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
    InvoicesService,
    InvoiceAssemblyService,
    InvoiceNumberService,
    BillingRunService,
    RentLineContributor,
    AdvanceRentContributor,
    {
      provide: INVOICE_LINE_CONTRIBUTORS,
      useFactory: (
        rent: RentLineContributor,
        advance: AdvanceRentContributor,
        addons: AddonFlatContributor,
        utilities: UtilityShareContributor,
      ) => [rent, advance, addons, utilities],
      inject: [
        RentLineContributor,
        AdvanceRentContributor,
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
