import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { AppRequest } from '../types/app-request';
import type { AllowedProperties } from '../helpers/property-access.helper';

/**
 * The properties the calling member may work in: null for everyone who is not
 * a property-restricted staff member, otherwise a list (possibly empty).
 */
export const AllowedPropertyIds = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AllowedProperties =>
    ctx.switchToHttp().getRequest<AppRequest>().allowedPropertyIds ?? null,
);
