import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';

export interface ErrorDetail {
  property?: string;
  message: string;
  constraints?: Record<string, string>;
}

export interface StandardErrorResponse {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

function getCodeFromStatus(status: number): string {
  const map: Record<number, string> = {
    [HttpStatus.BAD_REQUEST]: 'BAD_REQUEST',
    [HttpStatus.UNAUTHORIZED]: 'UNAUTHORIZED',
    [HttpStatus.FORBIDDEN]: 'FORBIDDEN',
    [HttpStatus.NOT_FOUND]: 'NOT_FOUND',
    [HttpStatus.CONFLICT]: 'CONFLICT',
    [HttpStatus.UNPROCESSABLE_ENTITY]: 'UNPROCESSABLE_ENTITY',
    [HttpStatus.PAYMENT_REQUIRED]: 'PAYMENT_REQUIRED',
    [HttpStatus.TOO_MANY_REQUESTS]: 'TOO_MANY_REQUESTS',
  };
  return map[status] ?? 'ERROR';
}

/**
 * Shapes any exception into the standard error envelope.
 *
 * Shared by both filters on purpose. Nest tries global filters in reverse
 * registration order, so the `@Catch()` catch-all runs first and would
 * otherwise flatten every HttpException to `exception.message` — for a
 * ValidationPipe rejection that string is the useless literal "Bad Request
 * Exception", and the per-field constraints class-validator produced are
 * thrown away. Building the body in one place makes the response identical
 * whichever filter wins.
 *
 * Returns `null` when the exception already carries a fully-formed envelope,
 * which callers pass through untouched.
 */
export function buildErrorBody(
  exception: unknown,
): StandardErrorResponse | { passthrough: Record<string, unknown> } {
  const status: HttpStatus =
    exception instanceof HttpException
      ? (exception.getStatus() as HttpStatus)
      : HttpStatus.INTERNAL_SERVER_ERROR;

  let code = getCodeFromStatus(status);
  let message =
    exception instanceof HttpException
      ? exception.message
      : 'Internal server error';
  let details: ErrorDetail[] | undefined;

  const exceptionResponse =
    exception instanceof HttpException ? exception.getResponse() : null;

  if (typeof exceptionResponse === 'object' && exceptionResponse !== null) {
    const body = exceptionResponse as Record<string, unknown>;

    if (
      body.error &&
      typeof body.error === 'object' &&
      body.error !== null &&
      typeof (body.error as Record<string, unknown>).message === 'string'
    ) {
      return { passthrough: body };
    }

    // A service that threw `{ code, message, details }` is naming a domain
    // outcome — DEPOSIT_UNRESOLVED, ILLEGAL_LEASE_TRANSITION — that a client
    // needs to branch on. Flattening it to the generic status code (CONFLICT,
    // BAD_REQUEST) throws away the only part worth programming against.
    if (typeof body.code === 'string' && body.code.length > 0) {
      code = body.code;
    }

    if (Array.isArray(body.message)) {
      // class-validator hands back one string per failed constraint. These are
      // the only thing that tells a caller *which* field is wrong.
      details = (body.message as string[]).map((m) => ({ message: m }));
      code = 'VALIDATION_ERROR';
      message =
        details.length === 1
          ? details[0].message
          : `${details.length} fields failed validation`;
    } else {
      if (typeof body.message === 'string') message = body.message;
      if (body.details && Array.isArray(body.details)) {
        details = body.details as ErrorDetail[];
        if (!body.code) code = 'VALIDATION_ERROR';
      } else if (body.details && typeof body.details === 'object') {
        // Services also pass a single object of context — the allowed states
        // for a rejected transition, say. Carry it through as one detail.
        details = [{ message: message, ...body.details }];
      } else if (
        !body.code &&
        typeof body.message === 'string' &&
        status === HttpStatus.BAD_REQUEST
      ) {
        code = 'VALIDATION_ERROR';
      }
    }
  }

  return {
    error: {
      code,
      message,
      ...(details && details.length > 0 ? { details } : {}),
    },
  };
}

@Catch(HttpException)
export class HttpExceptionFilter implements ExceptionFilter {
  catch(exception: HttpException, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    const built = buildErrorBody(exception);
    const body = 'passthrough' in built ? built.passthrough : built;
    response.status(exception.getStatus()).json(body);
  }
}

/**
 * Last-resort handler for anything that is not an HttpException.
 *
 * It logs before responding. Without that an unexpected error becomes an
 * opaque `{"code":"ERROR","message":"Internal server error"}` with no stack
 * anywhere: the vague response is right for the caller, but throwing the cause
 * away makes the failure unfindable.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const status: HttpStatus =
      exception instanceof HttpException
        ? (exception.getStatus() as HttpStatus)
        : HttpStatus.INTERNAL_SERVER_ERROR;

    if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
      this.logger.error(
        `Unhandled ${exception instanceof Error ? exception.name : typeof exception}` +
          ` on ${request.method} ${request.originalUrl}: ` +
          (exception instanceof Error ? exception.message : String(exception)),
        exception instanceof Error ? exception.stack : undefined,
      );
    }

    const built = buildErrorBody(exception);
    const body = 'passthrough' in built ? built.passthrough : built;
    response.status(status).json(body);
  }
}
