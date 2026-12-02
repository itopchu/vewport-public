import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import {
  Strategy,
  type MicrosoftStrategyOptions,
} from 'passport-microsoft';
import type { VerifyCallback } from 'passport-oauth2';
import type { EnvConfig } from '../../../config/app.config';
import { AuthService } from '../auth.service';
import { resolveCallbackUrl } from './callback-url.util';
import type { AuthenticatedUser } from '../types/authenticated-user';

/**
 * Microsoft OAuth2 strategy (Phase 11.1 — federated SSO).
 *
 * Wraps `passport-microsoft`, which is a thin shim over
 * `passport-oauth2` that points at Microsoft's v2.0 endpoints and
 * fetches the userinfo profile from Microsoft Graph (`/me`):
 *
 *   GET  https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize
 *   POST https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token
 *   GET  https://graph.microsoft.com/v1.0/me
 *
 * `tenant` defaults to `common`, which accepts any Azure AD tenant
 * AND personal Microsoft accounts (Outlook.com, Live, Hotmail). To
 * lock the strategy to a single AAD tenant — i.e. only employees of
 * one organization — set MICROSOFT_TENANT to that tenant's GUID.
 *
 * Like the Odoo + Google strategies, this registers conditionally —
 * `isMicrosoftStrategyEnabled()` returns `false` unless both
 * MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET are set, which
 * keeps deployments without Microsoft OAuth wired up free of a
 * non-functional `/auth/microsoft` route.
 *
 * Personal MSAs (consumer accounts) carry the well-known tenant id
 * `9188040d-6c67-4c5b-b112-36a304b66dad` in the id_token. We pass
 * `emailVerified: false` for those because Microsoft doesn't verify
 * email ownership for consumer accounts the way Google does — work
 * accounts (any other tid) ARE verified by the IdP and trustworthy.
 */

const MSA_CONSUMER_TENANT_ID = '9188040d-6c67-4c5b-b112-36a304b66dad';

/**
 * Microsoft Graph `/me` payload shape we consume. `passport-microsoft`
 * normalizes a subset of these into `profile.name` and
 * `profile.emails`, but exposes the raw payload via `profile._json`
 * — that's where we pull the home-tenant id from to detect
 * consumer (MSA) accounts.
 */
interface MicrosoftRawProfile {
  id?: string;
  tid?: string;
  mail?: string;
  userPrincipalName?: string;
}

interface MicrosoftProfile {
  provider: 'microsoft';
  id?: string;
  displayName?: string;
  name?: { givenName?: string; familyName?: string };
  emails?: Array<{ value: string; type?: string }>;
  userPrincipalName?: string;
  _json?: MicrosoftRawProfile;
}

export function isMicrosoftStrategyEnabled(
  config: ConfigService<EnvConfig, true>,
): boolean {
  const clientId = config.get('MICROSOFT_CLIENT_ID', { infer: true });
  const clientSecret = config.get('MICROSOFT_CLIENT_SECRET', { infer: true });
  return Boolean(clientId && clientSecret);
}

@Injectable()
export class MicrosoftStrategy extends PassportStrategy(Strategy, 'microsoft') {
  private readonly logger = new Logger(MicrosoftStrategy.name);

  constructor(
    config: ConfigService<EnvConfig, true>,
    private readonly auth: AuthService,
  ) {
    const clientId = config.get('MICROSOFT_CLIENT_ID', { infer: true }) ?? '';
    const clientSecret =
      config.get('MICROSOFT_CLIENT_SECRET', { infer: true }) ?? '';
    const tenant = config.get('MICROSOFT_TENANT', { infer: true }) ?? 'common';
    const callbackURL = resolveCallbackUrl(
      config.get('MICROSOFT_CALLBACK_URL', { infer: true }),
      config.get('API_URL', { infer: true }),
      '/v1/auth/microsoft/callback',
    );

    const opts: MicrosoftStrategyOptions = {
      clientID: clientId,
      clientSecret,
      callbackURL,
      tenant,
      scope: ['user.read', 'openid', 'email', 'profile'],
    };

    super(opts);
  }

  async validate(
    _accessToken: string,
    _refreshToken: string,
    profile: MicrosoftProfile,
    done: VerifyCallback,
  ): Promise<void> {
    try {
      const email =
        profile.emails?.[0]?.value ||
        profile._json?.mail ||
        profile._json?.userPrincipalName ||
        profile.userPrincipalName ||
        '';

      if (!email) {
        throw new Error('Microsoft profile response missing email claim');
      }

      const fallbackParts = (profile.displayName ?? '').trim().split(/\s+/);
      const firstName =
        profile.name?.givenName?.trim() ||
        fallbackParts[0] ||
        email.split('@')[0] ||
        'Microsoft';
      const lastName =
        profile.name?.familyName?.trim() ||
        (fallbackParts.length > 1 ? fallbackParts.slice(1).join(' ') : '') ||
        'User';

      // Personal MSA tenant id is well-known and constant. Work / school
      // accounts carry their employer's tenant GUID — those are verified
      // by Azure AD before issuing the token, so we trust the email.
      const tid = profile._json?.tid;
      const emailVerified = tid !== MSA_CONSUMER_TENANT_ID;

      const user = await this.auth.findOrCreateOAuthUser({
        email,
        firstName,
        lastName,
        provider: 'microsoft',
        emailVerified,
        subjectId: profile.id ?? profile._json?.id,
      });

      done(null, user);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Microsoft OAuth validation failed: ' + err.message,
        err.stack,
      );
      done(err, undefined as unknown as AuthenticatedUser);
    }
  }
}
