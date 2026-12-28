import { AllowedPropertyIds } from '../common/decorators/allowed-property-ids.decorator';
import type { AllowedProperties } from '../common/helpers/property-access.helper';
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { OrgScopeGuard } from '../common/guards/org-scope.guard';
import { OrgRoleGuard } from '../property-groups/guards/org-role.guard';
import { OrgRoles } from '../property-groups/decorators/org-roles.decorator';
import { GetUser } from '../common/decorators/get-user.decorator';
import { InvoicesService } from './invoices.service';
import { BillingRunService } from './billing-run.service';
import { AddInvoiceLineDto } from './dto/add-invoice-line.dto';
import { CreateInvoiceDto } from './dto/create-invoice.dto';
import { CreditInvoiceDto } from './dto/credit-invoice.dto';
import { ListInvoicesQueryDto } from './dto/list-invoices-query.dto';
import { VoidInvoiceDto } from './dto/void-invoice.dto';

/**
 * Every route is nested under /property-groups/:pgId.
 *
 * v4 §API Specification: flat routes carry no scope in the path, so the
 * membership guard cannot resolve one and every service has to re-derive scope
 * by hand. Nesting uniformly is what removes the IDOR class rather than
 * defending against it case by case.
 */
@ApiTags('Invoices')
@ApiBearerAuth()
@Controller('property-groups/:pgId')
@UseGuards(JwtAuthGuard, OrgScopeGuard, OrgRoleGuard)
export class InvoicesController {
  constructor(
    private readonly invoices: InvoicesService,
    private readonly billingRun: BillingRunService,
  ) {}

  @Get('invoices')
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  @ApiOperation({
    summary: 'List invoices',
    description:
      'Filter by status, lease, period or overdue-only. Paginated server-side, ' +
      'with billed / paid / outstanding totals in meta over the whole filtered set.',
  })
  findAll(
    @Query() query: ListInvoicesQueryDto,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.invoices.findAll(query, allowed);
  }

  @Get('invoices/:invoiceId')
  @OrgRoles('OWNER', 'ADMIN', 'STAFF')
  @ApiOperation({ summary: 'Invoice detail with all lines and allocations' })
  findOne(
    @Param('invoiceId') invoiceId: string,
    @AllowedPropertyIds() allowed: AllowedProperties,
  ) {
    return this.invoices.findOne(invoiceId, allowed);
  }

  @Post('invoices')
  @OrgRoles('OWNER', 'ADMIN')
  @ApiOperation({
    summary: 'Open a DRAFT invoice for a lease and period',
    description:
      'Off-cycle or catch-up billing. Uses the same assembly path as the ' +
      'worker, so re-running the same period creates no duplicate.',
  })
  create(
    @Param('pgId') pgId: string,
    @GetUser('id') userId: string,
    @Body() dto: CreateInvoiceDto,
  ) {
    return this.invoices.create(pgId, userId, dto);
  }

  @Post('invoices/:invoiceId/lines')
  @OrgRoles('OWNER', 'ADMIN')
  @ApiOperation({
    summary: 'Add a line to a DRAFT invoice',
    description: '409 once the invoice is ISSUED — its lines are frozen.',
  })
  addLine(
    @Param('invoiceId') invoiceId: string,
    @GetUser('id') userId: string,
    @Body() dto: AddInvoiceLineDto,
  ) {
    return this.invoices.addLine(invoiceId, userId, dto);
  }

  @Delete('invoices/:invoiceId/lines/:lineId')
  @OrgRoles('OWNER', 'ADMIN')
  @ApiOperation({ summary: 'Remove a line from a DRAFT invoice' })
  removeLine(
    @Param('invoiceId') invoiceId: string,
    @Param('lineId') lineId: string,
    @GetUser('id') userId: string,
  ) {
    return this.invoices.removeLine(invoiceId, lineId, userId);
  }

  @Post('invoices/:invoiceId/issue')
  @OrgRoles('OWNER', 'ADMIN')
  @ApiOperation({
    summary: 'Issue a DRAFT invoice',
    description:
      'Assigns the number, freezes the lines, sets the due date and notifies ' +
      'the tenant. The invoice is immutable afterwards.',
  })
  issue(@Param('invoiceId') invoiceId: string, @GetUser('id') userId: string) {
    return this.invoices.issue(invoiceId, userId);
  }

  @Post('invoices/:invoiceId/void')
  @OrgRoles('OWNER')
  @ApiOperation({
    summary: 'Void an invoice',
    description:
      '422 if any payment is allocated to it — issue a credit instead.',
  })
  void(
    @Param('invoiceId') invoiceId: string,
    @GetUser('id') userId: string,
    @Body() dto: VoidInvoiceDto,
  ) {
    return this.invoices.void(invoiceId, userId, dto);
  }

  @Post('invoices/:invoiceId/credit')
  @OrgRoles('OWNER', 'ADMIN')
  @ApiOperation({
    summary: 'Credit an issued invoice',
    description:
      'Adds a CREDIT line to the next open draft. This is the correction path ' +
      'for an already-issued invoice, which is never edited in place.',
  })
  credit(
    @Param('pgId') pgId: string,
    @Param('invoiceId') invoiceId: string,
    @GetUser('id') userId: string,
    @Body() dto: CreditInvoiceDto,
  ) {
    return this.invoices.credit(pgId, invoiceId, userId, dto);
  }

  @Post('billing/run')
  @OrgRoles('OWNER')
  @ApiOperation({
    summary: 'Run a billing cycle for this organization',
    description:
      'The same code path as the worker: advances lease states, assembles ' +
      'drafts, issues at cutoff and scans for overdue invoices. Safe to re-run.',
  })
  run(@Param('pgId') pgId: string) {
    return this.billingRun.runForOrg(pgId);
  }
}
