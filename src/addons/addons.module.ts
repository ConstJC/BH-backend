import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AccessControlModule } from '../access-control/access-control.module';
import { AddonCatalogService } from './addon-catalog.service';
import { AddonCatalogController } from './addon-catalog.controller';
import { AdminAddonCatalogController } from './admin-addon-catalog.controller';

/**
 * One service, two controllers. The org-facing routes and the platform-facing
 * ones differ only in which rows they own, so keeping the ownership rule in a
 * single service is what stops the two views drifting apart.
 */
@Module({
  imports: [AccessControlModule],
  controllers: [AddonCatalogController, AdminAddonCatalogController],
  providers: [AddonCatalogService, PrismaService],
  exports: [AddonCatalogService],
})
export class AddonsModule {}
