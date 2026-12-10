import { PartialType } from '@nestjs/swagger';
import { CreateAddonCatalogDto } from './create-addon-catalog.dto';

/**
 * Every field is optional, but `billingType` deliberately stays editable:
 * a catalog entry created as FLAT_FEE that turns out to be metered should be
 * correctable rather than duplicated. Existing UnitAddon assignments keep
 * pointing at it, which is the intent — the catalog is the definition.
 */
export class UpdateAddonCatalogDto extends PartialType(CreateAddonCatalogDto) {}
