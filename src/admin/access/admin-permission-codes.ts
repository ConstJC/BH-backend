/**
 * What a RentHub team role may do in the admin console. Every admin route
 * declares exactly one of these (or is explicitly self-service), and a test
 * fails if one does not.
 *
 * Not the landlord plan catalog: `PERMISSION_CODES` (access-control) says what a
 * subscription plan includes, these say what a RentHub staff role may do.
 * `prisma/reference-data.ts` seeds the labels and the launch roles.
 */
export const ADMIN_PERMISSION_CODES = {
  DASHBOARD_VIEW: 'ADMIN_DASHBOARD_VIEW',
  USER_VIEW: 'ADMIN_USER_VIEW',
  USER_CREATE: 'ADMIN_USER_CREATE',
  USER_EDIT: 'ADMIN_USER_EDIT',
  USER_ASSIGN_ROLE: 'ADMIN_USER_ASSIGN_ROLE',
  ORG_VIEW: 'ADMIN_ORG_VIEW',
  ORG_CREATE: 'ADMIN_ORG_CREATE',
  ORG_EDIT: 'ADMIN_ORG_EDIT',
  ORG_SUSPEND: 'ADMIN_ORG_SUSPEND',
  SUBSCRIPTION_VIEW: 'ADMIN_SUBSCRIPTION_VIEW',
  SUBSCRIPTION_ASSIGN: 'ADMIN_SUBSCRIPTION_ASSIGN',
  PLAN_VIEW: 'ADMIN_PLAN_VIEW',
  PLAN_CREATE: 'ADMIN_PLAN_CREATE',
  PLAN_EDIT: 'ADMIN_PLAN_EDIT',
  ADDON_VIEW: 'ADMIN_ADDON_VIEW',
  ADDON_EDIT: 'ADMIN_ADDON_EDIT',
  AUDIT_VIEW: 'ADMIN_AUDIT_VIEW',
  ROLE_VIEW: 'ADMIN_ROLE_VIEW',
  ROLE_MANAGE: 'ADMIN_ROLE_MANAGE',
  MENU_VIEW: 'ADMIN_MENU_VIEW',
  MENU_MANAGE: 'ADMIN_MENU_MANAGE',
} as const;

export type AdminPermissionCode =
  (typeof ADMIN_PERMISSION_CODES)[keyof typeof ADMIN_PERMISSION_CODES];

/** The role that always passes every check. Looked up by code, never by id. */
export const SUPER_ADMIN_ROLE_CODE = 'SUPER_ADMIN';
