import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import {
  Strategy,
  type Profile,
  type StrategyOptions,
  type VerifyCallback,
} from 'passport-google-oauth20';
import type { EnvConfig } from '../../../config/app.config';
import { AuthService } from '../auth.service';
import { resolveCallbackUrl } from './callback-url.util';
import type { AuthenticatedUser } from '../types/authenticated-user';

/**
 * Google OAuth2 strategy (Phase 11.1 — federated SSO).
 *
 * Uses the standard Google OAuth2 / OpenID Connect flow:
 *
 *   GET  https://accounts.google.com/o/oauth2/v2/auth   — authorization
 *   POST https://oauth2.googleapis.com/token            — token exchange
 *   GET  https://www.googleapis.com/oauth2/v3/userinfo  — userinfo
 *
 * `passport-google-oauth20` handles all three legs and surfaces the
 * normalized profile to `validate()` — we only need to map it onto
 * the shared `findOrCreateOAuthUser` contract.
 *
 * Like the Odoo strategy, this registers conditionally —
 * `isGoogleStrategyEnabled()` returns `false` unless GOOGLE_CLIENT_ID
 * and GOOGLE_CLIENT_SECRET are both set, which keeps deployments
 * without Google OAuth wired up free of a non-functional `/auth/google`
 * route.
 *
 * Match strategy mirrors the rest of the OAuth providers — we pass the
 * stable Google subject id (`profile.id`) so `findOrCreateOAuthUser` binds
 * it in `oauth_identities` and matches a returning user by identity, not by
 * email. Google verifies the email claim for both Workspace and personal
 * accounts, so an email-only first link is a verified link.
 */

export function isGoogleStrategyEnabled(config: ConfigService<EnvConfig, true>): boolean {
  const clientId = config.get('GOOGLE_CLIENT_ID', { infer: true });
  const clientSecret = config.get('GOOGLE_CLIENT_SECRET', { infer: true });
  return Boolean(clientId && clientSecret);
}

@Injectable()
export class GoogleStrategy extends PassportStrategy(Strategy, 'google') {
  private readonly logger = new Logger(GoogleStrategy.name);

  constructor(
    config: ConfigService<EnvConfig, true>,
    private readonly auth: AuthService,
  ) {
    const clientId = config.get('GOOGLE_CLIENT_ID', { infer: true }) ?? '';
    const clientSecret = config.get('GOOGLE_CLIENT_SECRET', { infer: true }) ?? '';
    const callbackURL = resolveCallbackUrl(
      config.get('GOOGLE_CALLBACK_URL', { infer: true }),
      config.get('API_URL', { infer: true }),
      '/v1/auth/google/callback',
    );

    const opts: StrategyOptions = {
      clientID: clientId,
      clientSecret,
      callbackURL,
      scope: ['email', 'profile'],
    };

    super(opts);
  }

  async validate(
    _accessToken: string,
    _refreshToken: string,
    profile: Profile,
    done: VerifyCallback,
  ): Promise<void> {
    try {
      const email = profile.emails?.[0]?.value;
      if (!email) {
        throw new Error('Google profile response missing email claim');
      }

      const fallbackParts = (profile.displayName ?? '').trim().split(/\s+/);
      const firstName =
        profile.name?.givenName?.trim() ||
        fallbackParts[0] ||
        email.split('@')[0] ||
        'Google';
      const lastName =
        profile.name?.familyName?.trim() ||
        (fallbackParts.length > 1 ? fallbackParts.slice(1).join(' ') : '') ||
        'User';

      const user = await this.auth.findOrCreateOAuthUser({
        email,
        firstName,
        lastName,
        provider: 'google',
        subjectId: profile.id,
      });

      done(null, user);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('Google OAuth validation failed: ' + err.message, err.stack);
      done(err, undefined as unknown as AuthenticatedUser);
    }
  }
}
