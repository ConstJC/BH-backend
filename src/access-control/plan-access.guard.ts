import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { AccessControlService } from './access-control.service';
import { REQUIRE_MENU_KEY } from './decorators/require-menu.decorator';
import { ENFORCE_PLAN_ALWAYS_KEY } from './decorators/require-paid-feature.decorator';
import { REQUIRE_PERMISSION_KEY } from './decorators/require-permission.decorator';
import type { AppRequest } from '../common/types/app-request';

@Injectable()
export class PlanAccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly configService: ConfigService,
    private readonly accessControlService: AccessControlService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredMenu = this.reflector.getAllAndOverride<string | undefined>(
      REQUIRE_MENU_KEY,
      [context.getHandler(), context.getClass()],
    );
    const requiredPermission = this.reflector.getAllAndOverride<
      string | undefined
    >(REQUIRE_PERMISSION_KEY, [context.getHandler(), context.getClass()]);

    if (!requiredMenu && !requiredPermission) {
      return true;
    }

    // Paid features are checked whatever the flag says; everything else
    // follows PLAN_ENTITLEMENTS_ENABLED (D-12).
    const enforceAlways =
      this.reflector.getAllAndOverride<boolean | undefined>(
        ENFORCE_PLAN_ALWAYS_KEY,
        [context.getHandler(), context.getClass()],
      ) === true;
    const isEnabled =
      this.configService.get<boolean>('app.planEntitlementsEnabled') === true;
    if (!isEnabled && !enforceAlways) {
      return true;
    }

    // A paid feature answers 402, not 403: the frontend sends every 403 to
    // /forbidden, and "upgrade your plan" is not a permissions error.
    const denied = (
      menu: string | null | undefined,
      permission: string | null | undefined,
    ) => {
      const body = {
        error: {
          code: 'PLAN_ACCESS_DENIED',
          message:
            'Your current subscription plan does not include this feature.',
          details: { menu: menu ?? null, permission: permission ?? null },
        },
      };
      return enforceAlways
        ? new HttpException(body, HttpStatus.PAYMENT_REQUIRED)
        : new ForbiddenException(body);
    };

    const request = context.switchToHttp().getRequest<AppRequest>();
    if (request.user?.userType === 'SYSTEM_ADMIN') {
      return true;
    }

    const propertyGroupId =
      await this.accessControlService.resolvePropertyGroupIdFromRequest(
        request,
      );

    if (!propertyGroupId) {
      throw denied(requiredMenu ?? null, requiredPermission ?? null);
    }

    let access: Awaited<ReturnType<AccessControlService['getAccessContext']>>;
    try {
      access =
        await this.accessControlService.getAccessContext(propertyGroupId);
    } catch {
      throw denied(requiredMenu ?? null, requiredPermission ?? null);
    }

    if (requiredMenu && !access.menuSet.has(requiredMenu)) {
      throw denied(requiredMenu, requiredPermission ?? null);
    }

    if (requiredPermission && !access.permissionSet.has(requiredPermission)) {
      throw denied(requiredMenu ?? null, requiredPermission);
    }

    request.planAccess = {
      planName: access.planName,
      menus: access.menus,
      permissions: access.permissions,
    };

    return true;
  }
}
