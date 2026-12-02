import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { HealthCheckResult } from '@nestjs/terminus';
import { map, catchError, throwError, type Observable } from 'rxjs';

/**
 * The public shape of `GET /health`: overall liveness plus a per-dependency
 * up/down map, with EVERY per-indicator extra key stripped.
 */
export interface PublicHealthResult {
  status: HealthCheckResult['status'];
  checks: Record<string, 'up' | 'down'>;
}

/**
 * Reduce a Terminus {@link HealthCheckResult} to liveness only. Terminus embeds
 * per-indicator diagnostics in `details` — notably the built-in
 * `TypeOrmHealthIndicator`, which cannot be edited in place, leaks the pg
 * driver error (internal host:port) on failure. We derive up/down solely from
 * each indicator's `status` and DISCARD every other key, so no operational
 * detail reaches an unauthenticated caller.
 */
function reduceHealthResult(result: HealthCheckResult): PublicHealthResult {
  const checks: Record<string, 'up' | 'down'> = {};
  const details = result.details ?? {};
  for (const name of Object.keys(details)) {
    const entry = details[name];
    checks[name] = entry && entry.status === 'up' ? 'up' : 'down';
  }
  return { status: result.status, checks };
}

/** Narrow an unknown HttpException body to a Terminus HealthCheckResult. */
function isHealthCheckResult(body: unknown): body is HealthCheckResult {
  return (
    typeof body === 'object' &&
    body !== null &&
    'status' in body &&
    'details' in body
  );
}

/**
 * Strip operational detail from the `GET /health` body on BOTH the success and
 * the failure path. On success Terminus returns the `HealthCheckResult`; on
 * failure it throws a `ServiceUnavailableException` whose response body IS the
 * result. We reduce both through {@link reduceHealthResult} — preserving the
 * HTTP 503 on failure — so the DB indicator's driver-error leak (and any future
 * indicator's extras) is neutralized generically, before the body is sent.
 */
@Injectable()
export class HealthResponseInterceptor implements NestInterceptor {
  intercept(
    _context: ExecutionContext,
    next: CallHandler,
  ): Observable<PublicHealthResult> {
    return next.handle().pipe(
      map((result: HealthCheckResult) => reduceHealthResult(result)),
      catchError((error: unknown) => throwError(() => this.reduceError(error))),
    );
  }

  private reduceError(error: unknown): unknown {
    if (error instanceof ServiceUnavailableException) {
      const body = error.getResponse();
      if (isHealthCheckResult(body)) {
        // Re-throw the same 503 status, but with the reduced body.
        return new ServiceUnavailableException(reduceHealthResult(body));
      }
    }
    return error;
  }
}
