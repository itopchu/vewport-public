import {
  CanActivate,
  ExecutionContext,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import type { Request } from 'express';
import type { EnvConfig } from '../../../config/app.config';

const PROXY_SECRET_HEADER = 'x-admin-proxy-secret';

/**
 * Requires every platform-admin API request to arrive through the
 * `admin.vewport.com` reverse proxy (the Next.js gateway that sits behind
 * Cloudflare Zero Trust), NEVER the public tenant API host. The gateway injects
 * a server-only shared secret (`X-Admin-Proxy-Secret`); a direct request to
 * `api.vewport.com/v1/admin/*` does not carry it and is rejected with 404 — so
 * the entire admin API surface (INCLUDING admin login) does not exist on the
 * public host. Combined with the admin JWT + TOTP guards that follow, the admin
 * API is reachable only via admin.vewport.com behind the Zero-Trust edge.
 *
 * No-op when `ADMIN_PROXY_SECRET` is unset, so the app boots before the secret
 * is provisioned; set the SAME value on the api and the web gateway to enforce.
 */
@Injectable()
export class AdminProxyGuard implements CanActivate {
  private readonly secret: string | null;

  constructor(config: ConfigService<EnvConfig, true>) {
    const value = config.get('ADMIN_PROXY_SECRET', { infer: true });
    this.secret = value && value.length > 0 ? value : null;
  }

  canActivate(context: ExecutionContext): boolean {
    // Dark until configured — keeps direct access working in dev / pre-rollout.
    if (!this.secret) return true;
    const req = context.switchToHttp().getRequest<Request>();
    const header = req.headers[PROXY_SECRET_HEADER];
    const provided = Array.isArray(header) ? header[0] : header;
    if (typeof provided === 'string' && this.matches(provided)) return true;
    // 404 (not 401/403): the admin API must not even appear to exist off the
    // gateway — no signal that a protected surface lives at this path.
    throw new NotFoundException();
  }

  /** Constant-time compare of SHA-256 digests (fixed length, no length leak). */
  private matches(provided: string): boolean {
    const a = crypto.createHash('sha256').update(provided).digest();
    const b = crypto.createHash('sha256').update(this.secret as string).digest();
    return crypto.timingSafeEqual(a, b);
  }
}
