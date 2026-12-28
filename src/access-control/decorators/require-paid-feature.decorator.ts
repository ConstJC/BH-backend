import { applyDecorators, SetMetadata } from '@nestjs/common';
import { REQUIRE_PERMISSION_KEY } from './require-permission.decorator';

export const ENFORCE_PLAN_ALWAYS_KEY = 'enforcePlanAlways';

/**
 * A permission that a plan must include, checked on every request whether or
 * not PLAN_ENTITLEMENTS_ENABLED is on. Use it only for features the catalog
 * sells (metering, staff seats, provider refunds, reports); ordinary routes
 * keep using RequirePermission, which follows the flag (D-12).
 */
export const RequirePaidFeature = (permissionCode: string) =>
  applyDecorators(
    SetMetadata(REQUIRE_PERMISSION_KEY, permissionCode),
    SetMetadata(ENFORCE_PLAN_ALWAYS_KEY, true),
  );
