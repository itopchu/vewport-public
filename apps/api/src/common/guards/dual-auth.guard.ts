import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { Request } from 'express';
import { isObservable, lastValueFrom } from 'rxjs';
import { ApiKeyGuard } from './api-key.guard';
import { JwtAuthGuard } from '../../modules/auth/guards/jwt-auth.guard';

const API_KEY_HEADER = 'x-api-key';

/**
 * Composes `ApiKeyGuard` + `JwtAuthGuard` so a given endpoint accepts
 * either a bearer JWT (first-party web client) or an `X-API-Key` header
 * (Odoo / WordPress / custom apps).
 *
 * Selection logic:
 *   1. If `X-API-Key` is present → delegate to `ApiKeyGuard`. It throws
 *      UnauthorizedException on invalid/revoked keys so invalid keys NEVER
 *      fall through to JWT.
 *   2. Else → delegate to `JwtAuthGuard` (standard bearer flow).
 *
 * `TenantGuard` is expected to run AFTER this guard in the controller's
 * `@UseGuards(...)` tuple. ApiKeyGuard pre-populates `req.orgId`/`orgRole`/
 * `membership`, and TenantGuard validates membership again but picks up
 * the same values when called a second time.
 */
@Injectable()
export class DualAuthGuard implements CanActivate {
  private readonly logger = new Logger(DualAuthGuard.name);

  constructor(
    private readonly apiKeyGuard: ApiKeyGuard,
    private readonly jwtAuthGuard: JwtAuthGuard,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const headerValue = req.headers[API_KEY_HEADER];
    const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
    const hasApiKeyHeader = typeof raw === 'string' && raw.trim().length > 0;

    if (hasApiKeyHeader) {
      // ApiKeyGuard throws on invalid keys — no silent fall-through.
      const allowed = await this.apiKeyGuard.canActivate(context);
      return allowed === true;
    }

    // No API key header — JwtAuthGuard handles everything. Passport's
    // AuthGuard('jwt') may return boolean | Promise<boolean> | Observable<boolean>.
    const result = this.jwtAuthGuard.canActivate(context);
    if (typeof result === 'boolean') {
      return result;
    }
    if (isObservable(result)) {
      const value = await lastValueFrom(result);
      return value === true;
    }
    return (await result) === true;
  }
}
