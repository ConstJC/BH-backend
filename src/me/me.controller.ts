import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { OrgScopeGuard } from '../common/guards/org-scope.guard';
import { UserTypeGuard } from '../auth/guards/user-type.guard';
import { UserTypes } from '../auth/decorators/user-type.decorator';
import { UserType } from '../generated/prisma/client';
import { GetUser } from '../common/decorators/get-user.decorator';
import { SystemScope } from '../common/scope/system-scope.decorator';
import { MeService } from './me.service';

/**
 * The tenant portal API, scoped to the caller's own records.
 *
 * There is no :pgId in these paths: the organization is resolved from the
 * caller's own tenant row, never from a parameter they could supply. That is
 * what @SystemScope declares — the route resolves its own subject, and the
 * service narrows to that tenant's org before reading anything.
 *
 * v2.1 pointed tenants at a route that was never built. This is the Phase 1
 * slice that makes /portal a real destination; e-payment, proof upload and
 * receipt PDFs are Phase 3.
 */
@ApiTags('Tenant Portal')
@ApiBearerAuth()
@Controller('me')
@UseGuards(JwtAuthGuard, UserTypeGuard, OrgScopeGuard)
// The guard is what reads @SystemScope; without it the decorator is inert.
// MeService then narrows to the caller's own organization with runInOrgScope,
// so the ambient system scope is only ever the starting point.
@SystemScope(
  'a portal route resolves its own tenant, not a :pgId from the path',
)
export class MeController {
  constructor(private readonly me: MeService) {}

  @Get()
  @UserTypes(UserType.TENANT)
  @ApiOperation({
    summary: 'My profile, live lease and balance',
    description:
      'Current unit or bed slot, next due invoice, outstanding balance and ' +
      'deposit balance. internalNotes is never included.',
  })
  getProfile(@GetUser('id') userId: string) {
    return this.me.getProfile(userId);
  }

  @Get('invoices')
  @UserTypes(UserType.TENANT)
  @ApiOperation({
    summary: 'My invoices',
    description:
      'ISSUED and later only — a draft is still being assembled and is never ' +
      'exposed to the tenant.',
  })
  getInvoices(@GetUser('id') userId: string) {
    return this.me.getInvoices(userId);
  }

  @Get('payments')
  @UserTypes(UserType.TENANT)
  @ApiOperation({ summary: 'My payment history and what each one settled' })
  getPayments(@GetUser('id') userId: string) {
    return this.me.getPayments(userId);
  }
}
