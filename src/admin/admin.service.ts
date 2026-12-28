import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  assertSuperAdminRemains,
  hasPermission,
  replaceUserRoles,
  type AdminAccess,
} from './access/admin-access';
import {
  ADMIN_PERMISSION_CODES,
  SUPER_ADMIN_ROLE_CODE,
} from './access/admin-permission-codes';
import {
  AuditAction,
  Prisma,
  UserRole,
  UserType,
  SubscriptionStatus,
  type OrgSuspensionReason,
} from '../generated/prisma/client';
import { createAuditTrail } from '../common/helpers/audit.helper';
import { syncOverLimitFlag } from '../common/entitlements/plan-fit';
import { claimTrial, trialEndFrom } from '../common/entitlements/trial';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { MailService } from '../mail/mail.service';
import { AUTH_CONSTANTS } from '../auth/constants/auth.constants';

type Order = 'asc' | 'desc';

const OWNER_INVITE_TTL_MS = 3 * 24 * 60 * 60 * 1000;

function formatPgCode(pgNumber: number) {
  return `PG-${String(pgNumber).padStart(3, '0')}`;
}

/**
 * Turns a plan name into the stable public slug the pricing page uses.
 * "Business Annual" becomes "business-annual".
 */
/** How a plan is presented and sold, apart from its limits and access. */
interface PlanListingInput {
  compareAtAmount?: number | null;
  trialDays?: number;
  tagline?: string | null;
  highlightLabel?: string | null;
  isPublic?: boolean;
  sortOrder?: number;
}

/** Empty text is no text: stored as null so the pricing card hides the line. */
function blankToNull(value?: string | null) {
  const text = value?.trim();
  return text ? text : null;
}

/** A crossed-out price only means something when it is above the real one. */
function assertCompareAtAbovePrice(
  price: number,
  compareAt: number | null | undefined,
) {
  if (compareAt !== null && compareAt !== undefined && compareAt <= price) {
    throw new BadRequestException(
      'The original price must be higher than the plan price. Clear it if the plan has no discount.',
    );
  }
}

function slugify(name: string) {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * A SYSTEM_ADMIN must have role ADMIN and everyone else role USER. Any other
 * pairing produces an account that signs in but is refused by every screen.
 */
function assertRoleMatchesUserType(role: UserRole, userType: UserType) {
  const expected =
    userType === UserType.SYSTEM_ADMIN ? UserRole.ADMIN : UserRole.USER;
  if (role !== expected) {
    throw new BadRequestException(
      userType === UserType.SYSTEM_ADMIN
        ? 'A system admin must have the ADMIN role'
        : 'Landlords and tenants must have the USER role',
    );
  }
}

function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

type InviteFields = {
  isActive: boolean;
  resetPasswordToken: string | null;
  resetPasswordExpires: Date | null;
};

/** A pending invite = inactive account that still holds a setup token. */
function inviteState(u: InviteFields) {
  if (u.isActive || !u.resetPasswordToken) {
    return { inviteStatus: null, inviteExpiresAt: null };
  }
  const expired =
    !u.resetPasswordExpires || u.resetPasswordExpires < new Date();
  return {
    inviteStatus: expired ? ('EXPIRED' as const) : ('PENDING' as const),
    inviteExpiresAt: u.resetPasswordExpires?.toISOString() ?? null,
  };
}

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(
    private prisma: PrismaService,
    private mailService: MailService,
  ) {}

  private async createPropertyGroupForOwnerTx(
    tx: Prisma.TransactionClient,
    params: {
      actorUserId: string | null;
      ownerUserId?: string;
      groupName: string;
      currencyCode?: string;
      timezone?: string;
    },
  ) {
    const ownerRole = await tx.orgRole.findFirst({
      where: { code: 'OWNER', deletedAt: null },
      select: { id: true },
    });
    if (!ownerRole) {
      throw new BadRequestException('OWNER org role not found. Run seed.');
    }

    const freePlan = await tx.subscriptionPlan.findFirst({
      where: { planName: 'Free', deletedAt: null },
      select: { id: true },
    });
    if (!freePlan) {
      throw new BadRequestException(
        'Default Free subscription plan not found. Run seed.',
      );
    }

    const groupName = params.groupName.trim();
    if (!groupName) {
      throw new BadRequestException('Property group name is required');
    }

    const currencyCode = (params.currencyCode ?? 'PHP').trim().toUpperCase();
    const timezone = (params.timezone ?? 'Asia/Manila').trim();

    // Guarded: `createdBy: undefined` would match every group.
    const existingActiveGroup =
      params.ownerUserId &&
      (await tx.propertyGroup.findFirst({
        where: { createdBy: params.ownerUserId, deletedAt: null },
        select: { id: true },
      }));
    if (existingActiveGroup) {
      throw new BadRequestException(
        'Selected landlord owner already has an active property group',
      );
    }

    const group = await tx.propertyGroup.create({
      data: {
        groupName,
        currencyCode,
        timezone,
        createdBy: params.ownerUserId,
      },
      select: {
        id: true,
        pgNumber: true,
        groupName: true,
        currencyCode: true,
        timezone: true,
      },
    });

    if (params.ownerUserId) {
      await tx.propertyGroupMember.create({
        data: {
          propertyGroupId: group.id,
          userId: params.ownerUserId,
          roleId: ownerRole.id,
          // Not an invite: a pending membership is rejected by OrgScopeGuard.
          acceptedAt: new Date(),
        },
      });
    }

    // Admin-provisioned, so no gateway is involved and the period is set here.
    const now = new Date();
    const periodEnd = new Date(now);
    periodEnd.setMonth(periodEnd.getMonth() + 1);

    await tx.subscription.create({
      data: {
        propertyGroupId: group.id,
        subscriptionPlanId: freePlan.id,
        status: 'ACTIVE',
        provisioningMode: 'ADMIN_ASSIGNED',
        currentPeriodStart: now,
        currentPeriodEnd: periodEnd,
      },
    });

    await createAuditTrail(tx, {
      userId: params.actorUserId,
      action: AuditAction.INSERT,
      tableName: 'property_groups',
      recordId: group.id,
      newValues: {
        groupName: group.groupName,
        currencyCode: group.currencyCode,
        timezone: group.timezone,
        createdBy: params.ownerUserId,
      },
    });

    return group;
  }

  /** Deliberately not held to the plan's account limit: a platform admin decides. */
  private async addCoOwnerTx(
    tx: Prisma.TransactionClient,
    params: { actorUserId: string; userId: string; propertyGroupId: string },
  ) {
    const group = await tx.propertyGroup.findFirst({
      where: { id: params.propertyGroupId, deletedAt: null },
      select: { id: true },
    });
    if (!group) {
      throw new BadRequestException('Property group not found');
    }
    const ownerRole = await tx.orgRole.findFirst({
      where: { code: 'OWNER', deletedAt: null },
      select: { id: true },
    });
    if (!ownerRole) {
      throw new BadRequestException('OWNER org role not found. Run seed.');
    }

    // The first landlord on an ownerless group becomes its owner.
    await tx.propertyGroup.updateMany({
      where: { id: group.id, createdBy: null },
      data: { createdBy: params.userId },
    });

    const member = await tx.propertyGroupMember.create({
      data: {
        propertyGroupId: group.id,
        userId: params.userId,
        roleId: ownerRole.id,
        acceptedAt: new Date(),
      },
      select: { id: true },
    });

    await createAuditTrail(tx, {
      userId: params.actorUserId,
      action: AuditAction.INSERT,
      tableName: 'property_group_members',
      recordId: member.id,
      newValues: {
        propertyGroupId: group.id,
        userId: params.userId,
        role: 'OWNER',
      },
    });
  }

  private mapPropertyGroupSummary(group: {
    id: string;
    pgNumber: number;
    groupName: string;
    currencyCode: string;
    timezone: string;
    createdAt: Date;
    deletedAt: Date | null;
    isSuspended?: boolean;
    suspensionReason?: string | null;
    suspendedAt?: Date | null;
    suspensionNote?: string | null;
    creator: {
      id: string;
      email: string;
      firstName: string;
      lastName: string;
      isActive: boolean;
    } | null;
    members: { id: string }[];
    properties: Array<{
      id: string;
      _count?: { units: number };
      units?: Array<{ id: string }>;
    }>;
    subscriptions: Array<{
      status: SubscriptionStatus;
      currentPeriodEnd: Date | null;
      subscriptionPlan: {
        planName: string;
        unitLimit: number;
        unitLimitPerProperty: number;
        propertyLimit: number;
        tenantLimit: number;
      };
    }>;
  }) {
    const units = group.properties.reduce(
      (sum, p) => sum + (p._count?.units ?? p.units?.length ?? 0),
      0,
    );
    const subscription = group.subscriptions[0];

    return {
      id: group.id,
      pgNumber: group.pgNumber,
      pgCode: formatPgCode(group.pgNumber),
      groupName: group.groupName,
      currencyCode: group.currencyCode,
      timezone: group.timezone,
      // A hold is isSuspended; deletedAt is how older suspensions were stored.
      status: group.deletedAt || group.isSuspended ? 'SUSPENDED' : 'ACTIVE',
      suspension: group.isSuspended
        ? {
            reason: group.suspensionReason ?? null,
            note: group.suspensionNote ?? null,
            suspendedAt: group.suspendedAt?.toISOString() ?? null,
          }
        : null,
      createdAt: group.createdAt.toISOString(),
      owner: group.creator,
      subscription: subscription
        ? {
            planName: subscription.subscriptionPlan.planName,
            status: subscription.status as unknown as string,
            expiresAt: subscription.currentPeriodEnd
              ? subscription.currentPeriodEnd.toISOString()
              : null,
            maxUnits: subscription.subscriptionPlan.unitLimit,
            maxUnitsPerProperty:
              subscription.subscriptionPlan.unitLimitPerProperty,
            maxProperties: subscription.subscriptionPlan.propertyLimit,
            maxTenants: subscription.subscriptionPlan.tenantLimit,
          }
        : {
            planName: 'UNKNOWN',
            status: 'EXPIRED',
            expiresAt: null,
            maxUnits: 0,
            maxUnitsPerProperty: 0,
            maxProperties: 0,
            maxTenants: 0,
          },
      _count: {
        properties: group.properties.length,
        units,
        members: group.members.length,
      },
    };
  }

  private async resolveCatalogCodes(data: {
    menuCodes?: string[];
    permissionCodes?: string[];
  }) {
    const menuCodes = data.menuCodes ?? [];
    const permissionCodes = data.permissionCodes ?? [];

    const [menus, permissions] = await Promise.all([
      this.prisma.featureMenu.findMany({
        where: {
          code: { in: menuCodes },
          deletedAt: null,
        },
        select: { id: true, code: true },
      }),
      this.prisma.featurePermission.findMany({
        where: {
          code: { in: permissionCodes },
          deletedAt: null,
        },
        select: { id: true, code: true },
      }),
    ]);

    const missingMenus = menuCodes.filter(
      (code) => !menus.some((menu) => menu.code === code),
    );
    if (missingMenus.length > 0) {
      throw new BadRequestException(
        `Unknown menu codes: ${missingMenus.join(', ')}`,
      );
    }

    const missingPermissions = permissionCodes.filter(
      (code) => !permissions.some((permission) => permission.code === code),
    );
    if (missingPermissions.length > 0) {
      throw new BadRequestException(
        `Unknown permission codes: ${missingPermissions.join(', ')}`,
      );
    }

    return { menus, permissions };
  }

  private async listPlanEntitlements(planId: string) {
    const [menus, permissions] = await Promise.all([
      this.prisma.subscriptionPlanMenu.findMany({
        where: {
          subscriptionPlanId: planId,
          deletedAt: null,
          isEnabled: true,
          menu: { deletedAt: null },
        },
        orderBy: [{ menu: { sortOrder: 'asc' } }, { menu: { label: 'asc' } }],
        select: { menu: { select: { code: true } } },
      }),
      this.prisma.subscriptionPlanPermission.findMany({
        where: {
          subscriptionPlanId: planId,
          deletedAt: null,
          isEnabled: true,
          permission: { deletedAt: null },
        },
        orderBy: [
          { permission: { moduleCode: 'asc' } },
          { permission: { action: 'asc' } },
        ],
        select: { permission: { select: { code: true } } },
      }),
    ]);

    return {
      menuCodes: menus.map((row) => row.menu.code),
      permissionCodes: permissions.map((row) => row.permission.code),
    };
  }

  private mapPlanWithAccess(
    plan: {
      id: string;
      planName: string;
      priceAmount: number | { toString: () => string };
      propertyLimit: number;
      unitLimit: number;
      unitLimitPerProperty: number;
      tenantLimit: number;
      memberLimit: number;
      billingInterval: string;
      trialDays: number;
      compareAtAmount: number | { toString: () => string } | null;
      tagline: string | null;
      highlightLabel: string | null;
      isPublic: boolean;
      sortOrder: number;
      createdAt: Date;
      updatedAt: Date;
      deletedAt: Date | null;
    },
    access: { menuCodes: string[]; permissionCodes: string[] },
  ) {
    return {
      id: plan.id,
      name: plan.planName,
      priceAmount: Number(plan.priceAmount),
      maxUnits: plan.unitLimit,
      maxUnitsPerProperty: plan.unitLimitPerProperty,
      maxProperties: plan.propertyLimit,
      maxTenants: plan.tenantLimit,
      maxMembers: plan.memberLimit,
      billingInterval: plan.billingInterval,
      trialDays: plan.trialDays,
      compareAtAmount:
        plan.compareAtAmount === null ? null : Number(plan.compareAtAmount),
      tagline: plan.tagline,
      highlightLabel: plan.highlightLabel,
      isPublic: plan.isPublic,
      sortOrder: plan.sortOrder,
      menuCodes: access.menuCodes,
      permissionCodes: access.permissionCodes,
      status: plan.deletedAt ? 'SUSPENDED' : 'ACTIVE',
      createdAt: plan.createdAt.toISOString(),
      updatedAt: plan.updatedAt.toISOString(),
    };
  }

  async getUsers(params: {
    page: number;
    limit: number;
    userType?: UserType;
    isActive?: boolean;
    search?: string;
    sort?: string;
    order?: Order;
  }) {
    const { page, limit, userType, isActive, search, sort, order } = params;
    const skip = (page - 1) * limit;

    const where: Record<string, unknown> = { deletedAt: null };
    if (userType) where.userType = userType;
    if (typeof isActive === 'boolean') where.isActive = isActive;
    if (search?.trim()) {
      where.OR = [
        { email: { contains: search.trim(), mode: 'insensitive' } },
        { firstName: { contains: search.trim(), mode: 'insensitive' } },
        { lastName: { contains: search.trim(), mode: 'insensitive' } },
      ];
    }

    const orderBy =
      sort === 'createdAt'
        ? { createdAt: order ?? 'desc' }
        : { createdAt: 'desc' as const };

    const [users, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        skip,
        take: limit,
        orderBy,
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          role: true,
          userType: true,
          isActive: true,
          isEmailVerified: true,
          phone: true,
          createdAt: true,
          resetPasswordToken: true,
          resetPasswordExpires: true,
          accessRoles: {
            select: { role: { select: { id: true, code: true, name: true } } },
          },
        },
      }),
      this.prisma.user.count({ where }),
    ]);

    const pgCountMap = new Map<string, number>();
    if (users.length) {
      const pgRows = await this.prisma.propertyGroup.findMany({
        where: { deletedAt: null, createdBy: { in: users.map((u) => u.id) } },
        select: { createdBy: true },
      });
      for (const r of pgRows) {
        pgCountMap.set(r.createdBy!, (pgCountMap.get(r.createdBy!) ?? 0) + 1);
      }
    }

    return {
      data: users.map(
        ({ resetPasswordToken, resetPasswordExpires, accessRoles, ...u }) => ({
          ...u,
          accessRoles: accessRoles.map((r) => r.role),
          ...inviteState({
            isActive: u.isActive,
            resetPasswordToken,
            resetPasswordExpires,
          }),
          createdAt: u.createdAt.toISOString(),
          lastLoginAt: null as string | null,
          _count: { propertyGroups: pgCountMap.get(u.id) ?? 0 },
        }),
      ),
      meta: { total, page, limit },
    };
  }

  async createUser(
    currentUserId: string,
    data: {
      firstName: string;
      lastName: string;
      email: string;
      /** true (default): email a setup link. false: create with `password`, no email. */
      sendInvite?: boolean;
      password?: string;
      role?: UserRole;
      userType: UserType;
      isActive?: boolean;
      phone?: string;
      /** Team roles, for RentHub team members only. At least one is required. */
      accessRoleIds?: string[];
      propertyGroup?: {
        groupName: string;
        currencyCode?: string;
        timezone?: string;
      };
      /** Join this existing business as a co-owner instead of creating one. */
      propertyGroupId?: string;
    },
    actorAccess: AdminAccess,
  ) {
    const email = normalizeEmail(data.email);
    const firstName = data.firstName.trim();
    const lastName = data.lastName.trim();
    const phone = data.phone?.trim() || null;
    assertRoleMatchesUserType(
      data.role ??
        (data.userType === UserType.SYSTEM_ADMIN
          ? UserRole.ADMIN
          : UserRole.USER),
      data.userType,
    );
    const isLandlord = data.userType === UserType.LANDLORD;

    const isTeamMember = data.userType === UserType.SYSTEM_ADMIN;
    const accessRoleIds = data.accessRoleIds ?? [];
    if (isTeamMember) {
      if (
        !hasPermission(actorAccess, ADMIN_PERMISSION_CODES.USER_ASSIGN_ROLE)
      ) {
        throw new ForbiddenException(
          'Your team role cannot create RentHub team members',
        );
      }
      if (!accessRoleIds.length) {
        throw new BadRequestException(
          'Choose at least one team role for a RentHub team member',
        );
      }
    } else if (accessRoleIds.length) {
      throw new BadRequestException(
        'Team roles are only for RentHub team members',
      );
    }

    if (!isLandlord && (data.propertyGroup || data.propertyGroupId)) {
      throw new BadRequestException(
        'Property group can only be provided for LANDLORD userType',
      );
    }
    if (data.propertyGroup && data.propertyGroupId) {
      throw new BadRequestException(
        'Create a property group or choose one, not both',
      );
    }
    // Joining hands over an organization that already holds data.
    if (
      data.propertyGroupId &&
      !hasPermission(actorAccess, ADMIN_PERMISSION_CODES.ORG_EDIT)
    ) {
      throw new ForbiddenException(
        'Your team role cannot add owners to an existing property group',
      );
    }

    const existing = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (existing) {
      throw new BadRequestException('Email already exists');
    }

    const sendInvite = data.sendInvite !== false;
    if (!sendInvite && !data.password) {
      throw new BadRequestException(
        'A password is required when no setup email is sent',
      );
    }
    // Invite: the account gets a random password nobody knows, and the person
    // sets their own through the emailed link. Direct: the admin's password.
    const passwordHash = await bcrypt.hash(
      sendInvite ? crypto.randomBytes(32).toString('hex') : data.password!,
      12,
    );

    const created = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email,
          password: passwordHash,
          firstName,
          lastName,
          role:
            data.role ??
            (data.userType === UserType.SYSTEM_ADMIN
              ? UserRole.ADMIN
              : UserRole.USER),
          userType: data.userType,
          phone,
          isActive: data.isActive ?? true,
          isEmailVerified: true,
        },
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          role: true,
          userType: true,
          isActive: true,
          isEmailVerified: true,
          phone: true,
          createdAt: true,
        },
      });

      await createAuditTrail(tx, {
        userId: currentUserId,
        action: AuditAction.INSERT,
        tableName: 'users',
        recordId: user.id,
        newValues: {
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          role: user.role,
          userType: user.userType,
          isActive: user.isActive,
        },
      });

      if (isTeamMember) {
        await replaceUserRoles(tx, {
          actorId: currentUserId,
          actor: actorAccess,
          targetUserId: user.id,
          roleIds: accessRoleIds,
        });
      }

      let propertyGroupId: string | null = null;
      if (data.propertyGroupId) {
        await this.addCoOwnerTx(tx, {
          actorUserId: currentUserId,
          userId: user.id,
          propertyGroupId: data.propertyGroupId,
        });
        propertyGroupId = data.propertyGroupId;
      } else if (data.propertyGroup) {
        const group = await this.createPropertyGroupForOwnerTx(tx, {
          actorUserId: currentUserId,
          ownerUserId: user.id,
          groupName: data.propertyGroup.groupName,
          currencyCode: data.propertyGroup.currencyCode,
          timezone: data.propertyGroup.timezone,
        });
        propertyGroupId = group.id;
      }

      return { user, propertyGroupId };
    });

    // The account exists either way; a failed send is recoverable with "Resend invite".
    let inviteEmailSent = false;
    if (sendInvite) {
      try {
        await this.issueInvite(created.user.id);
        inviteEmailSent = true;
      } catch {
        inviteEmailSent = false;
      }
    }

    return {
      id: created.user.id,
      email: created.user.email,
      firstName: created.user.firstName,
      lastName: created.user.lastName,
      role: created.user.role,
      userType: created.user.userType,
      isActive: created.user.isActive,
      isEmailVerified: created.user.isEmailVerified,
      phone: created.user.phone,
      createdAt: created.user.createdAt.toISOString(),
      lastLoginAt: null,
      inviteEmailSent,
      inviteRequested: sendInvite,
      accessRoles: await this.rolesOf(created.user.id),
      _count: { propertyGroups: created.propertyGroupId ? 1 : 0 },
    };
  }

  async updateUser(
    currentUserId: string,
    id: string,
    data: {
      isActive?: boolean;
      userType?: UserType;
      role?: UserRole;
      firstName?: string;
      lastName?: string;
      phone?: string;
      email?: string;
      accessRoleIds?: string[];
    },
    actorAccess: AdminAccess,
  ) {
    if (id === currentUserId && data.isActive === false) {
      throw new BadRequestException('Cannot disable your own account');
    }

    const user = await this.prisma.user.findUnique({
      where: { id, deletedAt: null },
    });
    if (!user) throw new NotFoundException('User not found');

    if (
      id === currentUserId &&
      ((data.role && data.role !== user.role) ||
        (data.userType && data.userType !== user.userType))
    ) {
      throw new BadRequestException('Cannot change your own role or user type');
    }

    if (data.role || data.userType) {
      assertRoleMatchesUserType(
        data.role ?? user.role,
        data.userType ?? user.userType,
      );
    }

    // Team roles. Only a Super Admin may touch a Super Admin; nobody changes
    // their own roles; roles exist only for RentHub team members.
    const held = await this.prisma.userAccessRole.findMany({
      where: { userId: id },
      select: { roleId: true, role: { select: { code: true } } },
    });
    const targetIsSuper = held.some(
      (h) => h.role.code === SUPER_ADMIN_ROLE_CODE,
    );
    if (targetIsSuper && !actorAccess.isSuper) {
      throw new ForbiddenException(
        'Only a Super Admin can change a Super Admin',
      );
    }
    const finalType = data.userType ?? user.userType;
    let rolesToSet: string[] | null = null;
    if (finalType === UserType.SYSTEM_ADMIN) {
      if (data.accessRoleIds !== undefined) {
        if (!data.accessRoleIds.length) {
          throw new BadRequestException(
            'A RentHub team member needs at least one team role',
          );
        }
        rolesToSet = data.accessRoleIds;
      } else if (user.userType !== UserType.SYSTEM_ADMIN) {
        throw new BadRequestException(
          'Choose at least one team role for a RentHub team member',
        );
      }
    } else {
      if (data.accessRoleIds?.length) {
        throw new BadRequestException(
          'Team roles are only for RentHub team members',
        );
      }
      if (user.userType === UserType.SYSTEM_ADMIN) rolesToSet = [];
    }
    if (rolesToSet !== null) {
      if (
        !hasPermission(actorAccess, ADMIN_PERMISSION_CODES.USER_ASSIGN_ROLE)
      ) {
        throw new ForbiddenException('Your team role cannot assign team roles');
      }
      if (id === currentUserId) {
        const same =
          rolesToSet.length === held.length &&
          rolesToSet.every((r) => held.some((h) => h.roleId === r));
        if (!same) {
          throw new BadRequestException('Cannot change your own team roles');
        }
        rolesToSet = null;
      }
    }

    const newEmail = data.email ? normalizeEmail(data.email) : undefined;
    const emailChanged = !!newEmail && newEmail !== user.email;
    if (emailChanged) {
      // Changing a live account's login email is not an admin edit.
      if (inviteState(user).inviteStatus === null) {
        throw new BadRequestException(
          'Email can only be changed while the invitation is still pending',
        );
      }
      const taken = await this.prisma.user.findUnique({
        where: { email: newEmail },
        select: { id: true },
      });
      if (taken) throw new BadRequestException('Email already exists');
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.user.update({
        where: { id },
        data: {
          ...(typeof data.isActive === 'boolean'
            ? { isActive: data.isActive }
            : {}),
          ...(data.userType ? { userType: data.userType } : {}),
          ...(data.role ? { role: data.role } : {}),
          ...(data.firstName ? { firstName: data.firstName.trim() } : {}),
          ...(data.lastName ? { lastName: data.lastName.trim() } : {}),
          ...(data.phone !== undefined
            ? { phone: data.phone.trim() || null }
            : {}),
          ...(emailChanged ? { email: newEmail } : {}),
        },
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          role: true,
          userType: true,
          isActive: true,
          isEmailVerified: true,
          phone: true,
          createdAt: true,
          resetPasswordToken: true,
          resetPasswordExpires: true,
        },
      });
      if (rolesToSet !== null) {
        await replaceUserRoles(tx, {
          actorId: currentUserId,
          actor: actorAccess,
          targetUserId: id,
          roleIds: rolesToSet,
        });
      } else if (targetIsSuper && data.isActive === false) {
        // Blocking sign-in counts as losing a Super Admin.
        await assertSuperAdminRemains(tx);
      }
      return row;
    });

    // The old link would still work for whoever has it, so reissue to the new address.
    if (emailChanged) await this.issueInvite(updated.id);

    const propertyGroups = await this.prisma.propertyGroup.count({
      where: { deletedAt: null, createdBy: updated.id },
    });
    const fresh = emailChanged
      ? await this.prisma.user.findUniqueOrThrow({
          where: { id },
          select: { resetPasswordToken: true, resetPasswordExpires: true },
        })
      : updated;

    return {
      id: updated.id,
      email: updated.email,
      firstName: updated.firstName,
      lastName: updated.lastName,
      role: updated.role,
      userType: updated.userType,
      isActive: updated.isActive,
      isEmailVerified: updated.isEmailVerified,
      phone: updated.phone,
      createdAt: updated.createdAt.toISOString(),
      lastLoginAt: null,
      ...inviteState({ isActive: updated.isActive, ...fresh }),
      accessRoles: await this.rolesOf(updated.id),
      _count: { propertyGroups },
    };
  }

  async getUserDetails(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id, deletedAt: null },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        role: true,
        userType: true,
        phone: true,
        isActive: true,
        isEmailVerified: true,
        failedLoginAttempts: true,
        lockedUntil: true,
        createdAt: true,
        updatedAt: true,
        resetPasswordToken: true,
        resetPasswordExpires: true,
        accessRoles: {
          select: { role: { select: { id: true, code: true, name: true } } },
        },
      },
    });
    if (!user) throw new NotFoundException('User not found');

    // Groups the user owns or belongs to. Suspended groups are soft-deleted, so
    // they are included and reported as SUSPENDED rather than hidden.
    const groups = await this.prisma.propertyGroup.findMany({
      where: {
        // Present-but-undefined opts out of the scope extension's default
        // `deletedAt: null` without filtering anything in Prisma.
        deletedAt: undefined,
        OR: [
          { createdBy: id },
          { members: { some: { userId: id, deletedAt: null } } },
        ],
      },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        pgNumber: true,
        groupName: true,
        createdBy: true,
        deletedAt: true,
        isSuspended: true,
        suspensionReason: true,
        suspendedAt: true,
        suspensionNote: true,
        members: {
          where: { userId: id, deletedAt: null },
          take: 1,
          select: {
            acceptedAt: true,
            role: { select: { code: true, name: true } },
          },
        },
        subscriptions: {
          where: { deletedAt: null },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            status: true,
            currentPeriodEnd: true,
            subscriptionPlan: { select: { id: true, planName: true } },
          },
        },
      },
    });

    // Access is granted by the group's subscription plan, not by the org role.
    const planIds = [
      ...new Set(
        groups.flatMap((g) => g.subscriptions[0]?.subscriptionPlan.id ?? []),
      ),
    ];
    const [menuRows, permissionRows] = planIds.length
      ? await Promise.all([
          this.prisma.subscriptionPlanMenu.findMany({
            where: {
              subscriptionPlanId: { in: planIds },
              isEnabled: true,
              deletedAt: null,
              menu: { isActive: true, deletedAt: null },
            },
            orderBy: { menu: { sortOrder: 'asc' } },
            select: {
              subscriptionPlanId: true,
              menu: { select: { code: true, label: true } },
            },
          }),
          this.prisma.subscriptionPlanPermission.findMany({
            where: {
              subscriptionPlanId: { in: planIds },
              isEnabled: true,
              deletedAt: null,
              permission: { isActive: true, deletedAt: null },
            },
            orderBy: [
              { permission: { moduleCode: 'asc' } },
              { permission: { action: 'asc' } },
            ],
            select: {
              subscriptionPlanId: true,
              permission: {
                select: {
                  code: true,
                  moduleCode: true,
                  action: true,
                  description: true,
                },
              },
            },
          }),
        ])
      : [[], []];

    return {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role,
      userType: user.userType,
      phone: user.phone,
      isActive: user.isActive,
      isEmailVerified: user.isEmailVerified,
      failedLoginAttempts: user.failedLoginAttempts,
      lockedUntil:
        user.lockedUntil && user.lockedUntil > new Date()
          ? user.lockedUntil.toISOString()
          : null,
      createdAt: user.createdAt.toISOString(),
      updatedAt: user.updatedAt.toISOString(),
      ...inviteState(user),
      accessRoles: user.accessRoles.map((r) => r.role),
      propertyGroups: groups.map((g) => {
        const member = g.members[0];
        const sub = g.subscriptions[0];
        const planId = sub?.subscriptionPlan.id;
        return {
          id: g.id,
          pgCode: formatPgCode(g.pgNumber),
          groupName: g.groupName,
          status: g.deletedAt || g.isSuspended ? 'SUSPENDED' : 'ACTIVE',
          isOwner: g.createdBy === id,
          orgRole: member?.role ?? null,
          joinedAt: member?.acceptedAt?.toISOString() ?? null,
          plan: sub
            ? {
                name: sub.subscriptionPlan.planName,
                status: sub.status,
                currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null,
              }
            : null,
          menus: menuRows
            .filter((r) => r.subscriptionPlanId === planId)
            .map((r) => r.menu),
          permissions: permissionRows
            .filter((r) => r.subscriptionPlanId === planId)
            .map((r) => r.permission),
        };
      }),
    };
  }

  private async rolesOf(userId: string) {
    const rows = await this.prisma.userAccessRole.findMany({
      where: { userId },
      select: { role: { select: { id: true, code: true, name: true } } },
    });
    return rows.map((r) => r.role);
  }

  /**
   * Roles that can be given to a RentHub team member, for the Create User form.
   * `assignable` is false for roles the caller may not hand out (see
   * resolveAssignableRoles), so the form can show them greyed out.
   */
  async getAssignableRoles(actor: AdminAccess) {
    const roles = await this.prisma.accessRole.findMany({
      where: {
        isActive: true,
        deletedAt: null,
        scope: { in: ['SYSTEM_ADMIN', 'BOTH'] },
      },
      orderBy: [{ isSystem: 'desc' }, { name: 'asc' }],
      select: {
        id: true,
        code: true,
        name: true,
        description: true,
        roleMenus: { select: { menu: { select: { code: true } } } },
        rolePermissions: { select: { permission: { select: { code: true } } } },
      },
    });
    const held = new Set(actor.permissions);
    return roles.map((role) => {
      const permissionCodes = role.rolePermissions
        .map((rp) => rp.permission.code)
        .sort();
      const isSuper = role.code === SUPER_ADMIN_ROLE_CODE;
      return {
        id: role.id,
        code: role.code,
        name: role.name,
        description: role.description,
        isSuper,
        menuCodes: role.roleMenus.map((rm) => rm.menu.code).sort(),
        permissionCodes,
        assignable:
          actor.isSuper ||
          (!isSuper && permissionCodes.every((code) => held.has(code))),
      };
    });
  }

  /** Rotates the setup token (invalidating any earlier link) and emails it. */
  private async issueInvite(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { email: true, firstName: true },
    });
    const setupToken = crypto
      .randomBytes(AUTH_CONSTANTS.TOKEN.PASSWORD_RESET_LENGTH)
      .toString('hex');
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        resetPasswordToken: setupToken,
        resetPasswordExpires: new Date(Date.now() + OWNER_INVITE_TTL_MS),
      },
    });
    const group = await this.prisma.propertyGroup.findFirst({
      where: {
        deletedAt: null,
        OR: [
          { createdBy: userId },
          { members: { some: { userId, deletedAt: null } } },
        ],
      },
      select: { groupName: true },
    });
    try {
      await this.mailService.sendPropertyGroupOwnerInvite({
        email: user.email,
        ownerFirstName: user.firstName,
        propertyGroupName: group?.groupName,
        setupToken,
      });
    } catch (error) {
      this.logger.error(
        `Invite email failed for ${user.email}`,
        error as Error,
      );
      throw new ServiceUnavailableException(
        'Could not send the invitation email. Check the mail settings and try again.',
      );
    }
  }

  async resendUserInvite(currentUserId: string, id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id, deletedAt: null },
      select: {
        id: true,
        isActive: true,
        resetPasswordToken: true,
        resetPasswordExpires: true,
      },
    });
    if (!user) throw new NotFoundException('User not found');
    if (inviteState(user).inviteStatus === null) {
      throw new BadRequestException(
        'This account has already completed setup; there is no pending invitation',
      );
    }
    await this.issueInvite(id);
    await createAuditTrail(this.prisma, {
      userId: currentUserId,
      action: AuditAction.UPDATE,
      tableName: 'users',
      recordId: id,
      newValues: { inviteResent: true },
    });
    return { message: 'Invitation email sent' };
  }

  async createPropertyGroup(
    currentUserId: string,
    data: {
      groupName: string;
      currencyCode?: string;
      timezone?: string;
      ownerUserId?: string;
    },
  ) {
    if (data.ownerUserId) {
      const owner = await this.prisma.user.findFirst({
        where: {
          id: data.ownerUserId,
          userType: UserType.LANDLORD,
          deletedAt: null,
        },
        select: { id: true },
      });
      if (!owner) {
        throw new BadRequestException(
          'Choose an existing landlord as the owner',
        );
      }
    }

    const group = await this.prisma.$transaction((tx) =>
      this.createPropertyGroupForOwnerTx(tx, {
        actorUserId: currentUserId,
        ownerUserId: data.ownerUserId,
        groupName: data.groupName,
        currencyCode: data.currencyCode,
        timezone: data.timezone,
      }),
    );

    const createdGroup = await this.prisma.propertyGroup.findUnique({
      where: { id: group.id },
      select: {
        id: true,
        pgNumber: true,
        groupName: true,
        currencyCode: true,
        timezone: true,
        createdAt: true,
        deletedAt: true,
        isSuspended: true,
        suspensionReason: true,
        suspendedAt: true,
        suspensionNote: true,
        creator: {
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            isActive: true,
          },
        },
        members: { where: { deletedAt: null }, select: { id: true } },
        properties: {
          where: { deletedAt: null },
          select: { id: true, _count: { select: { units: true } } },
        },
        subscriptions: {
          where: { deletedAt: null },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            status: true,
            currentPeriodEnd: true,
            subscriptionPlan: {
              select: {
                planName: true,
                unitLimit: true,
                unitLimitPerProperty: true,
                propertyLimit: true,
                tenantLimit: true,
              },
            },
          },
        },
      },
    });

    if (!createdGroup) {
      throw new NotFoundException('Property group not found after creation');
    }

    return this.mapPropertyGroupSummary(createdGroup);
  }

  async getPropertyGroups(params: {
    page: number;
    limit: number;
    search?: string;
    status?: 'ACTIVE' | 'SUSPENDED';
    sort?: string;
    order?: Order;
  }) {
    const { page, limit, search, status, sort, order } = params;
    const skip = (page - 1) * limit;

    const where: Record<string, unknown> = {};
    const and: Record<string, unknown>[] = [];
    if (status === 'ACTIVE') {
      where.deletedAt = null;
      where.isSuspended = false;
    } else if (status === 'SUSPENDED') {
      // Admin holds, plus organizations suspended the old way (soft-deleted).
      where.deletedAt = undefined;
      and.push({ OR: [{ deletedAt: { not: null } }, { isSuspended: true }] });
    } else {
      where.deletedAt = null;
    }

    if (search?.trim()) {
      const q = search.trim();
      and.push({
        OR: [
          { groupName: { contains: q, mode: 'insensitive' } },
          { creator: { email: { contains: q, mode: 'insensitive' } } },
        ],
      });
    }
    if (and.length > 0) where.AND = and;

    const orderBy =
      sort === 'createdAt'
        ? { createdAt: order ?? 'desc' }
        : { createdAt: 'desc' as const };

    const [groups, total] = await this.prisma.$transaction([
      this.prisma.propertyGroup.findMany({
        where,
        skip,
        take: limit,
        orderBy,
        select: {
          id: true,
          pgNumber: true,
          groupName: true,
          currencyCode: true,
          timezone: true,
          createdAt: true,
          deletedAt: true,
          isSuspended: true,
          suspensionReason: true,
          suspendedAt: true,
          suspensionNote: true,
          creator: {
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              isActive: true,
            },
          },
          members: { where: { deletedAt: null }, select: { id: true } },
          properties: {
            where: { deletedAt: null },
            select: { id: true, _count: { select: { units: true } } },
          },
          subscriptions: {
            where: { deletedAt: null },
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: {
              status: true,
              currentPeriodStart: true,
              currentPeriodEnd: true,
              subscriptionPlan: {
                select: {
                  planName: true,
                  unitLimit: true,
                  unitLimitPerProperty: true,
                  propertyLimit: true,
                  tenantLimit: true,
                },
              },
            },
          },
        },
      }),
      this.prisma.propertyGroup.count({ where }),
    ]);

    return {
      data: groups.map((g) => this.mapPropertyGroupSummary(g)),
      meta: { total, page, limit },
    };
  }

  async getPropertyGroupDetails(id: string) {
    const group = await this.prisma.propertyGroup.findUnique({
      where: { id },
      select: {
        id: true,
        pgNumber: true,
        groupName: true,
        currencyCode: true,
        timezone: true,
        createdAt: true,
        deletedAt: true,
        isSuspended: true,
        suspensionReason: true,
        suspendedAt: true,
        suspensionNote: true,
        creator: {
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            isActive: true,
          },
        },
        members: { where: { deletedAt: null }, select: { id: true } },
        properties: {
          where: { deletedAt: null },
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            propertyName: true,
            propertyType: true,
            addressLine: true,
            city: true,
            province: true,
            postalCode: true,
            units: {
              where: { deletedAt: null },
              orderBy: { createdAt: 'desc' },
              select: {
                id: true,
                unitName: true,
                unitType: true,
                monthlyRent: true,
                status: true,
              },
            },
          },
        },
        subscriptions: {
          where: { deletedAt: null },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            status: true,
            currentPeriodEnd: true,
            subscriptionPlan: {
              select: {
                planName: true,
                unitLimit: true,
                unitLimitPerProperty: true,
                propertyLimit: true,
                tenantLimit: true,
              },
            },
          },
        },
      },
    });

    if (!group) throw new NotFoundException('Property group not found');

    return {
      ...this.mapPropertyGroupSummary(group),
      properties: group.properties.map((property) => {
        const unitStatusCounts = property.units.reduce(
          (acc, unit) => {
            acc[unit.status] = (acc[unit.status] ?? 0) + 1;
            return acc;
          },
          {} as Record<string, number>,
        );

        return {
          id: property.id,
          propertyName: property.propertyName,
          propertyType: property.propertyType,
          address: [property.addressLine, property.city, property.province]
            .filter(Boolean)
            .join(', '),
          postalCode: property.postalCode,
          unitCount: property.units.length,
          unitStatusCounts,
          units: property.units.map((unit) => ({
            id: unit.id,
            unitName: unit.unitName,
            unitType: unit.unitType,
            status: unit.status,
            monthlyRent: Number(unit.monthlyRent),
          })),
        };
      }),
    };
  }

  async updatePropertyGroup(
    actorUserId: string,
    id: string,
    data: {
      status?: 'ACTIVE' | 'SUSPENDED';
      suspensionReason?: OrgSuspensionReason;
      suspensionNote?: string;
      groupName?: string;
      currencyCode?: string;
      timezone?: string;
      notes?: string;
    },
  ) {
    // deletedAt: undefined so an organization suspended the old way, which
    // soft-deleted it, can still be found and reinstated.
    const pg = await this.prisma.propertyGroup.findUnique({
      where: { id, deletedAt: undefined },
    });
    if (!pg) throw new NotFoundException('Property group not found');

    if (data.status === 'SUSPENDED' && !data.suspensionReason) {
      throw new BadRequestException(
        'Choose a suspension reason (SECURITY, FRAUD, TERMS_VIOLATION, ADMINISTRATIVE_REVIEW or OTHER)',
      );
    }

    const hasUpdates =
      typeof data.status === 'string' ||
      typeof data.groupName === 'string' ||
      typeof data.currencyCode === 'string' ||
      typeof data.timezone === 'string';
    if (!hasUpdates) return { id };

    const now = new Date();
    const wasHeld = pg.isSuspended || pg.deletedAt !== null;
    const holdChange =
      data.status === 'SUSPENDED'
        ? {
            isSuspended: true,
            suspensionReason: data.suspensionReason,
            suspensionNote: data.suspensionNote ?? null,
            // The time and person of the first hold stay if it is re-issued.
            ...(pg.isSuspended
              ? {}
              : { suspendedAt: now, suspendedBy: actorUserId }),
            deletedAt: null,
          }
        : data.status === 'ACTIVE'
          ? {
              isSuspended: false,
              ...(wasHeld
                ? { reinstatedAt: now, reinstatedBy: actorUserId }
                : {}),
              deletedAt: null,
            }
          : {};

    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.propertyGroup.update({
        where: { id },
        data: {
          ...holdChange,
          ...(data.groupName ? { groupName: data.groupName.trim() } : {}),
          ...(data.currencyCode
            ? { currencyCode: data.currencyCode.trim().toUpperCase() }
            : {}),
          ...(data.timezone ? { timezone: data.timezone.trim() } : {}),
        },
        select: {
          id: true,
          pgNumber: true,
          groupName: true,
          currencyCode: true,
          timezone: true,
          deletedAt: true,
          isSuspended: true,
          updatedAt: true,
        },
      });

      if (data.status) {
        await createAuditTrail(tx, {
          userId: actorUserId,
          action: AuditAction.UPDATE,
          tableName: 'property_groups',
          recordId: id,
          oldValues: {
            isSuspended: pg.isSuspended,
            suspensionReason: pg.suspensionReason,
            legacySuspended: pg.deletedAt !== null,
          },
          newValues: {
            isSuspended: row.isSuspended,
            ...(data.status === 'SUSPENDED'
              ? {
                  suspensionReason: data.suspensionReason,
                  suspensionNote: data.suspensionNote ?? null,
                }
              : { reinstated: true }),
          },
        });
      }
      return row;
    });

    return {
      id: updated.id,
      pgNumber: updated.pgNumber,
      pgCode: formatPgCode(updated.pgNumber),
      groupName: updated.groupName,
      currencyCode: updated.currencyCode,
      timezone: updated.timezone,
      status: updated.deletedAt || updated.isSuspended ? 'SUSPENDED' : 'ACTIVE',
      updatedAt: updated.updatedAt.toISOString(),
    };
  }

  /**
   * Platform dashboard numbers, computed server-side so the tiles are not
   * limited to a page of rows. Revenue is normalized to a monthly figure
   * (ANNUAL plans / 12) and counts only ACTIVE subscriptions; PAST_DUE and
   * GRACE are reported as revenue at risk instead.
   */
  async getDashboardStats() {
    // Most urgent first.
    const ATTENTION_ORDER = [
      'PAST_DUE',
      'GRACE',
      'SUSPENDED',
      'OVER_LIMIT',
      'CANCELS_AT_PERIOD_END',
    ];
    const DAY = 86_400_000;
    const now = new Date();
    const in7 = new Date(now.getTime() + 7 * DAY);
    const in30 = new Date(now.getTime() + 30 * DAY);
    const ago30 = new Date(now.getTime() - 30 * DAY);
    const monthStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
    );
    const trendStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1),
    );

    const [subs, invoices, failedPayments, propertyGroups] = await Promise.all([
      this.prisma.subscription.findMany({
        where: { deletedAt: null },
        select: {
          id: true,
          status: true,
          currentPeriodEnd: true,
          trialEndsAt: true,
          cancelAtPeriodEnd: true,
          isOverLimit: true,
          priceAmount: true,
          updatedAt: true,
          propertyGroup: { select: { id: true, groupName: true } },
          subscriptionPlan: {
            select: {
              planName: true,
              priceAmount: true,
              billingInterval: true,
            },
          },
        },
      }),
      this.prisma.subscriptionInvoice.findMany({
        where: {
          deletedAt: null,
          issuedAt: { gte: trendStart },
          amountPaid: { gt: 0 },
        },
        select: { issuedAt: true, amountPaid: true },
      }),
      this.prisma.subscriptionEvent.count({
        where: { eventType: 'PAYMENT_FAILED', createdAt: { gte: monthStart } },
      }),
      this.prisma.propertyGroup.count({ where: { deletedAt: null } }),
    ]);

    const statusCounts: Record<string, number> = {};
    const byPlan = new Map<
      string,
      { plan: string; subscribers: number; mrr: number }
    >();
    const attention: {
      subscriptionId: string;
      propertyGroupId: string;
      groupName: string;
      planName: string;
      reason: string;
      date: string | null;
    }[] = [];
    const trials: {
      subscriptionId: string;
      propertyGroupId: string;
      groupName: string;
      planName: string;
      trialEndsAt: string;
    }[] = [];
    let mrr = 0;
    let atRiskMrr = 0;
    let upcomingRenewals = 0;
    let churned = 0;
    let retained = 0;

    for (const s of subs) {
      statusCounts[s.status] = (statusCounts[s.status] ?? 0) + 1;
      const plan = s.subscriptionPlan;
      // What this organization pays, not what the plan costs today.
      const monthly =
        Number(s.priceAmount ?? plan.priceAmount) /
        (plan.billingInterval === 'ANNUAL' ? 12 : 1);
      const who = {
        subscriptionId: s.id,
        propertyGroupId: s.propertyGroup.id,
        groupName: s.propertyGroup.groupName,
        planName: plan.planName,
      };

      if (s.status === 'ACTIVE') {
        mrr += monthly;
        const row = byPlan.get(plan.planName) ?? {
          plan: plan.planName,
          subscribers: 0,
          mrr: 0,
        };
        row.subscribers += 1;
        row.mrr += monthly;
        byPlan.set(plan.planName, row);

        const end = s.currentPeriodEnd.getTime();
        if (
          !s.cancelAtPeriodEnd &&
          end > now.getTime() &&
          end <= in30.getTime()
        )
          upcomingRenewals += 1;
        if (s.cancelAtPeriodEnd)
          attention.push({
            ...who,
            reason: 'CANCELS_AT_PERIOD_END',
            date: s.currentPeriodEnd.toISOString(),
          });
      }
      if (s.status === 'PAST_DUE' || s.status === 'GRACE') atRiskMrr += monthly;
      if (['ACTIVE', 'PAST_DUE', 'GRACE'].includes(s.status)) retained += 1;

      // ponytail: updatedAt stands in for "when it churned"; add a
      // status-change timestamp if churn needs to be exact.
      if (
        (s.status === 'CANCELED' || s.status === 'EXPIRED') &&
        s.updatedAt >= ago30
      )
        churned += 1;

      if (s.status === 'PAST_DUE' || s.status === 'GRACE')
        attention.push({
          ...who,
          reason: s.status,
          date: s.currentPeriodEnd.toISOString(),
        });
      else if (s.status === 'SUSPENDED')
        attention.push({ ...who, reason: 'SUSPENDED', date: null });
      if (s.isOverLimit && s.status !== 'SUSPENDED')
        attention.push({ ...who, reason: 'OVER_LIMIT', date: null });

      if (
        s.status === 'TRIALING' &&
        s.trialEndsAt &&
        s.trialEndsAt >= now &&
        s.trialEndsAt <= in7
      )
        trials.push({ ...who, trialEndsAt: s.trialEndsAt.toISOString() });
    }

    const revenueByMonth = new Map<string, number>();
    for (let i = 0; i < 6; i++) {
      const d = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5 + i, 1),
      );
      revenueByMonth.set(d.toISOString().slice(0, 7), 0);
    }
    for (const inv of invoices) {
      const key = inv.issuedAt.toISOString().slice(0, 7);
      if (revenueByMonth.has(key))
        revenueByMonth.set(
          key,
          (revenueByMonth.get(key) ?? 0) + Number(inv.amountPaid),
        );
    }

    attention.sort(
      (a, b) =>
        ATTENTION_ORDER.indexOf(a.reason) - ATTENTION_ORDER.indexOf(b.reason),
    );
    trials.sort((a, b) => a.trialEndsAt.localeCompare(b.trialEndsAt));
    const base = churned + retained;

    return {
      data: {
        mrr,
        atRiskMrr,
        churnRate: base === 0 ? 0 : (churned / base) * 100,
        propertyGroups,
        activeSubscriptions: statusCounts.ACTIVE ?? 0,
        upcomingRenewals,
        failedPayments,
        statusCounts,
        revenueTrend: [...revenueByMonth].map(([month, revenue]) => ({
          month,
          revenue,
        })),
        revenueByPlan: [...byPlan.values()].sort((a, b) => b.mrr - a.mrr),
        attention: {
          total: attention.length,
          items: attention.slice(0, 8),
        },
        trialsEnding: { total: trials.length, items: trials.slice(0, 8) },
      },
    };
  }

  async getSubscriptions(params: {
    page: number;
    limit: number;
    status?: 'ACTIVE' | 'TRIAL' | 'EXPIRED' | 'CANCELLED';
    plan?: string;
    sort?: string;
    order?: Order;
  }) {
    const { page, limit, status, plan, sort, order } = params;
    const skip = (page - 1) * limit;

    const where: Record<string, unknown> = { deletedAt: null };
    if (status && status !== 'TRIAL')
      where.status = status as SubscriptionStatus;
    if (plan?.trim()) {
      where.subscriptionPlan = {
        planName: { equals: plan.trim(), mode: 'insensitive' },
      };
    }

    const orderBy =
      sort === 'startedAt' || sort === 'currentPeriodStart'
        ? { currentPeriodStart: order ?? 'desc' }
        : { createdAt: 'desc' as const };

    const [subs, total] = await this.prisma.$transaction([
      this.prisma.subscription.findMany({
        where,
        skip,
        take: limit,
        orderBy,
        select: {
          id: true,
          status: true,
          currentPeriodStart: true,
          currentPeriodEnd: true,
          canceledAt: true,
          cancelAtPeriodEnd: true,
          provisioningMode: true,
          isOverLimit: true,
          propertyGroup: {
            select: {
              id: true,
              pgNumber: true,
              groupName: true,
              creator: {
                select: { email: true, firstName: true, lastName: true },
              },
            },
          },
          priceAmount: true,
          subscriptionPlan: {
            select: {
              id: true,
              planName: true,
              priceAmount: true,
              unitLimit: true,
              unitLimitPerProperty: true,
              propertyLimit: true,
              tenantLimit: true,
              billingInterval: true,
            },
          },
        },
      }),
      this.prisma.subscription.count({ where }),
    ]);

    return {
      data: subs.map((s) => ({
        id: s.id,
        status: s.status as unknown as string,
        startDate: s.currentPeriodStart.toISOString(),
        expiresAt: s.currentPeriodEnd ? s.currentPeriodEnd.toISOString() : null,
        // Soft cancel: access continues to period end, so a subscription with
        // cancelAtPeriodEnd set is still ACTIVE but will not renew.
        autoRenew: s.canceledAt == null && !s.cancelAtPeriodEnd,
        provisioningMode: s.provisioningMode,
        isOverLimit: s.isOverLimit,
        // What this organization pays; the plan's own price is under `plan`.
        priceAmount: Number(s.priceAmount ?? s.subscriptionPlan.priceAmount),
        propertyGroup: {
          id: s.propertyGroup.id,
          pgNumber: s.propertyGroup.pgNumber,
          pgCode: formatPgCode(s.propertyGroup.pgNumber),
          groupName: s.propertyGroup.groupName,
          owner: s.propertyGroup.creator,
        },
        plan: {
          id: s.subscriptionPlan.id,
          name: s.subscriptionPlan.planName,
          priceAmount: Number(s.subscriptionPlan.priceAmount),
          maxUnits: s.subscriptionPlan.unitLimit,
          maxUnitsPerProperty: s.subscriptionPlan.unitLimitPerProperty,
          maxProperties: s.subscriptionPlan.propertyLimit,
          maxTenants: s.subscriptionPlan.tenantLimit,
          billingInterval: s.subscriptionPlan.billingInterval,
        },
      })),
      meta: { total, page, limit },
    };
  }

  async createSubscriptionPlan(
    userId: string | null,
    data: {
      name: string;
      priceAmount: number;
      billingInterval?: 'MONTHLY' | 'ANNUAL';
      maxUnits: number;
      maxUnitsPerProperty: number;
      maxProperties: number;
      maxTenants: number;
      maxMembers?: number;
      menuCodes: string[];
      permissionCodes: string[];
    } & PlanListingInput,
  ) {
    assertCompareAtAbovePrice(data.priceAmount, data.compareAtAmount);
    // Plans are listed by this number, so a new one that kept the default of 0
    // would jump above Free. Without an explicit position it goes last.
    const sortOrder =
      data.sortOrder ??
      ((
        await this.prisma.subscriptionPlan.aggregate({
          _max: { sortOrder: true },
        })
      )._max.sortOrder ?? 0) + 10;
    const existing = await this.prisma.subscriptionPlan.findFirst({
      where: { planName: data.name.trim() },
      select: { id: true },
    });
    if (existing) {
      throw new BadRequestException('Subscription plan name already exists');
    }

    const { menus, permissions } = await this.resolveCatalogCodes(data);

    const created = await this.prisma.$transaction(async (tx) => {
      const plan = await tx.subscriptionPlan.create({
        data: {
          planName: data.name.trim(),
          // Stable public identifier the pricing page reads. Derived once at
          // creation, so renaming a plan later does not break its public URL.
          slug: slugify(data.name),
          priceAmount: data.priceAmount,
          billingInterval: data.billingInterval ?? 'MONTHLY',
          compareAtAmount: data.compareAtAmount ?? null,
          trialDays: data.trialDays ?? 0,
          tagline: blankToNull(data.tagline),
          highlightLabel: blankToNull(data.highlightLabel),
          isPublic: data.isPublic ?? false,
          sortOrder,
          unitLimit: data.maxUnits,
          unitLimitPerProperty: data.maxUnitsPerProperty,
          propertyLimit: data.maxProperties,
          tenantLimit: data.maxTenants,
          // Owner only unless the admin says otherwise; 0 would mean unlimited.
          memberLimit: data.maxMembers ?? 1,
          accessPolicyVersion: 1,
        },
        select: {
          id: true,
          planName: true,
          priceAmount: true,
          propertyLimit: true,
          unitLimit: true,
          unitLimitPerProperty: true,
          memberLimit: true,
          tenantLimit: true,
          billingInterval: true,
          trialDays: true,
          compareAtAmount: true,
          tagline: true,
          highlightLabel: true,
          isPublic: true,
          sortOrder: true,
          createdAt: true,
          updatedAt: true,
          deletedAt: true,
        },
      });

      if (menus.length > 0) {
        await tx.subscriptionPlanMenu.createMany({
          data: menus.map((menu) => ({
            subscriptionPlanId: plan.id,
            menuId: menu.id,
            isEnabled: true,
          })),
        });
      }
      if (permissions.length > 0) {
        await tx.subscriptionPlanPermission.createMany({
          data: permissions.map((permission) => ({
            subscriptionPlanId: plan.id,
            permissionId: permission.id,
            isEnabled: true,
          })),
        });
      }

      await createAuditTrail(tx, {
        userId,
        action: AuditAction.INSERT,
        tableName: 'subscription_plans',
        recordId: plan.id,
        newValues: {
          name: data.name.trim(),
          priceAmount: data.priceAmount,
          billingInterval: data.billingInterval ?? 'MONTHLY',
          compareAtAmount: data.compareAtAmount ?? null,
          trialDays: data.trialDays ?? 0,
          tagline: blankToNull(data.tagline),
          highlightLabel: blankToNull(data.highlightLabel),
          isPublic: data.isPublic ?? false,
          sortOrder,
          maxUnits: data.maxUnits,
          maxUnitsPerProperty: data.maxUnitsPerProperty,
          maxProperties: data.maxProperties,
          maxTenants: data.maxTenants,
          maxMembers: data.maxMembers ?? 1,
          menuCodes: data.menuCodes,
          permissionCodes: data.permissionCodes,
        },
      });

      return plan;
    });

    const access = await this.listPlanEntitlements(created.id);
    return this.mapPlanWithAccess(created, access);
  }

  async getSubscriptionPlans(params: {
    page: number;
    limit: number;
    search?: string;
    includeInactive?: boolean;
    sort?: string;
    order?: Order;
  }) {
    const { page, limit, search, includeInactive, sort, order } = params;
    const skip = (page - 1) * limit;

    const where: Record<string, unknown> = includeInactive
      ? {}
      : { deletedAt: null };
    if (search?.trim()) {
      where.planName = { contains: search.trim(), mode: 'insensitive' };
    }

    // Default to the order landlords see on the pricing page, so the admin list
    // reads Free, Basic, Pro... rather than in whatever order rows were created.
    const orderBy =
      sort === 'priceAmount'
        ? [{ priceAmount: order ?? 'asc' }]
        : sort === 'planName'
          ? [{ planName: order ?? 'asc' }]
          : sort === 'createdAt'
            ? [{ createdAt: order ?? 'desc' }]
            : [{ sortOrder: order ?? 'asc' }, { priceAmount: 'asc' as const }];

    const [plans, total] = await this.prisma.$transaction([
      this.prisma.subscriptionPlan.findMany({
        where,
        skip,
        take: limit,
        orderBy,
        select: {
          id: true,
          planName: true,
          priceAmount: true,
          propertyLimit: true,
          unitLimit: true,
          unitLimitPerProperty: true,
          memberLimit: true,
          tenantLimit: true,
          billingInterval: true,
          trialDays: true,
          compareAtAmount: true,
          tagline: true,
          highlightLabel: true,
          isPublic: true,
          sortOrder: true,
          planMenus: {
            where: {
              deletedAt: null,
              isEnabled: true,
              menu: { deletedAt: null },
            },
            orderBy: [
              { menu: { sortOrder: 'asc' } },
              { menu: { label: 'asc' } },
            ],
            select: { menu: { select: { code: true } } },
          },
          planPermissions: {
            where: {
              deletedAt: null,
              isEnabled: true,
              permission: { deletedAt: null },
            },
            orderBy: [
              { permission: { moduleCode: 'asc' } },
              { permission: { action: 'asc' } },
            ],
            select: { permission: { select: { code: true } } },
          },
          createdAt: true,
          updatedAt: true,
          deletedAt: true,
        },
      }),
      this.prisma.subscriptionPlan.count({ where }),
    ]);

    return {
      data: plans.map((plan) => ({
        id: plan.id,
        name: plan.planName,
        priceAmount: Number(plan.priceAmount),
        maxUnits: plan.unitLimit,
        maxUnitsPerProperty: plan.unitLimitPerProperty,
        maxProperties: plan.propertyLimit,
        maxTenants: plan.tenantLimit,
        billingInterval: plan.billingInterval,
        trialDays: plan.trialDays,
        compareAtAmount:
          plan.compareAtAmount === null ? null : Number(plan.compareAtAmount),
        tagline: plan.tagline,
        highlightLabel: plan.highlightLabel,
        isPublic: plan.isPublic,
        sortOrder: plan.sortOrder,
        menuCodes: plan.planMenus.map((row) => row.menu.code),
        permissionCodes: plan.planPermissions.map((row) => row.permission.code),
        status: plan.deletedAt ? 'SUSPENDED' : 'ACTIVE',
        createdAt: plan.createdAt.toISOString(),
        updatedAt: plan.updatedAt.toISOString(),
      })),
      meta: { total, page, limit },
    };
  }

  async updateSubscriptionPlan(
    userId: string | null,
    id: string,
    data: {
      name?: string;
      priceAmount?: number;
      maxUnits?: number;
      maxUnitsPerProperty?: number;
      maxProperties?: number;
      maxTenants?: number;
      maxMembers?: number;
      menuCodes?: string[];
      permissionCodes?: string[];
    } & PlanListingInput,
  ) {
    const existing = await this.prisma.subscriptionPlan.findUnique({
      where: { id },
      select: {
        id: true,
        planName: true,
        priceAmount: true,
        compareAtAmount: true,
        trialDays: true,
        tagline: true,
        highlightLabel: true,
        isPublic: true,
        sortOrder: true,
        propertyLimit: true,
        unitLimit: true,
        unitLimitPerProperty: true,
        memberLimit: true,
        tenantLimit: true,
        accessPolicyVersion: true,
      },
    });
    if (!existing) throw new NotFoundException('Subscription plan not found');

    assertCompareAtAbovePrice(
      data.priceAmount ?? Number(existing.priceAmount),
      data.compareAtAmount !== undefined
        ? data.compareAtAmount
        : existing.compareAtAmount === null
          ? null
          : Number(existing.compareAtAmount),
    );

    if (data.name && data.name.trim() !== existing.planName) {
      const duplicate = await this.prisma.subscriptionPlan.findFirst({
        where: { planName: data.name.trim(), NOT: { id } },
        select: { id: true },
      });
      if (duplicate) {
        throw new BadRequestException('Subscription plan name already exists');
      }
    }

    const shouldUpdateMenus = Array.isArray(data.menuCodes);
    const shouldUpdatePermissions = Array.isArray(data.permissionCodes);
    const shouldBumpPolicyVersion =
      shouldUpdateMenus || shouldUpdatePermissions;

    const oldAccess = await this.listPlanEntitlements(id);

    const { menus, permissions } = await this.resolveCatalogCodes({
      menuCodes: data.menuCodes,
      permissionCodes: data.permissionCodes,
    });

    const updated = await this.prisma.$transaction(async (tx) => {
      // The link tables are soft-deletable (hard deletes are blocked) and keep a
      // unique (plan, item) key, so sync them: soft-delete what was removed and
      // upsert the rest, which also revives a row removed earlier.
      if (shouldUpdateMenus) {
        const keep = menus.map((menu) => menu.id);
        await tx.subscriptionPlanMenu.updateMany({
          where: {
            subscriptionPlanId: id,
            deletedAt: null,
            menuId: { notIn: keep },
          },
          data: { deletedAt: new Date() },
        });
        for (const menuId of keep) {
          await tx.subscriptionPlanMenu.upsert({
            where: {
              subscriptionPlanId_menuId: { subscriptionPlanId: id, menuId },
            },
            update: { deletedAt: null, isEnabled: true },
            create: { subscriptionPlanId: id, menuId, isEnabled: true },
          });
        }
      }

      if (shouldUpdatePermissions) {
        const keep = permissions.map((permission) => permission.id);
        await tx.subscriptionPlanPermission.updateMany({
          where: {
            subscriptionPlanId: id,
            deletedAt: null,
            permissionId: { notIn: keep },
          },
          data: { deletedAt: new Date() },
        });
        for (const permissionId of keep) {
          await tx.subscriptionPlanPermission.upsert({
            where: {
              subscriptionPlanId_permissionId: {
                subscriptionPlanId: id,
                permissionId,
              },
            },
            update: { deletedAt: null, isEnabled: true },
            create: { subscriptionPlanId: id, permissionId, isEnabled: true },
          });
        }
      }

      const plan = await tx.subscriptionPlan.update({
        where: { id },
        data: {
          ...(data.name ? { planName: data.name.trim() } : {}),
          ...(typeof data.priceAmount === 'number'
            ? { priceAmount: data.priceAmount }
            : {}),
          ...(typeof data.maxUnits === 'number'
            ? { unitLimit: data.maxUnits }
            : {}),
          ...(typeof data.maxUnitsPerProperty === 'number'
            ? { unitLimitPerProperty: data.maxUnitsPerProperty }
            : {}),
          ...(typeof data.maxProperties === 'number'
            ? { propertyLimit: data.maxProperties }
            : {}),
          ...(typeof data.maxMembers === 'number'
            ? { memberLimit: data.maxMembers }
            : {}),
          ...(typeof data.maxTenants === 'number'
            ? { tenantLimit: data.maxTenants }
            : {}),
          ...(data.compareAtAmount !== undefined
            ? { compareAtAmount: data.compareAtAmount }
            : {}),
          ...(typeof data.trialDays === 'number'
            ? { trialDays: data.trialDays }
            : {}),
          ...(data.tagline !== undefined
            ? { tagline: blankToNull(data.tagline) }
            : {}),
          ...(data.highlightLabel !== undefined
            ? { highlightLabel: blankToNull(data.highlightLabel) }
            : {}),
          ...(typeof data.isPublic === 'boolean'
            ? { isPublic: data.isPublic }
            : {}),
          ...(typeof data.sortOrder === 'number'
            ? { sortOrder: data.sortOrder }
            : {}),
          ...(shouldBumpPolicyVersion
            ? { accessPolicyVersion: { increment: 1 } }
            : {}),
        },
        select: {
          id: true,
          planName: true,
          priceAmount: true,
          propertyLimit: true,
          unitLimit: true,
          unitLimitPerProperty: true,
          memberLimit: true,
          tenantLimit: true,
          billingInterval: true,
          trialDays: true,
          compareAtAmount: true,
          tagline: true,
          highlightLabel: true,
          isPublic: true,
          sortOrder: true,
          createdAt: true,
          updatedAt: true,
          deletedAt: true,
        },
      });

      const nextMenuCodes = shouldUpdateMenus
        ? [...(data.menuCodes ?? [])]
        : oldAccess.menuCodes;
      const nextPermissionCodes = shouldUpdatePermissions
        ? [...(data.permissionCodes ?? [])]
        : oldAccess.permissionCodes;

      await createAuditTrail(tx, {
        userId,
        action: AuditAction.UPDATE,
        tableName: 'subscription_plans',
        recordId: id,
        oldValues: {
          name: existing.planName,
          priceAmount: Number(existing.priceAmount),
          maxUnits: existing.unitLimit,
          maxUnitsPerProperty: existing.unitLimitPerProperty,
          maxProperties: existing.propertyLimit,
          maxTenants: existing.tenantLimit,
          maxMembers: existing.memberLimit,
          compareAtAmount:
            existing.compareAtAmount === null
              ? null
              : Number(existing.compareAtAmount),
          trialDays: existing.trialDays,
          tagline: existing.tagline,
          highlightLabel: existing.highlightLabel,
          isPublic: existing.isPublic,
          sortOrder: existing.sortOrder,
          menuCodes: oldAccess.menuCodes,
          permissionCodes: oldAccess.permissionCodes,
          accessPolicyVersion: existing.accessPolicyVersion,
        },
        newValues: {
          name: plan.planName,
          priceAmount: Number(plan.priceAmount),
          maxUnits: plan.unitLimit,
          maxUnitsPerProperty: plan.unitLimitPerProperty,
          maxProperties: plan.propertyLimit,
          maxTenants: plan.tenantLimit,
          maxMembers: plan.memberLimit,
          compareAtAmount:
            plan.compareAtAmount === null ? null : Number(plan.compareAtAmount),
          trialDays: plan.trialDays,
          tagline: plan.tagline,
          highlightLabel: plan.highlightLabel,
          isPublic: plan.isPublic,
          sortOrder: plan.sortOrder,
          menuCodes: nextMenuCodes,
          permissionCodes: nextPermissionCodes,
          accessPolicyVersion: shouldBumpPolicyVersion
            ? existing.accessPolicyVersion + 1
            : existing.accessPolicyVersion,
        },
      });

      return plan;
    });

    const access = await this.listPlanEntitlements(id);
    return this.mapPlanWithAccess(updated, access);
  }

  /**
   * Puts a property group on a plan. A group can have only one live
   * subscription, so this changes it when there is one and creates it when
   * there is not.
   */
  async assignSubscription(
    currentUserId: string,
    data: {
      propertyGroupId: string;
      subscriptionPlanId: string;
      status?: 'ACTIVE' | 'TRIALING';
      periodEnd?: string;
      priceAmount?: number;
    },
  ) {
    const status = data.status ?? 'ACTIVE';

    const group = await this.prisma.propertyGroup.findFirst({
      where: { id: data.propertyGroupId, deletedAt: null },
      select: { id: true, groupName: true },
    });
    if (!group) throw new NotFoundException('Property group not found');

    const plan = await this.prisma.subscriptionPlan.findFirst({
      where: { id: data.subscriptionPlanId, deletedAt: null, isActive: true },
      select: {
        id: true,
        planName: true,
        billingInterval: true,
        priceAmount: true,
        trialDays: true,
        propertyLimit: true,
        unitLimit: true,
        unitLimitPerProperty: true,
        memberLimit: true,
      },
    });
    if (!plan) throw new NotFoundException('Subscription plan not found');

    let periodEnd: Date | undefined;
    if (data.periodEnd) {
      periodEnd = new Date(data.periodEnd);
      if (Number.isNaN(periodEnd.getTime()) || periodEnd <= new Date()) {
        throw new BadRequestException('The end date must be in the future');
      }
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const live = await tx.subscription.findFirst({
        where: {
          propertyGroupId: group.id,
          deletedAt: null,
          status: { notIn: ['CANCELED', 'EXPIRED'] },
        },
        select: {
          id: true,
          status: true,
          subscriptionPlanId: true,
          currentPeriodEnd: true,
        },
      });

      // A trial is one per organization. Moving a trial to another plan, or
      // extending it, is the same trial; only entering one is claimed.
      const enteringTrial =
        status === 'TRIALING' && (!live || live.status !== 'TRIALING');
      if (enteringTrial && !(await claimTrial(tx, group.id))) {
        throw new ConflictException({
          code: 'TRIAL_ALREADY_USED',
          message:
            'This organization has already had its trial. Assign the plan as ' +
            'ACTIVE with an end date instead.',
        });
      }

      if (live) {
        const trialEnd =
          status !== 'TRIALING'
            ? undefined
            : (periodEnd ??
              (enteringTrial
                ? trialEndFrom(new Date(), plan.trialDays)
                : undefined));
        // The price the organization pays follows the plan it is on, unless the
        // admin sets one. Re-assigning the same plan keeps what it had.
        const priceAmount =
          data.priceAmount ??
          (live.subscriptionPlanId !== plan.id
            ? Number(plan.priceAmount)
            : undefined);
        const updated = await tx.subscription.update({
          where: { id: live.id },
          data: {
            subscriptionPlanId: plan.id,
            status,
            cancelAtPeriodEnd: false,
            gracePeriodEndsAt: null,
            ...(trialEnd
              ? { currentPeriodEnd: trialEnd, trialEndsAt: trialEnd }
              : {}),
            ...(periodEnd && status !== 'TRIALING'
              ? { currentPeriodEnd: periodEnd }
              : {}),
            ...(priceAmount !== undefined ? { priceAmount } : {}),
            version: { increment: 1 },
          },
          select: { id: true, isOverLimit: true },
        });
        // Moving to a smaller plan never removes anything the organization
        // already has; it only blocks adding more until usage fits. Recomputed
        // on every assignment so moving back up clears the flag too.
        await syncOverLimitFlag(tx, updated, group.id, plan);
        if (live.subscriptionPlanId !== plan.id) {
          await tx.subscriptionEvent.create({
            data: {
              subscriptionId: live.id,
              eventType: 'PLAN_CHANGED',
              fromPlanId: live.subscriptionPlanId,
              toPlanId: plan.id,
              actorUserId: currentUserId,
              metadata: { source: 'admin' },
            },
          });
        }
        await createAuditTrail(tx, {
          userId: currentUserId,
          action: AuditAction.UPDATE,
          tableName: 'subscriptions',
          recordId: live.id,
          oldValues: {
            planId: live.subscriptionPlanId,
            status: live.status,
            currentPeriodEnd: live.currentPeriodEnd.toISOString(),
          },
          newValues: {
            planId: plan.id,
            status,
            ...(periodEnd ? { currentPeriodEnd: periodEnd.toISOString() } : {}),
          },
        });
        return { id: updated.id, mode: 'updated' as const };
      }

      const now = new Date();
      let end = periodEnd ?? new Date(now);
      if (!periodEnd) {
        if (status === 'TRIALING') {
          end = trialEndFrom(now, plan.trialDays);
        } else {
          // Monthly plans run a month, annual plans a year.
          end.setMonth(
            end.getMonth() + (plan.billingInterval === 'ANNUAL' ? 12 : 1),
          );
        }
      }

      const created = await tx.subscription.create({
        data: {
          propertyGroupId: group.id,
          subscriptionPlanId: plan.id,
          status,
          provisioningMode: 'ADMIN_ASSIGNED',
          currentPeriodStart: now,
          currentPeriodEnd: end,
          priceAmount: data.priceAmount ?? Number(plan.priceAmount),
          ...(status === 'TRIALING' ? { trialEndsAt: end } : {}),
        },
        select: { id: true, isOverLimit: true },
      });
      // A group that already holds inventory can be given a smaller plan here
      // too (after a cancellation, say), so the flag is set the same way.
      await syncOverLimitFlag(tx, created, group.id, plan);
      await tx.subscriptionEvent.create({
        data: {
          subscriptionId: created.id,
          eventType: 'CREATED',
          toPlanId: plan.id,
          actorUserId: currentUserId,
          metadata: { source: 'admin' },
        },
      });
      await createAuditTrail(tx, {
        userId: currentUserId,
        action: AuditAction.INSERT,
        tableName: 'subscriptions',
        recordId: created.id,
        newValues: {
          propertyGroupId: group.id,
          planId: plan.id,
          status,
          currentPeriodEnd: end.toISOString(),
        },
      });
      return { id: created.id, mode: 'created' as const };
    });

    return {
      id: result.id,
      mode: result.mode,
      propertyGroupName: group.groupName,
      planName: plan.planName,
    };
  }

  async updateSubscriptionPlanStatus(
    id: string,
    status: 'ACTIVE' | 'SUSPENDED',
  ) {
    const existing = await this.prisma.subscriptionPlan.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Subscription plan not found');

    const updated = await this.prisma.subscriptionPlan.update({
      where: { id },
      data:
        status === 'SUSPENDED'
          ? { deletedAt: new Date() }
          : { deletedAt: null },
      select: { id: true, deletedAt: true, updatedAt: true },
    });

    return {
      id: updated.id,
      status: updated.deletedAt ? 'SUSPENDED' : 'ACTIVE',
      updatedAt: updated.updatedAt.toISOString(),
    };
  }

  async getAccessMenus() {
    const rows = await this.prisma.featureMenu.findMany({
      where: { deletedAt: null, isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
      select: {
        id: true,
        code: true,
        label: true,
        routePattern: true,
        sortOrder: true,
      },
    });

    return rows.map((row) => ({
      id: row.id,
      code: row.code,
      label: row.label,
      routePattern: row.routePattern,
      sortOrder: row.sortOrder,
    }));
  }

  async getAccessPermissions() {
    const rows = await this.prisma.featurePermission.findMany({
      where: { deletedAt: null, isActive: true },
      orderBy: [{ moduleCode: 'asc' }, { action: 'asc' }],
      select: {
        id: true,
        code: true,
        moduleCode: true,
        action: true,
        description: true,
      },
    });

    return rows.map((row) => ({
      id: row.id,
      code: row.code,
      moduleCode: row.moduleCode,
      action: row.action,
      description: row.description,
    }));
  }

  async getAudit(params: {
    page: number;
    limit: number;
    tableName?: string;
    userId?: string;
    action?: 'INSERT' | 'UPDATE' | 'DELETE';
    dateFrom?: string;
    dateTo?: string;
  }) {
    const { page, limit, tableName, userId, action, dateFrom, dateTo } = params;
    const skip = (page - 1) * limit;

    const where: Record<string, unknown> = {};
    if (tableName?.trim()) where.tableName = tableName.trim();
    if (userId?.trim()) where.userId = userId.trim();
    if (action) where.action = action;
    if (dateFrom || dateTo) {
      where.createdAt = {
        ...(dateFrom ? { gte: new Date(dateFrom) } : {}),
        ...(dateTo ? { lte: new Date(dateTo) } : {}),
      };
    }

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.auditTrail.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          tableName: true,
          recordId: true,
          action: true,
          oldValues: true,
          newValues: true,
          ipAddress: true,
          requestId: true,
          createdAt: true,
          user: { select: { id: true, email: true, userType: true } },
        },
      }),
      this.prisma.auditTrail.count({ where }),
    ]);

    return {
      data: rows.map((r) => ({
        id: r.id.toString(),
        tableName: r.tableName,
        recordId: r.recordId,
        action: r.action,
        oldValues: r.oldValues ?? null,
        newValues: r.newValues ?? null,
        performedBy: r.user
          ? { id: r.user.id, email: r.user.email, userType: r.user.userType }
          : null,
        ipAddress: r.ipAddress ?? null,
        requestId: r.requestId ?? null,
        createdAt: r.createdAt.toISOString(),
      })),
      meta: { total, page, limit },
    };
  }
}
