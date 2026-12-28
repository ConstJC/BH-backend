import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  AuditAction,
  Prisma,
  type TenantStatus,
  UserType,
} from '../generated/prisma/client';
import { createAuditTrail } from '../common/helpers/audit.helper';
import { checkSubscriptionLimit } from '../common/helpers/subscription-limit.helper';
import {
  propertyWhere,
  type AllowedProperties,
} from '../common/helpers/property-access.helper';
import { CreateTenantDto } from './dto/create-tenant.dto';
import { UpdateTenantDto } from './dto/update-tenant.dto';
import { PaginationDto, PaginationMeta } from '../common/dto/pagination.dto';
import { MailService } from '../mail/mail.service';
import { AUTH_CONSTANTS } from '../auth/constants/auth.constants';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function normalizePhone(phone: string): string {
  return phone.replace(/\D/g, '');
}

@Injectable()
export class TenantsService {
  private readonly logger = new Logger(TenantsService.name);

  constructor(
    private prisma: PrismaService,
    private mailService: MailService,
  ) {}

  async create(pgId: string, userId: string, dto: CreateTenantDto) {
    await checkSubscriptionLimit(this.prisma, pgId, 'tenant');
    const firstName = dto.firstName.trim();
    const lastName = dto.lastName.trim();
    const phone = dto.phone.trim();
    const email = normalizeEmail(dto.email);
    const normalizedPhone = normalizePhone(phone);

    if (!normalizedPhone) {
      throw new BadRequestException(
        'Phone number must include at least one numeric digit',
      );
    }

    // Uniqueness is scoped to this organization and resolved by the indexes
    // uq_tenant_email_org / uq_tenant_phone_org. v2.1 checked globally, so one
    // landlord's tenant blocked another's, and it did the phone check by
    // loading every tenant row and normalizing in memory.
    const [landlord, existingUserByEmail, duplicateInOrg] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { firstName: true, lastName: true, email: true },
      }),
      this.prisma.user.findUnique({
        where: { email },
        select: { id: true, deletedAt: true, userType: true },
      }),
      this.prisma.tenant.findFirst({
        where: { OR: [{ email }, { phone }] },
        select: { id: true, email: true, phone: true },
      }),
    ]);

    if (duplicateInOrg) {
      throw new ConflictException(
        duplicateInOrg.email === email
          ? 'A tenant with this email already exists in this organization'
          : 'A tenant with this phone number already exists in this organization',
      );
    }

    // A portal login is unique platform-wide, so a person already renting from
    // another landlord keeps their single account. The tenant row is created
    // unlinked and POST /tenants/:id/invite attaches the login — which is why
    // the same email is permitted in a second organization.
    const reuseExistingTenantAccount =
      existingUserByEmail?.userType === UserType.TENANT &&
      !existingUserByEmail.deletedAt;

    if (existingUserByEmail && !reuseExistingTenantAccount) {
      throw new ConflictException(
        existingUserByEmail.deletedAt
          ? 'This email is already reserved by an archived account'
          : 'This email is already used by another account',
      );
    }

    const temporaryPassword = crypto.randomBytes(24).toString('base64url');
    const passwordHash = await bcrypt.hash(
      temporaryPassword,
      AUTH_CONSTANTS.PASSWORD.SALT_ROUNDS,
    );
    const setupToken = crypto
      .randomBytes(AUTH_CONSTANTS.TOKEN.PASSWORD_RESET_LENGTH)
      .toString('hex');
    const setupTokenExpires = new Date(
      Date.now() + AUTH_CONSTANTS.EXPIRATION.EMAIL_VERIFICATION,
    );

    const tenant = await this.prisma.$transaction(async (tx) => {
      // Only provision a login when this person has none yet. tenant.userId is
      // unique, so an existing account cannot be attached to a second tenant
      // row here — the invite endpoint owns that link.
      const tenantUser = reuseExistingTenantAccount
        ? null
        : await tx.user.create({
            data: {
              email,
              password: passwordHash,
              firstName,
              lastName,
              role: 'USER',
              userType: UserType.TENANT,
              phone,
              isActive: false,
              resetPasswordToken: setupToken,
              resetPasswordExpires: setupTokenExpires,
            },
            select: { id: true },
          });

      const createdTenant = await tx.tenant.create({
        data: {
          propertyGroupId: pgId,
          firstName,
          lastName,
          phone,
          email,
          emergencyContact: (dto.emergencyContact ?? undefined) as
            Prisma.InputJsonValue | undefined,
          status: 'ACTIVE',
          userId: tenantUser?.id ?? null,
        },
      });

      await createAuditTrail(tx, {
        userId,
        action: AuditAction.INSERT,
        tableName: 'tenants',
        recordId: createdTenant.id,
        newValues: createdTenant,
      });

      return createdTenant;
    });

    const landlordName = [landlord?.firstName, landlord?.lastName]
      .filter(Boolean)
      .join(' ')
      .trim();
    const landlordDisplayName =
      landlordName || landlord?.email || 'your landlord';

    // Nothing to set up when the person already has a portal login.
    if (!reuseExistingTenantAccount) {
      try {
        await this.mailService.sendTenantAccountCreatedByLandlord({
          email,
          tenantFirstName: firstName,
          landlordName: landlordDisplayName,
          setupToken,
        });
      } catch (error) {
        this.logger.error(
          `Tenant created but setup email failed for ${email}`,
          error as Error,
        );
      }
    }

    return tenant;
  }

  /**
   * Lists the organization's tenants.
   *
   * Queries TENANTS by its scope column. v2.1 listed LEASES and projected a
   * tenant out of each one, so a tenant created before their lease existed —
   * a prospect, or anyone added ahead of signing — was invisible to their own
   * organization. It also paginated in memory after fetching every row.
   */
  async findAll(
    pgId: string,
    pagination: PaginationDto,
    status?: string,
    allowed: AllowedProperties = null,
  ) {
    const { page = 1, limit = 20 } = pagination;
    const skip = (page - 1) * limit;

    const where = {
      ...(status ? { status: status as TenantStatus } : {}),
      ...propertyWhere.tenant(allowed),
    };

    const [total, tenants] = await Promise.all([
      this.prisma.tenant.count({ where }),
      this.prisma.tenant.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        skip,
        take: limit,
        include: {
          // Live leases first, so the caller can show the current unit or bed
          // without a second round trip.
          leases: {
            // A restricted member sees only the leases on their properties,
            // even for a tenant who also rents elsewhere in the organization.
            where: propertyWhere.lease(allowed),
            orderBy: [{ status: 'asc' }, { startDate: 'desc' }],
            select: {
              id: true,
              leaseNumber: true,
              status: true,
              startDate: true,
              endDate: true,
              unit: {
                select: {
                  id: true,
                  unitName: true,
                  occupancyMode: true,
                  property: { select: { id: true, propertyName: true } },
                },
              },
              unitSlot: { select: { id: true, slotLabel: true } },
            },
          },
        },
      }),
    ]);

    const data = tenants.map((tenant) => ({
      ...tenant,
      activeLease:
        tenant.leases.find((lease) => lease.status === 'ACTIVE') ??
        tenant.leases.find((lease) => lease.status === 'PENDING_MOVE_IN'),
    }));

    const meta: PaginationMeta = { page, limit, total };
    return { data, meta };
  }

  async findOne(
    pgId: string,
    tenantId: string,
    allowed: AllowedProperties = null,
  ) {
    await this.assertTenantVisible(tenantId, allowed);
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      include: {
        leases: {
          // The totals below are computed from these leases, so narrowing them
          // narrows the money figures too.
          where: propertyWhere.lease(allowed),
          orderBy: [{ startDate: 'desc' }],
          include: {
            unit: {
              select: {
                unitName: true,
                floorNumber: true,
                occupancyMode: true,
                property: { select: { id: true, propertyName: true } },
              },
            },
            unitSlot: { select: { id: true, slotLabel: true } },
          },
        },
      },
    });
    if (!tenant) {
      throw new NotFoundException('Tenant not found');
    }

    const leaseIds = tenant.leases.map((lease) => lease.id);

    // Billed and received are separate figures now: what was invoiced comes
    // from INVOICES, what arrived comes from PAYMENTS, and the outstanding
    // balance is the generated column read through the view.
    const [billed, received, outstanding, overdueCount, deposit] =
      await Promise.all([
        this.prisma.invoice.aggregate({
          where: { leaseId: { in: leaseIds }, status: { not: 'VOID' } },
          _sum: { total: true },
        }),
        this.prisma.payment.aggregate({
          where: { leaseId: { in: leaseIds }, status: 'CONFIRMED' },
          _sum: { amount: true },
        }),
        this.prisma.invoiceBalanceView.aggregate({
          where: {
            leaseId: { in: leaseIds },
            status: { in: ['ISSUED', 'PARTIAL', 'OVERDUE'] },
          },
          _sum: { balance: true },
        }),
        this.prisma.invoice.count({
          where: { leaseId: { in: leaseIds }, status: 'OVERDUE' },
        }),
        this.prisma.depositLedger.aggregate({
          where: { leaseId: { in: leaseIds } },
          _sum: { amount: true },
        }),
      ]);

    return {
      ...tenant,
      invoiceSummary: {
        totalBilled: Number(billed._sum.total ?? 0),
        totalPaid: Number(received._sum.amount ?? 0),
        outstanding: Number(outstanding._sum.balance ?? 0),
        overdueCount,
      },
      depositBalance: Number(deposit._sum.amount ?? 0),
    };
  }

  async update(
    pgId: string,
    tenantId: string,
    userId: string,
    dto: UpdateTenantDto,
    allowed: AllowedProperties = null,
  ) {
    await this.assertTenantVisible(tenantId, allowed);
    const tenant = await this.prisma.tenant.findFirst({
      where: {
        id: tenantId,
        deletedAt: null,
      },
    });
    if (!tenant) {
      throw new NotFoundException('Tenant not found');
    }
    const oldValues = { ...tenant };
    const updated = await this.prisma.tenant.update({
      where: { id: tenantId },
      data: {
        ...(dto.phone != null && { phone: dto.phone }),
        ...(dto.status != null && { status: dto.status }),
        ...(dto.internalNotes != null && { internalNotes: dto.internalNotes }),
      },
    });
    await createAuditTrail(this.prisma, {
      userId,
      action: AuditAction.UPDATE,
      tableName: 'tenants',
      recordId: tenantId,
      oldValues: oldValues,
      newValues: updated as unknown as Prisma.InputJsonValue,
    });
    return updated;
  }

  async remove(
    pgId: string,
    tenantId: string,
    userId: string,
    allowed: AllowedProperties = null,
  ) {
    await this.assertTenantVisible(tenantId, allowed);
    const tenant = await this.prisma.tenant.findFirst({
      where: {
        id: tenantId,
        deletedAt: null,
      },
    });
    if (!tenant) {
      throw new NotFoundException('Tenant not found');
    }

    const activeLease = await this.prisma.lease.findFirst({
      where: { tenantId, status: 'ACTIVE', deletedAt: null },
      select: { id: true },
    });
    if (activeLease) {
      throw new ConflictException('Cannot delete tenant with ACTIVE lease');
    }

    await this.prisma.tenant.update({
      where: { id: tenantId },
      data: { deletedAt: new Date() },
    });

    await createAuditTrail(this.prisma, {
      userId,
      action: AuditAction.DELETE,
      tableName: 'tenants',
      recordId: tenantId,
      oldValues: tenant as unknown as Prisma.InputJsonValue,
    });
  }

  /**
   * A tenant is not tied to a property, so a restricted member may act on one
   * only if the tenant has a lease on an allowed property or has no lease yet.
   * Reported as not found, so it does not confirm the tenant exists.
   */
  private async assertTenantVisible(
    tenantId: string,
    allowed: AllowedProperties,
  ): Promise<void> {
    if (allowed === null) return;
    const visible = await this.prisma.tenant.count({
      where: { id: tenantId, ...propertyWhere.tenant(allowed) },
    });
    if (visible === 0) throw new NotFoundException('Tenant not found');
  }
}
