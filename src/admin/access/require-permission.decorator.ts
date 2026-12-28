import { SetMetadata, createParamDecorator } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { AppRequest } from '../../common/types/app-request';
import type { AdminAccess } from './admin-access';
import type { AdminPermissionCode } from './admin-permission-codes';

export const ADMIN_PERMISSION_KEY = 'adminPermission';
export const ADMIN_SELF_SERVICE_KEY = 'adminSelfService';

/** The one team permission this admin route needs. */
export const RequirePermission = (code: AdminPermissionCode) =>
  SetMetadata(ADMIN_PERMISSION_KEY, code);

/**
 * For routes any signed-in RentHub team member may call about themselves, such
 * as "what can I see?". A route must carry this or RequirePermission: with
 * neither, the guard refuses it.
 */
export const AdminSelfService = () => SetMetadata(ADMIN_SELF_SERVICE_KEY, true);

/** The caller's team access, loaded once by AdminPermissionGuard. */
export const CurrentAdminAccess = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AdminAccess =>
    ctx.switchToHttp().getRequest<AppRequest>().adminAccess!,
);
