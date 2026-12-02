import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { QueryFailedError } from 'typeorm';
import type { ApiErrorPayload, ApiErrorResponse } from '@vewport/shared-types';
import {
  BillingPlan,
  FREE_PERIOD_EXPIRED_CODE,
  PLAN_LIMIT_ERROR_CODE,
} from '@vewport/shared-types';
import { captureException } from '../../config/sentry';
import { httpDiagnosticLabel } from '../logging/http-diagnostic.util';

interface HttpExceptionBody {
  code?: string;
  message?: string | string[];
  error?: string;
  details?: unknown;
  [key: string]: unknown;
}

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const { status, payload } = this.resolve(exception, request);
    const diagnostic = `${httpDiagnosticLabel(request)} -> ${status} ${this.defaultCode(status)}`;

    if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
      // Driver messages/stack headers may contain SQL, parameters or content.
      // Do not attach the raw exception as a cause or SDK context either.
      const failure = new Error(
        exception instanceof QueryFailedError ? 'Database request failed' : 'API request failed',
      );
      this.logger.error(diagnostic, failure.stack);
      void captureException(failure).catch(() => {
        this.logger.warn('API error reporting failed');
      });
    } else {
      this.logger.warn(diagnostic);
    }

    const body: ApiErrorResponse = { success: false, error: payload };
    response.status(status).json(body);
  }

  private resolve(
    exception: unknown,
    request: Request,
  ): { status: number; payload: ApiErrorPayload } {
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const raw = exception.getResponse();

      if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
        return { status, payload: this.publicServerFailure(status, raw, request) };
      }

      if (typeof raw === 'string') {
        return {
          status,
          payload: { code: this.defaultCode(status), message: raw },
        };
      }

      if (raw !== null && typeof raw === 'object') {
        const body = raw as HttpExceptionBody;
        const messageValue = Array.isArray(body.message)
          ? body.message.join(', ')
          : (body.message ?? body.error ?? exception.message);
        const { code, message: _message, error: _error, details } = body;
        return {
          status,
          payload: {
            code: typeof code === 'string' ? code : this.defaultCode(status),
            message: typeof messageValue === 'string' ? messageValue : 'Request failed',
            ...(details !== undefined ? { details } : {}),
            ...this.publicBusinessFields(status, body),
          },
        };
      }

      return {
        status,
        payload: { code: this.defaultCode(status), message: exception.message },
      };
    }

    if (exception instanceof QueryFailedError) {
      return {
        status: HttpStatus.INTERNAL_SERVER_ERROR,
        payload: {
          code: 'DATABASE_ERROR',
          message: 'A database error occurred',
        },
      };
    }

    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      payload: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred',
      },
    };
  }

  private publicBusinessFields(status: number, body: HttpExceptionBody): Record<string, unknown> {
    if (status !== HttpStatus.FORBIDDEN) return {};
    const upgradePath = body.upgradePath;
    const validPath =
      typeof upgradePath === 'string' &&
      /^\/billing(?:\?suggested=(free|starter|professional|custom|enterprise))?$/.test(upgradePath);
    if (
      body.code === PLAN_LIMIT_ERROR_CODE &&
      validPath &&
      typeof body.limit === 'number' &&
      Number.isSafeInteger(body.limit) &&
      body.limit >= 0 &&
      typeof body.current === 'number' &&
      Number.isSafeInteger(body.current) &&
      body.current >= 0 &&
      Object.values(BillingPlan).some((plan) => body.plan === plan) &&
      ['screens', 'storageBytes', 'designs', 'previewRecordings'].some((kind) => body.kind === kind)
    ) {
      return {
        limit: body.limit,
        current: body.current,
        plan: body.plan,
        kind: body.kind,
        upgradePath,
      };
    }
    if (
      body.code === FREE_PERIOD_EXPIRED_CODE &&
      validPath &&
      typeof body.freeExpiresAt === 'string' &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(body.freeExpiresAt) &&
      Number.isFinite(Date.parse(body.freeExpiresAt))
    ) {
      return { freeExpiresAt: body.freeExpiresAt, upgradePath };
    }
    return {};
  }

  private publicServerFailure(
    status: number,
    raw: string | object,
    request: Request,
  ): ApiErrorPayload {
    // Only named, validated public contracts survive a server failure. Never
    // forward arbitrary 5xx messages/details/custom exception properties.
    if (status === HttpStatus.SERVICE_UNAVAILABLE && typeof raw === 'object' && raw !== null) {
      const body = raw as Record<string, unknown>;
      if (body.code === 'WIDGET_STORAGE_INVENTORY_PENDING') {
        return {
          code: 'WIDGET_STORAGE_INVENTORY_PENDING',
          message:
            'Widget storage inventory or cleanup must finish before storage usage can be confirmed',
        };
      }
      if (
        httpDiagnosticLabel(request) === 'GET /health' &&
        (body.status === 'error' || body.status === 'shutting_down') &&
        typeof body.checks === 'object' &&
        body.checks !== null
      ) {
        const source = body.checks as Record<string, unknown>;
        const checks: Record<string, 'up' | 'down'> = {};
        for (const name of ['database', 'redis', 'storage']) {
          if (source[name] === 'up' || source[name] === 'down') checks[name] = source[name];
        }
        return {
          code: this.defaultCode(status),
          message: 'Service is unavailable',
          status: body.status,
          checks,
        };
      }
    }
    return { code: this.defaultCode(status), message: 'An unexpected error occurred' };
  }

  private defaultCode(status: number): string {
    switch (status) {
      case HttpStatus.BAD_REQUEST:
        return 'BAD_REQUEST';
      case HttpStatus.UNAUTHORIZED:
        return 'UNAUTHORIZED';
      case HttpStatus.FORBIDDEN:
        return 'FORBIDDEN';
      case HttpStatus.NOT_FOUND:
        return 'NOT_FOUND';
      case HttpStatus.CONFLICT:
        return 'CONFLICT';
      case HttpStatus.UNPROCESSABLE_ENTITY:
        return 'UNPROCESSABLE_ENTITY';
      case HttpStatus.TOO_MANY_REQUESTS:
        return 'RATE_LIMITED';
      default:
        return status >= 500 ? 'INTERNAL_ERROR' : 'HTTP_ERROR';
    }
  }
}
