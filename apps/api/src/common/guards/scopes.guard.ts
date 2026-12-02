import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { ApiKeyScope } from '@vewport/shared-types';
import { REQUIRE_SCOPES_KEY } from '../decorators/require-scopes.decorator';
import '../types/tenant-request';

/**
 * P3 — enforces `@RequireScopes(...)` for X-API-Key requests.
 *
 * - A first-party JWT/web request has no `req.apiKeyId` → the check is BYPASSED
 *   (full first-party access, unchanged behaviour).
 * - A key-auth request must carry EVERY required scope in `req.apiKeyScopes`
 *   (set by ApiKeyGuard from the key's `scopes` column). A key with no scopes
 *   therefore stays read-only — existing keys keep their exact behaviour.
 *
 * Compose AFTER DualAuthGuard + RolesGuard: a write needs the creator's org role
 * (RolesGuard) AND the key scope (this guard).
 */
@Injectable()
export class ScopesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<
      ApiKeyScope[] | undefined
    >(REQUIRE_SCOPES_KEY, [context.getHandler(), context.getClass()]);
    if (!required || required.length === 0) {
      return true;
    }

    const req = context.switchToHttp().getRequest<Request>();
    // Not a key-auth request → first-party access, scope check does not apply.
    if (!req.apiKeyId) {
      return true;
    }

    const granted = new Set<string>(req.apiKeyScopes ?? []);
    const missing = required.filter((s) => !granted.has(s));
    if (missing.length > 0) {
      throw new ForbiddenException(
        'API key is missing required scope(s): ' +
          missing.join(', ') +
          '. Mint a key with these scopes to perform this action.',
      );
    }
    return true;
  }
}
