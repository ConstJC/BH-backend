import { SetMetadata } from '@nestjs/common';

export const SYSTEM_SCOPE_KEY = 'renthub:systemScope';

/**
 * Marks a route as deliberately cross-organization: platform-admin endpoints,
 * gateway webhooks, and the handful of authenticated routes that resolve their
 * own subject (for example "list the organizations I belong to").
 *
 * The reason is required and shows up in audit output, so an unscoped route is
 * always a decision someone wrote down. Without this decorator and without a
 * :pgId in the path, any query against a scoped model throws.
 */
export const SystemScope = (reason: string) =>
  SetMetadata(SYSTEM_SCOPE_KEY, reason);
