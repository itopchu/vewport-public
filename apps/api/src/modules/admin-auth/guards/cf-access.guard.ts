import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as jwt from 'jsonwebtoken';
import type { Request } from 'express';
import type { EnvConfig } from '../../../config/app.config';

interface CfPublicCert {
  kid: string;
  cert: string;
}

/**
 * Layer-2 defense-in-depth (DARK by default): verifies the
 * `Cf-Access-Jwt-Assertion` Cloudflare injects on requests that cleared the
 * Zero Trust Access policy (email OTP) on `admin.vewport.com`, against the
 * team's rotating public certs, pinned to the Application Audience (AUD).
 *
 * No-op (allows everything) until BOTH `CF_ACCESS_TEAM_DOMAIN` and
 * `CF_ACCESS_AUD` are set, so the app deploys before CF Access is provisioned.
 *
 * TOPOLOGY NOTE: CF injects the assertion only on requests to a hostname that
 * sits behind an Access app. The browser calls the API at `api.vewport.com`,
 * so enabling this guard requires ALSO fronting `api.vewport.com/v1/admin/*`
 * with an Access app (same AUD) and forwarding credentials — see
 * docs/EXTERNAL_PREREQS.md §8. Until then, leave it dark; the edge gate on the
 * web host plus the separate admin JWT already protect the console.
 */
@Injectable()
export class CfAccessGuard implements CanActivate {
  private readonly logger = new Logger(CfAccessGuard.name);
  private readonly teamHost: string | null;
  private readonly aud: string | null;
  private certs: CfPublicCert[] = [];
  private certsExpireAt = 0;

  constructor(config: ConfigService<EnvConfig, true>) {
    const team = config.get('CF_ACCESS_TEAM_DOMAIN', { infer: true });
    const aud = config.get('CF_ACCESS_AUD', { infer: true });
    this.aud = aud && aud.length > 0 ? aud : null;
    this.teamHost =
      team && team.length > 0
        ? team.includes('.')
          ? team.replace(/^https?:\/\//, '').replace(/\/.*$/, '')
          : team + '.cloudflareaccess.com'
        : null;
  }

  private get enabled(): boolean {
    return this.teamHost !== null && this.aud !== null;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!this.enabled) {
      return true; // dark until Cloudflare Access is wired
    }
    const req = context.switchToHttp().getRequest<Request>();
    const token = this.extractToken(req);
    if (!token) {
      throw new ForbiddenException('Missing Cloudflare Access assertion');
    }
    const certs = await this.getCerts();
    const issuer = 'https://' + this.teamHost;
    for (const { cert } of certs) {
      try {
        jwt.verify(token, cert, {
          algorithms: ['RS256'],
          audience: this.aud as string,
          issuer,
        });
        return true;
      } catch {
        // Try the next cert — Cloudflare publishes several during rotation.
      }
    }
    this.logger.warn('Cloudflare Access assertion failed verification');
    throw new ForbiddenException('Invalid Cloudflare Access assertion');
  }

  private extractToken(req: Request): string | null {
    const header = req.headers['cf-access-jwt-assertion'];
    if (typeof header === 'string' && header.length > 0) {
      return header;
    }
    const cookie = req.headers.cookie ?? '';
    const match = cookie.match(/(?:^|;\s*)CF_Authorization=([^;]+)/);
    return match ? decodeURIComponent(match[1] as string) : null;
  }

  /** Fetch + cache (1h) the team's Access signing certs. Serve stale on fetch failure. */
  private async getCerts(): Promise<CfPublicCert[]> {
    if (this.certs.length > 0 && Date.now() < this.certsExpireAt) {
      return this.certs;
    }
    const url = 'https://' + this.teamHost + '/cdn-cgi/access/certs';
    let res: Response;
    try {
      res = await fetch(url);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error('Failed to fetch Cloudflare Access certs: ' + message);
      if (this.certs.length > 0) return this.certs;
      throw new ForbiddenException('Cloudflare Access verification unavailable');
    }
    if (!res.ok) {
      this.logger.error('Cloudflare Access certs endpoint returned ' + res.status);
      if (this.certs.length > 0) return this.certs;
      throw new ForbiddenException('Cloudflare Access verification unavailable');
    }
    const body = (await res.json()) as { public_certs?: CfPublicCert[] };
    const certs = Array.isArray(body.public_certs)
      ? body.public_certs.filter((c) => c && typeof c.cert === 'string' && c.cert.length > 0)
      : [];
    if (certs.length > 0) {
      this.certs = certs;
      this.certsExpireAt = Date.now() + 60 * 60 * 1000;
    }
    return this.certs;
  }
}
