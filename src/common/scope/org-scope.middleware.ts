import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { runWithScopeHolder } from './org-scope.context';

/**
 * Opens the per-request scope holder. Everything downstream of `next()` —
 * guards, interceptors, the handler and anything it awaits — runs inside the
 * same async context, so OrgScopeGuard can record the resolved organization and
 * the Prisma extension can read it back.
 */
@Injectable()
export class OrgScopeMiddleware implements NestMiddleware {
  use(_req: Request, _res: Response, next: NextFunction) {
    runWithScopeHolder(() => next());
  }
}
