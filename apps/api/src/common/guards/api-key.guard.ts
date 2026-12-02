import {
  CanActivate,
  ExecutionContext,
  forwardRef,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { API_KEY_INVALID_CODE } from '@vewport/shared-types';
import { ApiKeysService } from '../../modules/api-keys/api-keys.service';
import type { AuthenticatedUser } from '../../modules/auth/types/authenticated-user';
import { OrganizationsService } from '../../modules/organizations/organizations.service';
import { UsersService } from '../../modules/users/users.service';
import type { User } from '../../modules/users/entities/user.entity';
import '../types/tenant-request';

const API_KEY_HEADER = 'x-api-key';

interface ApiKeyedRequest extends Request {
  apiKeyId?: string;
  user?: AuthenticatedUser;
}

/**
 * Authenticates a request via an `X-API-Key` header. If the header is
 * absent the guard returns `false` so the composed `DualAuthGuard` can fall
 * through to JWT. If the header is present but the key is invalid or the
 * creating user is deleted, disabled, or no longer an active member, the guard
 * throws a 401 with `code === 'API_KEY_INVALID'`.
 *
 * On success the guard populates:
 *   - `request.apiKeyId` — the row id, for audit.
 *   - `request.orgId` — the key's organization id (pre-seeds TenantGuard so
 *     downstream role/tenant checks still work).
 *   - `request.orgRole` + `request.membership` — the creator's role + row.
 *   - `request.user` — a synthetic `AuthenticatedUser` for the creator,
 *     matching the shape JwtAuthGuard produces.
 *
 * Populating `orgId`/`orgRole`/`membership` eagerly means `TenantGuard` and
 * `RolesGuard` short-circuit correctly when composed after `DualAuthGuard`.
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  private readonly logger = new Logger(ApiKeyGuard.name);

  constructor(
    @Inject(forwardRef(() => ApiKeysService))
    private readonly apiKeys: ApiKeysService,
    @Inject(forwardRef(() => OrganizationsService))
    private readonly organizations: OrganizationsService,
    @Inject(forwardRef(() => UsersService))
    private readonly users: UsersService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<ApiKeyedRequest>();
    const headerValue = req.headers[API_KEY_HEADER];
    const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      // Absent header — let the composed guard fall through to JWT.
      return false;
    }

    const key = raw.trim();
    const apiKey = await this.apiKeys.findByKey(key);
    if (!apiKey) {
      this.logger.warn('Rejecting invalid or revoked API key');
      throw new UnauthorizedException({
        code: API_KEY_INVALID_CODE,
        message: 'API key is invalid or revoked',
      });
    }

    // Ensure the creator is still an active member of the org. If the
    // creator was removed, we treat the key as orphaned and reject.
    const membership = await this.organizations.findMembership(
      apiKey.createdByUserId,
      apiKey.organizationId,
    );
    if (!membership) {
      this.logger.warn(
        'Rejecting API key ' + apiKey.id + ' — creator ' + apiKey.createdByUserId +
          ' no longer active in org ' + apiKey.organizationId,
      );
      throw new UnauthorizedException({
        code: API_KEY_INVALID_CODE,
        message: 'API key creator no longer has access to this organization',
      });
    }

    // Resolve a synthetic AuthenticatedUser so @CurrentUser() and anything
    // else that reads req.user works transparently.
    let user: User;
    try {
      user = await this.users.findById(apiKey.createdByUserId);
    } catch (error: unknown) {
      // The creator was deleted (not just removed from the org). Treat as invalid.
      if (error instanceof NotFoundException) {
        this.logger.warn('Rejecting API key ' + apiKey.id + ' — creator no longer exists');
      } else {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error('Failed to resolve creator for API key ' + apiKey.id, err.stack);
      }
      throw new UnauthorizedException({
        code: API_KEY_INVALID_CODE,
        message: 'API key creator no longer exists',
      });
    }

    // API keys outlive JWT generations. Re-read the creator's account state
    // on every request so a platform ban/deletion also blocks integrations.
    if (user.deletedAt || user.disabledAt) {
      this.logger.warn('Rejecting API key ' + apiKey.id + ' — creator account is inactive');
      throw new UnauthorizedException({
        code: API_KEY_INVALID_CODE,
        message: 'API key creator is no longer active',
      });
    }

    req.user = {
      id: user.id,
      email: user.email,
      systemRole: user.systemRole,
      mustSetPassword: user.mustSetPassword,
      emailVerified: user.emailVerified,
    };
    req.apiKeyId = apiKey.id;
    req.orgId = apiKey.organizationId;
    req.orgRole = membership.role;
    req.membership = membership;
    // P3 — expose the key's write/publish scopes so ScopesGuard can gate the
    // agent-write endpoints. An empty array keeps the key read-only.
    req.apiKeyScopes = apiKey.scopes;
    return true;
  }
}
