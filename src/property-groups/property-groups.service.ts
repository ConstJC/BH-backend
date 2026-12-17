import {
  Injectable,
  Logger,
  ConflictException,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditAction, Prisma, UserType } from '../generated/prisma/client';
import { createAuditTrail } from '../common/helpers/audit.helper';
import { CreatePropertyGroupDto } from './dto/create-property-group.dto';
import { UpdatePropertyGroupDto } from './dto/update-property-group.dto';
import { InviteMemberDto } from './dto/invite-member.dto';
import { UpdateMemberRoleDto } from './dto/update-member-role.dto';
import { MailService } from '../mail/mail.service';
import { AUTH_CONSTANTS } from '../auth/constants/auth.constants';
import { AccessControlService } from '../access-control/access-control.service';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';

function formatPgCode(pgNumber: number) {
  return `PG-${String(pgNumber).padStart(3, '0')}`;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function deriveNameFromEmail(email: string): {
  firstName: string;
  lastName: string;
} {
  const localPart = email.split('@')[0] ?? '';
  const words = localPart
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const [firstWord, ...restWords] = words;
  const firstName =
    firstWord && firstWord.length > 0
      ? firstWord.charAt(0).toUpperCase() + firstWord.slice(1).toLowerCase()
      : 'Invited';
  const lastRaw = restWords.join(' ');
  const lastName =
    lastRaw.length > 0
      ? lastRaw.charAt(0).toUpperCase() + lastRaw.slice(1).toLowerCase()
      : 'Member';

  return { firstName, lastName };
}

@Injectable()
export class PropertyGroupsService {
  private readonly logger = new Logger(PropertyGroupsService.name);

  constructor(
    private prisma: PrismaService,
    private mailService: MailService,
    private accessControlService: AccessControlService,
  ) {}

  async create(userId: string, dto: CreatePropertyGroupDto) {
    const ownerRole = await this.prisma.orgRole.findFirst({
      where: { code: 'OWNER', deletedAt: null },
    });
    if (!ownerRole) {
      throw new Error('OWNER org role not found. Run seed.');
    }
    const freePlan = await this.prisma.subscriptionPlan.findFirst({
      where: { planName: 'Free', deletedAt: null },
    });
    if (!freePlan) {
      throw new Error('Free subscription plan not found. Run seed.');
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const group = await tx.propertyGroup.create({
        data: {
          groupName: dto.groupName,
          currencyCode: dto.currencyCode ?? 'PHP',
          timezone: dto.timezone ?? 'Asia/Manila',
          createdBy: userId,
        },
      });
      // The creator is a member immediately, not a pending invitee —
      // OrgScopeGuard rejects a membership whose acceptedAt is still null.
      const now = new Date();
      await tx.propertyGroupMember.create({
        data: {
          propertyGroupId: group.id,
          userId,
          roleId: ownerRole.id,
          invitedAt: now,
          acceptedAt: now,
        },
      });

      // Provision the trial or Free plan up front, so a new org always has a
      // subscription to read limits and entitlements from.
      const trialEndsAt =
        freePlan.trialDays > 0
          ? new Date(now.getTime() + freePlan.trialDays * 86_400_000)
          : null;
      const periodEnd = new Date(now);
      periodEnd.setMonth(periodEnd.getMonth() + 1);

      await tx.subscription.create({
        data: {
          propertyGroupId: group.id,
          subscriptionPlanId: freePlan.id,
          status: trialEndsAt ? 'TRIALING' : 'ACTIVE',
          provisioningMode: 'SELF_SERVE',
          currentPeriodStart: now,
          currentPeriodEnd: periodEnd,
          trialEndsAt,
          events: {
            create: {
              eventType: 'CREATED',
              toPlanId: freePlan.id,
              effectiveAt: now,
              actorUserId: userId,
            },
          },
        },
      });
      await createAuditTrail(tx, {
        userId,
        action: AuditAction.INSERT,
        tableName: 'property_groups',
        recordId: group.id,
        newValues: {
          groupName: group.groupName,
          currencyCode: group.currencyCode,
          timezone: group.timezone,
        },
      });
      return group;
    });

    const withSubscription = await this.prisma.propertyGroup.findUnique({
      where: { id: result.id },
      include: {
        subscriptions: {
          where: { status: 'ACTIVE', deletedAt: null },
          take: 1,
          include: { subscriptionPlan: true },
        },
      },
    });
    if (!withSubscription) {
      return null;
    }
    return {
      ...withSubscription,
      pgCode: formatPgCode(withSubscription.pgNumber),
    };
  }

  async findAll(userId: string) {
    const members = await this.prisma.propertyGroupMember.findMany({
      where: { userId, deletedAt: null },
      include: {
        propertyGroup: true,
        role: true,
      },
    });
    const groupIds = members.map((m) => m.propertyGroupId);
    const subscriptions = await this.prisma.subscription.findMany({
      where: {
        propertyGroupId: { in: groupIds },
        status: 'ACTIVE',
        deletedAt: null,
      },
      include: { subscriptionPlan: true },
    });
    const subByPg = new Map(subscriptions.map((s) => [s.propertyGroupId, s]));
    return members.map((m) => ({
      id: m.propertyGroup.id,
      pgNumber: m.propertyGroup.pgNumber,
      pgCode: formatPgCode(m.propertyGroup.pgNumber),
      groupName: m.propertyGroup.groupName,
      currencyCode: m.propertyGroup.currencyCode,
      timezone: m.propertyGroup.timezone,
      subscription: subByPg.get(m.propertyGroupId)
        ? {
            status: subByPg.get(m.propertyGroupId)!.status,
            plan: {
              planName: subByPg.get(m.propertyGroupId)!.subscriptionPlan
                .planName,
              unitLimit: subByPg.get(m.propertyGroupId)!.subscriptionPlan
                .unitLimit,
            },
          }
        : null,
    }));
  }

  async update(id: string, userId: string, dto: UpdatePropertyGroupDto) {
    const group = await this.prisma.propertyGroup.findFirst({
      where: { id, deletedAt: null },
    });
    if (!group) {
      throw new NotFoundException('Property group not found');
    }
    const oldValues = { ...group };
    const updated = await this.prisma.propertyGroup.update({
      where: { id },
      data: {
        ...(dto.groupName != null && { groupName: dto.groupName }),
        ...(dto.timezone != null && { timezone: dto.timezone }),
        ...(dto.currencyCode != null && { currencyCode: dto.currencyCode }),
      },
    });
    await createAuditTrail(this.prisma, {
      userId,
      action: AuditAction.UPDATE,
      tableName: 'property_groups',
      recordId: id,
      oldValues: oldValues,
      newValues: updated as unknown as Prisma.InputJsonValue,
    });
    return updated;
  }

  async findMembers(propertyGroupId: string) {
    const members = await this.prisma.propertyGroupMember.findMany({
      where: { propertyGroupId, deletedAt: null },
      include: {
        user: {
          select: { id: true, email: true, firstName: true, lastName: true },
        },
        role: { select: { code: true, name: true } },
      },
    });
    return members.map((m) => ({
      id: m.id,
      user: m.user,
      role: m.role,
    }));
  }

  async addMember(
    propertyGroupId: string,
    userId: string,
    dto: InviteMemberDto,
  ) {
    const email = normalizeEmail(dto.email);
    const [orgRole, propertyGroup, invitingUser, existingUser] =
      await Promise.all([
        this.prisma.orgRole.findFirst({
          where: { code: dto.roleCode, deletedAt: null },
        }),
        this.prisma.propertyGroup.findFirst({
          where: { id: propertyGroupId, deletedAt: null },
          select: { id: true, groupName: true },
        }),
        this.prisma.user.findUnique({
          where: { id: userId },
          select: { firstName: true, lastName: true, email: true },
        }),
        this.prisma.user.findUnique({
          where: { email },
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            deletedAt: true,
            userType: true,
          },
        }),
      ]);

    if (!orgRole) {
      throw new BadRequestException('Invalid roleCode');
    }
    if (!propertyGroup) {
      throw new NotFoundException('Property group not found');
    }
    if (existingUser?.deletedAt) {
      throw new ConflictException('User account is archived');
    }
    if (existingUser?.userType === UserType.TENANT) {
      throw new ConflictException(
        'Tenant accounts cannot be added as property group members',
      );
    }

    const existingMember = existingUser?.id
      ? await this.prisma.propertyGroupMember.findFirst({
          where: {
            propertyGroupId,
            deletedAt: null,
            userId: existingUser.id,
          },
        })
      : null;
    if (existingUser?.id && existingMember) {
      throw new ConflictException('User is already a member');
    }

    if (existingUser?.id) {
      const member = await this.prisma.propertyGroupMember.create({
        data: {
          propertyGroupId,
          userId: existingUser.id,
          roleId: orgRole.id,
        },
        include: {
          user: {
            select: { id: true, email: true, firstName: true, lastName: true },
          },
          role: { select: { code: true, name: true } },
        },
      });
      await createAuditTrail(this.prisma, {
        userId,
        action: AuditAction.INSERT,
        tableName: 'property_group_members',
        recordId: member.id,
        newValues: { email, roleCode: dto.roleCode },
      });
      return member;
    }

    const { firstName, lastName } = deriveNameFromEmail(email);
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

    const invitedMember = await this.prisma.$transaction(async (tx) => {
      const invitedUser = await tx.user.create({
        data: {
          email,
          password: passwordHash,
          firstName,
          lastName,
          role: 'USER',
          userType: UserType.LANDLORD,
          isActive: false,
          resetPasswordToken: setupToken,
          resetPasswordExpires: setupTokenExpires,
        },
        select: { id: true },
      });

      const member = await tx.propertyGroupMember.create({
        data: {
          propertyGroupId,
          userId: invitedUser.id,
          roleId: orgRole.id,
        },
        include: {
          user: {
            select: { id: true, email: true, firstName: true, lastName: true },
          },
          role: { select: { code: true, name: true } },
        },
      });

      await createAuditTrail(tx, {
        userId,
        action: AuditAction.INSERT,
        tableName: 'property_group_members',
        recordId: member.id,
        newValues: {
          email,
          roleCode: dto.roleCode,
          invited: true,
        },
      });

      return member;
    });

    const inviterFullName = [invitingUser?.firstName, invitingUser?.lastName]
      .filter(Boolean)
      .join(' ')
      .trim();
    const inviterDisplayName =
      inviterFullName || invitingUser?.email || 'your landlord';

    try {
      await this.mailService.sendPropertyGroupMemberInvite({
        email,
        invitedFirstName: firstName,
        invitedByName: inviterDisplayName,
        propertyGroupName: propertyGroup.groupName,
        roleCode: dto.roleCode,
        setupToken,
      });
    } catch (error) {
      this.logger.error(
        `Member invite created but email failed for ${email}`,
        error as Error,
      );
    }

    return invitedMember;
  }

  async updateMemberRole(
    propertyGroupId: string,
    memberId: string,
    userId: string,
    dto: UpdateMemberRoleDto,
  ) {
    const member = await this.prisma.propertyGroupMember.findFirst({
      where: { id: memberId, propertyGroupId, deletedAt: null },
      include: { role: true },
    });
    if (!member) {
      throw new NotFoundException('Member not found');
    }
    if (member.userId === userId) {
      throw new BadRequestException('Cannot change your own role');
    }
    const ownerCount = await this.prisma.propertyGroupMember.count({
      where: { propertyGroupId, deletedAt: null, role: { code: 'OWNER' } },
    });
    if (member.role.code === 'OWNER' && ownerCount <= 1) {
      throw new BadRequestException('Cannot demote the last OWNER');
    }
    const newRole = await this.prisma.orgRole.findFirst({
      where: { code: dto.roleCode, deletedAt: null },
    });
    if (!newRole) {
      throw new BadRequestException('Invalid roleCode');
    }
    const updated = await this.prisma.propertyGroupMember.update({
      where: { id: memberId },
      data: { roleId: newRole.id },
      include: {
        user: {
          select: { id: true, email: true, firstName: true, lastName: true },
        },
        role: { select: { code: true, name: true } },
      },
    });
    await createAuditTrail(this.prisma, {
      userId,
      action: AuditAction.UPDATE,
      tableName: 'property_group_members',
      recordId: memberId,
      oldValues: { roleCode: member.role.code },
      newValues: { roleCode: dto.roleCode },
    });
    return updated;
  }

  async removeMember(
    propertyGroupId: string,
    memberId: string,
    userId: string,
  ) {
    const member = await this.prisma.propertyGroupMember.findFirst({
      where: { id: memberId, propertyGroupId, deletedAt: null },
      include: { role: true },
    });
    if (!member) {
      throw new NotFoundException('Member not found');
    }
    const ownerCount = await this.prisma.propertyGroupMember.count({
      where: { propertyGroupId, deletedAt: null, role: { code: 'OWNER' } },
    });
    if (member.role.code === 'OWNER' && ownerCount <= 1) {
      throw new BadRequestException('Cannot remove the last OWNER');
    }
    await this.prisma.propertyGroupMember.update({
      where: { id: memberId },
      data: { deletedAt: new Date() },
    });
    await createAuditTrail(this.prisma, {
      userId,
      action: AuditAction.DELETE,
      tableName: 'property_group_members',
      recordId: memberId,
      oldValues: { userId: member.userId, roleCode: member.role.code },
    });
  }

  async getSubscription(propertyGroupId: string) {
    const sub = await this.prisma.subscription.findFirst({
      where: { propertyGroupId, status: 'ACTIVE', deletedAt: null },
      include: { subscriptionPlan: true },
    });
    if (!sub) {
      throw new NotFoundException('No active subscription');
    }
    const [properties, units, tenants] = await Promise.all([
      this.prisma.property.count({
        where: { propertyGroupId, deletedAt: null },
      }),
      this.prisma.unit.count({
        where: { property: { propertyGroupId }, deletedAt: null },
      }),
      this.prisma.lease
        .findMany({
          where: {
            propertyGroupId,
            deletedAt: null,
            tenant: { deletedAt: null },
          },
          distinct: ['tenantId'],
          select: { tenantId: true },
        })
        .then((rows) => rows.length),
    ]);

    const access =
      await this.accessControlService.getAccessContext(propertyGroupId);

    return {
      status: sub.status,
      plan: {
        planName: sub.subscriptionPlan.planName,
        propertyLimit: sub.subscriptionPlan.propertyLimit,
        unitLimit: sub.subscriptionPlan.unitLimit,
        unitLimitPerProperty: sub.subscriptionPlan.unitLimitPerProperty,
        tenantLimit: sub.subscriptionPlan.tenantLimit,
        access: {
          menus: access.menus,
          permissions: access.permissions,
        },
      },
      usage: { properties, units, tenants },
    };
  }

  /**
   * Income, occupancy and arrears for the organization dashboard.
   *
   * Money now comes from two tables, because a bill and a receipt are two
   * different things: revenue is the sum of confirmed PAYMENTS (what actually
   * arrived) while arrears is the sum of unpaid INVOICE balances (what is still
   * owed). Under v2.1's single payments table those two numbers could not be
   * told apart.
   *
   * Every figure is aggregated in the database. No endpoint should depend on
   * the client fetching all the rows and reducing them.
   */
  async getOverviewStats(propertyGroupId: string) {
    const thirtyDaysOut = new Date();
    thirtyDaysOut.setDate(thirtyDaysOut.getDate() + 30);
    const now = new Date();
    const monthStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
    );
    const trendStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1),
    );

    const [
      totalProperties,
      unitsByStatus,
      tenantsByStatus,
      activeLeases,
      expiringLeases,
      revenue,
      arrears,
      unpaidInvoices,
      overdueInvoices,
      depositLiability,
      pendingReviewPayments,
      recentPayments,
      recentInvoices,
    ] = await Promise.all([
      this.prisma.property.count({ where: { propertyGroupId } }),
      this.prisma.unit.groupBy({
        by: ['status'],
        where: { propertyGroupId },
        _count: { _all: true },
      }),
      this.prisma.tenant.groupBy({
        by: ['status'],
        where: { propertyGroupId },
        _count: { _all: true },
      }),
      this.prisma.lease.count({ where: { propertyGroupId, status: 'ACTIVE' } }),
      this.prisma.lease.count({
        where: {
          propertyGroupId,
          status: 'ACTIVE',
          endDate: { not: null, lte: thirtyDaysOut },
        },
      }),
      this.prisma.payment.aggregate({
        where: { propertyGroupId, status: 'CONFIRMED' },
        _sum: { amount: true },
      }),
      // Balance is a generated column, so it is read through the view — which
      // also keeps the read inside the scoping extension.
      this.prisma.invoiceBalanceView.aggregate({
        where: {
          propertyGroupId,
          status: { in: ['ISSUED', 'PARTIAL', 'OVERDUE'] },
        },
        _sum: { balance: true },
      }),
      this.prisma.invoice.count({
        where: { propertyGroupId, status: { in: ['ISSUED', 'PARTIAL'] } },
      }),
      this.prisma.invoice.count({
        where: { propertyGroupId, status: 'OVERDUE' },
      }),
      this.prisma.depositLedger.aggregate({
        where: { propertyGroupId },
        _sum: { amount: true },
      }),
      // Tenant-submitted payments waiting for the landlord to confirm.
      this.prisma.payment.count({
        where: { propertyGroupId, status: 'PENDING_REVIEW', deletedAt: null },
      }),
      // Six months of receipts and bills for the collected-vs-billed chart.
      this.prisma.payment.findMany({
        where: {
          propertyGroupId,
          status: 'CONFIRMED',
          deletedAt: null,
          receivedAt: { gte: trendStart },
        },
        select: { receivedAt: true, amount: true },
      }),
      this.prisma.invoice.findMany({
        where: {
          propertyGroupId,
          deletedAt: null,
          status: { in: ['ISSUED', 'PARTIAL', 'PAID', 'OVERDUE'] },
          periodStart: { gte: trendStart },
        },
        select: { periodStart: true, total: true },
      }),
    ]);

    // Oldest first, "YYYY-MM"; months with no activity stay at zero.
    const collectionTrend = Array.from({ length: 6 }, (_, i) => ({
      month: new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5 + i, 1),
      )
        .toISOString()
        .slice(0, 7),
      billed: 0,
      collected: 0,
    }));
    const bucket = (date: Date) =>
      collectionTrend.find((m) => m.month === date.toISOString().slice(0, 7));
    for (const p of recentPayments) {
      const m = bucket(p.receivedAt);
      if (m) m.collected += Number(p.amount);
    }
    for (const inv of recentInvoices) {
      const m = bucket(inv.periodStart);
      if (m) m.billed += Number(inv.total);
    }
    const collectedThisMonth = recentPayments
      .filter((p) => p.receivedAt >= monthStart)
      .reduce((sum, p) => sum + Number(p.amount), 0);

    const countOf = <T extends { _count: { _all: number } }>(
      rows: T[],
      match: (row: T) => boolean,
    ) => rows.filter(match).reduce((sum, row) => sum + row._count._all, 0);

    const totalUnits = countOf(unitsByStatus, () => true);
    // A slotted unit with some beds taken is occupied inventory, which is why
    // PARTIALLY_OCCUPIED belongs on this side of the occupancy ratio.
    const occupiedUnits = countOf(
      unitsByStatus,
      (row) => row.status === 'OCCUPIED' || row.status === 'PARTIALLY_OCCUPIED',
    );

    return {
      totalProperties,
      totalUnits,
      occupiedUnits,
      availableUnits: countOf(
        unitsByStatus,
        (row) => row.status === 'AVAILABLE',
      ),
      reservedUnits: countOf(unitsByStatus, (row) => row.status === 'RESERVED'),
      totalTenants: countOf(tenantsByStatus, () => true),
      activeTenants: countOf(tenantsByStatus, (row) => row.status === 'ACTIVE'),
      activeLeases,
      expiringLeases,
      totalRevenue: Number(revenue._sum.amount ?? 0),
      collectedThisMonth,
      pendingReviewPayments,
      collectionTrend,
      unitStatusCounts: Object.fromEntries(
        unitsByStatus.map((row) => [row.status, row._count._all]),
      ) as Record<string, number>,
      arrears: Number(arrears._sum.balance ?? 0),
      unpaidInvoices,
      overdueInvoices,
      depositLiability: Number(depositLiability._sum.amount ?? 0),
      occupancyRate:
        totalUnits > 0
          ? Math.round((occupiedUnits / totalUnits) * 10000) / 100
          : 0,
    };
  }
}
