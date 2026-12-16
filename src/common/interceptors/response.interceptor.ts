import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  Logger,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { Response, Request } from 'express';
import { PaginationMeta } from '../dto/pagination.dto';
import { serializeDecimals } from './decimal-serializer';

export interface ApiResponse<T> {
  data: T;
  meta?: PaginationMeta;
}

@Injectable()
export class ResponseInterceptor<T> implements NestInterceptor<
  T,
  ApiResponse<T>
> {
  private readonly logger = new Logger(ResponseInterceptor.name);

  intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Observable<ApiResponse<T>> {
    const response = context.switchToHttp().getResponse<Response>();
    const request = context.switchToHttp().getRequest<Request>();

    return next.handle().pipe(
      map((value: unknown) => {
        const message = response.statusCode < 400 ? 'OK' : 'Error';
        this.logger.log(
          `Endpoint accessed: ${request.method} ${request.originalUrl} - Status: ${response.statusCode} (${message})`,
        );

        // Every money and rate column is a Prisma Decimal, which
        // JSON.stringify renders as Decimal.js internals. Converting here
        // covers every response rather than relying on each service to map
        // its own amounts.
        const payload = serializeDecimals(value);

        // If already wrapped (e.g. controller returned { data, meta }), pass through
        if (
          payload &&
          typeof payload === 'object' &&
          'data' in payload &&
          Object.keys(payload).length <= 2
        ) {
          return payload as ApiResponse<T>;
        }
        // 204 No Content: some endpoints return nothing
        if (response.statusCode === 204) {
          return payload as ApiResponse<T>;
        }
        return { data: payload } as ApiResponse<T>;
      }),
    );
  }
}
