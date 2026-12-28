import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../prisma/prisma.service';
import type { AppRequest } from '../../common/types/app-request';
import { hasPermission, loadAdminAccess } from './admin-access';
import {
  ADMIN_PERMISSION_KEY,
  ADMIN_SELF_SERVICE_KEY,
} from './require-permission.decorator';
import type { AdminPermissionCode } from './admin-permission-codes';

/**
 * Runs after the admin controllers' existing checks (signed in, role ADMIN,
 * userType SYSTEM_ADMIN). Default is no: a route that declares neither a
 * permission nor self-service is refused, so a new admin route cannot ship
 * open. `admin-routes-declared.spec.ts` also fails the build for that.
 */
@Injectable()
export class AdminPermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const selfService = this.reflector.getAllAndOverride<boolean>(
      ADMIN_SELF_SERVICE_KEY,
      targets,
    );
    const required = this.reflector.getAllAndOverride<AdminPermissionCode>(
      ADMIN_PERMISSION_KEY,
      targets,
    );

    const request = context.switchToHttp().getRequest<AppRequest>();
    const userId = request.user?.id;
    if (!userId) throw new ForbiddenException('Authentication required');

    const access = await loadAdminAccess(this.prisma, userId);
    request.adminAccess = access;

    if (selfService) return true;
    if (!required) {
      throw new ForbiddenException('This admin action has no permission rule');
    }
    if (!access.roles.length) {
      throw new ForbiddenException(
        'Your account has no team role. Ask a Super Admin to assign one.',
      );
    }
    if (!hasPermission(access, required)) {
      throw new ForbiddenException('Your team role does not allow this action');
    }
    return true;
  }
}
