import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { JwtPayload } from '../types';
import type { AppRequest } from '../../common/types/app-request';

export const CurrentUser = createParamDecorator(
  (data: keyof JwtPayload | undefined, ctx: ExecutionContext) => {
    const user: JwtPayload | undefined = ctx
      .switchToHttp()
      .getRequest<AppRequest>().user;
    return data ? user?.[data] : user;
  },
);
