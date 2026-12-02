import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy, type StrategyOptions, type VerifyCallback } from 'passport-oauth2';
import type { EnvConfig } from '../../../config/app.config';
import { AuthService } from '../auth.service';
import { resolveCallbackUrl } from './callback-url.util';
import type { AuthenticatedUser } from '../types/authenticated-user';

/**
 * Odoo OAuth2 strategy (Phase 9 — federated SSO).
 *
 * Odoo can act as an OAuth2 / OpenID provider via its built-in
 * `auth_oauth` module. The customer's Odoo instance exposes:
 *
 *   GET  https://<host>/oauth2/auth      — authorization endpoint
 *   POST https://<host>/oauth2/token     — token exchange
 *   GET  https://<host>/oauth2/userinfo  — returns email + name
 *
 * `passport-oauth2` is a generic OAuth2 strategy — it doesn't know
 * how to fetch userinfo on its own, so we do that explicitly inside
 * `validate()` using the access token.
 *
 * The strategy registers conditionally — `OdooStrategyOrNull()` returns
 * `null` when ODOO_OAUTH_HOST / CLIENT_ID / CLIENT_SECRET aren't all
 * set, which keeps SaaS deployments without an Odoo backend free of
 * a non-functional `/auth/odoo` route.
 *
 * Match strategy mirrors the rest of the OAuth providers — we pass the OIDC
 * `sub` so `findOrCreateOAuthUser` binds the provider identity and matches a
 * returning user by (provider, subject), not by email.
 */

interface OdooUserinfo {
  sub?: string;
  email?: string;
  name?: string;
  given_name?: string;
  family_name?: string;
}

export function isOdooStrategyEnabled(config: ConfigService<EnvConfig, true>): boolean {
  const host = config.get('ODOO_OAUTH_HOST', { infer: true });
  const clientId = config.get('ODOO_OAUTH_CLIENT_ID', { infer: true });
  const clientSecret = config.get('ODOO_OAUTH_CLIENT_SECRET', { infer: true });
  return Boolean(host && clientId && clientSecret);
}

@Injectable()
export class OdooStrategy extends PassportStrategy(Strategy, 'odoo') {
  private readonly logger = new Logger(OdooStrategy.name);
  private readonly userinfoUrl: string;

  constructor(
    config: ConfigService<EnvConfig, true>,
    private readonly auth: AuthService,
  ) {
    const host = (config.get('ODOO_OAUTH_HOST', { infer: true }) ?? '').replace(/\/$/, '');
    const clientId = config.get('ODOO_OAUTH_CLIENT_ID', { infer: true }) ?? '';
    const clientSecret = config.get('ODOO_OAUTH_CLIENT_SECRET', { infer: true }) ?? '';
    const callbackURL = resolveCallbackUrl(
      config.get('ODOO_OAUTH_CALLBACK_URL', { infer: true }),
      config.get('API_URL', { infer: true }),
      '/v1/auth/odoo/callback',
    );

    const opts: StrategyOptions = {
      authorizationURL: host + '/oauth2/auth',
      tokenURL: host + '/oauth2/token',
      clientID: clientId,
      clientSecret,
      callbackURL,
      scope: ['openid', 'profile', 'email'],
    };

    super(opts);
    this.userinfoUrl = host + '/oauth2/userinfo';
  }

  async validate(
    accessToken: string,
    _refreshToken: string,
    _profile: unknown,
    done: VerifyCallback,
  ): Promise<void> {
    try {
      const response = await fetch(this.userinfoUrl, {
        headers: { Authorization: 'Bearer ' + accessToken },
      });
      if (!response.ok) {
        const body = await response.text().catch(() => '');
        throw new Error(
          'Odoo userinfo request failed (' + response.status + '): ' + body.slice(0, 200),
        );
      }

      const userinfo = (await response.json()) as OdooUserinfo;
      if (!userinfo.email) {
        throw new Error('Odoo userinfo response missing email claim');
      }

      const fallbackParts = (userinfo.name ?? '').trim().split(/\s+/);
      const firstName =
        userinfo.given_name?.trim() ||
        fallbackParts[0] ||
        userinfo.email.split('@')[0] ||
        'Odoo';
      const lastName =
        userinfo.family_name?.trim() ||
        (fallbackParts.length > 1 ? fallbackParts.slice(1).join(' ') : '') ||
        'User';

      const user = await this.auth.findOrCreateOAuthUser({
        email: userinfo.email,
        firstName,
        lastName,
        provider: 'odoo',
        subjectId: userinfo.sub,
      });

      done(null, user);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('Odoo OAuth validation failed: ' + err.message, err.stack);
      done(err, undefined as unknown as AuthenticatedUser);
    }
  }
}
