import type { Request } from 'express';
import type { AccessContext } from '../../access-control/access-control.service';
import type { UserRole, UserType } from '../../generated/prisma/client';
import type { AdminAccess } from '../../admin/access/admin-access';

/** The object `JwtStrategy.validate` attaches to `request.user`. */
export interface AuthenticatedUser {
  id: string;
  sub: string;
  email: string;
  firstName: string;
  lastName: string;
  role: UserRole;
  userType: UserType;
  isEmailVerified: boolean;
}

/** Express request plus what the auth / org-scope / plan guards attach. */
export interface AppRequest extends Request {
  user?: AuthenticatedUser;
  orgMember?: { role?: { code?: string | null } | null };
  /** null/undefined = every property; an array = only these (may be empty). */
  allowedPropertyIds?: string[] | null;
  propertyGroupId?: string;
  /** RentHub team access, set by AdminPermissionGuard on admin routes. */
  adminAccess?: AdminAccess;
  planAccess?: Pick<AccessContext, 'planName' | 'menus' | 'permissions'>;
}
