import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { InjectRepository } from '@nestjs/typeorm';
import { ExtractJwt, Strategy } from 'passport-jwt';
import * as crypto from 'crypto';
import { Repository } from 'typeorm';
import { ADMIN_JWT_AUDIENCE, type AdminJWTPayload } from '@vewport/shared-types';
import type { EnvConfig } from '../../../config/app.config';
import { AdminUser } from '../entities/admin-user.entity';
import type { AuthenticatedAdmin } from '../types/authenticated-admin';

/**
 * Validates platform-admin access tokens. Registered under the `admin-jwt`
 * passport name (NOT `jwt`), keyed on `ADMIN_JWT_SECRET` (never the tenant
 * `JWT_SECRET`) and pinned to `aud: vewport-admin`, so a tenant access token
 * fails signature/audience verification here and an admin token fails on the
 * tenant strategy. When the admin secret is unset (dark deploys) we fall back
 * to a random ephemeral key so NO token ever validates — admin login is simply
 * disabled (the endpoints return 503) rather than crashing boot.
 */
@Injectable()
export class AdminJwtStrategy extends PassportStrategy(Strategy, 'admin-jwt') {
  constructor(
    config: ConfigService<EnvConfig, true>,
    @InjectRepository(AdminUser)
    private readonly adminUsers: Repository<AdminUser>,
  ) {
    // Treat an EMPTY string (the `${ADMIN_JWT_SECRET:-}` compose default in a
    // dark deploy) the same as unset — fall back to a random ephemeral key so
    // no token ever validates (admin login stays disabled) AND passport-jwt
    // always receives a non-empty secret. `?? ` alone is wrong here: it does
    // NOT catch '' (only null/undefined), so an empty secret reached
    // passport-jwt and crashed boot with "JwtStrategy requires a secret or key".
    const configured = config.get('ADMIN_JWT_SECRET', { infer: true });
    const secret =
      configured && configured.length > 0
        ? configured
        : crypto.randomBytes(48).toString('hex');
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: secret,
      algorithms: ['HS256'],
      audience: ADMIN_JWT_AUDIENCE,
    });
  }

  async validate(payload: AdminJWTPayload): Promise<AuthenticatedAdmin> {
    if (!payload.sub) {
      throw new UnauthorizedException('Invalid admin token payload');
    }
    const admin = await this.adminUsers.findOne({ where: { id: payload.sub } });
    if (!admin || !admin.isActive) {
      throw new UnauthorizedException('Admin account is inactive or removed');
    }
    // Session-generation check: a password change / TOTP reset / forced
    // sign-out bumps `tokenVersion`, instantly invalidating older tokens.
    if ((payload.tokenVersion ?? 0) !== (admin.tokenVersion ?? 0)) {
      throw new UnauthorizedException('This admin session has been revoked');
    }
    // A token is pre-TOTP (restricted) unless it explicitly carries scope
    // 'full'. Fail-safe: a missing/unknown scope is treated as `enroll`, so
    // RequireActivatedTotpGuard blocks privileged routes by default.
    const pendingTotp = payload.scope !== 'full';
    return {
      id: admin.id,
      email: admin.email,
      displayName: admin.displayName,
      totpEnabled: admin.totpEnabled,
      pendingTotp,
    };
  }
}
