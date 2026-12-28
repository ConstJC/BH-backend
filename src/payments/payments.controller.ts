import { AllowedPropertyIds } from '../common/decorators/allowed-property-ids.decorator';
import type { AllowedProperties } from '../common/helpers/property-access.helper';
import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { OrgScopeGuard } from '../common/guards/org-scope.guard';
import { OrgRoleGuard } from '../property-groups/guards/org-role.guard';
import { OrgRoles } from '../property-groups/decorators/org-roles.decorator';
import { GetUser } from '../common/decorators/get-user.decorator';
import { PaymentsService } from './payments.service';
import { ListPaymentsQueryDto } from './dto/list-payments-query.dto';
import { ReallocatePaymentDto } from './dto/reallocate-payment.dto';
import { RecordPaymentDto } from './dto/record-payment.dto';
import { RefundPaymentDto } from './dto/refund-payment.dto';
import { RejectPaymentDto } from './dto/reject-payment.dto';

@ApiTags('Payments')
@ApiBearerAuth()
@Controller('property-groups/:pgId/payments')
@UseGuards(JwtAuthGuard, OrgScopeGuard, OrgRoleGuard)
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get()
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  @ApiOperation({
    summary: 'List payments',
    description:
      'Filter by status, method, lease or date range. Each row reports how much ' +
      'of the payment is allocated and how much is still unapplied.',
  })
  findAll(
    @Query() query: ListPaymentsQueryDto,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.payments.findAll(query, allowed);
  }

  @Get(':paymentId')
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  @ApiOperation({
    summary: 'Payment detail with allocations and gateway transactions',
  })
  findOne(
    @Param('paymentId') paymentId: string,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.payments.findOne(paymentId, allowed);
  }

  @Post()
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'A UUID. Retrying with the same key returns the original receipt instead ' +
      'of recording the money twice.',
  })
  @ApiOperation({
    summary: 'Record a received payment',
    description:
      'Cash or transfer. Auto-allocates oldest-issued-invoice-first unless ' +
      'explicit allocations are supplied. Overpayment stays unallocated on the ' +
      'payment as a credit rather than being forced onto an invoice.',
  })
  record(
    @Param('pgId') pgId: string,
    @GetUser('id') userId: string,
    @Body() dto: RecordPaymentDto,
    @AllowedPropertyIds() allowed: AllowedProperties,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.payments.record(pgId, userId, dto, idempotencyKey, allowed);
  }

  @Post(':paymentId/confirm')
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  @ApiOperation({
    summary: 'Approve a tenant-submitted payment proof',
    description:
      'PENDING_REVIEW → CONFIRMED, then allocates and issues a receipt.',
  })
  confirm(
    @Param('pgId') pgId: string,
    @Param('paymentId') paymentId: string,
    @GetUser('id') userId: string,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.payments.confirm(pgId, paymentId, userId, allowed);
  }

  @Post(':paymentId/reject')
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  @ApiOperation({
    summary: 'Reject a payment proof, with a reason the tenant is told',
  })
  reject(
    @Param('paymentId') paymentId: string,
    @GetUser('id') userId: string,
    @Body() dto: RejectPaymentDto,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.payments.reject(paymentId, userId, dto, allowed);
  }

  @Post(':paymentId/allocations')
  @OrgRoles('OWNER', 'ADMIN')
  @ApiOperation({
    summary: 'Re-allocate a payment across invoices explicitly',
    description:
      'Replaces the allocations entirely and recomputes every affected ' +
      'invoice, including any that lose their allocation.',
  })
  reallocate(
    @Param('pgId') pgId: string,
    @Param('paymentId') paymentId: string,
    @GetUser('id') userId: string,
    @Body() dto: ReallocatePaymentDto,
  ) {
    return this.payments.reallocate(pgId, paymentId, userId, dto);
  }

  @Post(':paymentId/refund')
  @OrgRoles('OWNER')
  @ApiOperation({
    summary: 'Refund a payment',
    description:
      'Reverses the allocations, so the invoices it settled are owed again. ' +
      'This is the outbound money path v2.1 had no way to express.',
  })
  refund(
    @Param('paymentId') paymentId: string,
    @GetUser('id') userId: string,
    @Body() dto: RefundPaymentDto,
  ) {
    return this.payments.refund(paymentId, userId, dto);
  }
}
