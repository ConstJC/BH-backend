import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../prisma/prisma.service';
import { runAsSystem, setCurrentScope } from '../scope/org-scope.context';
import { SYSTEM_SCOPE_KEY } from '../scope/system-scope.decorator';
import type { AppRequest } from '../types/app-request';
import { resolveAllowedPropertyIds } from '../helpers/property-access.helper';

/**
 * Resolves :pgId once, for every request, and establishes the organization
 * scope that the Prisma extension then applies to every query.
 *
 * v4 §API Specification: v2.1 mixed nested routes with flat ones, and "flat
 * routes carry no scope in the path, so the org membership guard could not
 * resolve one and every service had to re-derive scope by hand." Because every
 * org-scoped resource is now nested under /property-groups/:pgId, this guard
 * removes the entire IDOR class in one place instead of defending against it
 * case by case.
 *
 * A non-member gets 404 rather than 403: whether an organization exists is
 * itself information a stranger should not be able to probe.
 */
@Injectable()
export class OrgScopeGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const systemReason = this.reflector.getAllAndOverride<string>(
      SYSTEM_SCOPE_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (systemReason) {
      setCurrentScope({ kind: 'system', reason: systemReason });
      return true;
    }

    const request = context.switchToHttp().getRequest<AppRequest>();
    const pgId: string | undefined = request.params?.pgId;

    // No :pgId and no @SystemScope: leave the scope unset. The route is free to
    // touch unscoped models (users, tokens, the plan catalog); the moment it
    // touches a scoped one the extension throws, which is the intended loud
    // failure rather than a silent cross-org read.
    if (!pgId) {
      return true;
    }

    const user = request.user;
    if (!user?.id) {
      throw new UnauthorizedException('Authentication required');
    }

    const member = await runAsSystem(
      'resolving org membership before a scope exists',
      () =>
        this.prisma.propertyGroupMember.findFirst({
          where: { propertyGroupId: pgId, userId: user.id },
          include: {
            role: true,
            propertyGroup: { select: { id: true, isSuspended: true } },
          },
        }),
    );

    if (!member) {
      throw new NotFoundException('Property group not found');
    }
    if (!member.acceptedAt) {
      throw new ForbiddenException(
        'Your invitation to this property group is still pending',
      );
    }
    if (member.propertyGroup.isSuspended) {
      throw new ForbiddenException('This property group is suspended');
    }

    setCurrentScope({ kind: 'org', propertyGroupId: pgId });
    request.orgMember = member;
    // Resolved here, once, so no route has to remember to look it up.
    request.allowedPropertyIds = await resolveAllowedPropertyIds(
      this.prisma,
      member,
    );
    request.propertyGroupId = pgId;
    return true;
  }
}
