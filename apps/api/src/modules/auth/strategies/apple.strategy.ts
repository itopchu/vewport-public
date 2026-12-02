import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import AppleStrategyBase from 'passport-apple';
import type { Request } from 'express';
import * as jwt from 'jsonwebtoken';
import type { EnvConfig } from '../../../config/app.config';
import { AuthService } from '../auth.service';
import { resolveCallbackUrl } from './callback-url.util';
import type { AuthenticatedUser } from '../types/authenticated-user';

/**
 * "Sign in with Apple" strategy (federated SSO).
 *
 * Apple's flow differs from the OAuth2 providers in three ways the rest of
 * the code has to accommodate:
 *
 *   1. The client secret is a short-lived ES256 JWT signed from the
 *      downloaded .p8 key — `passport-apple` mints it from
 *      teamID + keyID + privateKeyString, so we never store a static secret.
 *   2. Apple returns the result via `response_mode=form_post` — it POSTs to
 *      the callback, so the controller's callback route is a @Post (not @Get).
 *   3. The user's name is supplied ONLY on the very first authorization, as a
 *      JSON string in the POST body (`req.body.user`). Every later sign-in
 *      omits it, so we fall back to the email local-part. The email itself
 *      always rides in the verified id_token.
 *
 * Registers conditionally — `isAppleStrategyEnabled()` is false unless all of
 * APPLE_CLIENT_ID + APPLE_TEAM_ID + APPLE_KEY_ID + APPLE_PRIVATE_KEY are set,
 * so a deployment without Apple wired up carries no dead `/auth/apple` route.
 */
export function isAppleStrategyEnabled(
  config: ConfigService<EnvConfig, true>,
): boolean {
  return Boolean(
    config.get('APPLE_CLIENT_ID', { infer: true }) &&
      config.get('APPLE_TEAM_ID', { infer: true }) &&
      config.get('APPLE_KEY_ID', { infer: true }) &&
      config.get('APPLE_PRIVATE_KEY', { infer: true }),
  );
}

interface AppleIdTokenClaims {
  sub?: string;
  email?: string;
  email_verified?: string | boolean;
}

interface AppleNamePayload {
  name?: { firstName?: string; lastName?: string };
}

@Injectable()
export class AppleStrategy extends PassportStrategy(AppleStrategyBase, 'apple') {
  private readonly logger = new Logger(AppleStrategy.name);

  constructor(
    config: ConfigService<EnvConfig, true>,
    private readonly auth: AuthService,
  ) {
    const apiUrl = config.get('API_URL', { infer: true }).replace(/\/$/, '');
    // .p8 contents — `.env` cannot hold literal newlines, so we accept the
    // common "\n"-escaped form and restore the real line breaks here.
    const privateKeyString = (
      config.get('APPLE_PRIVATE_KEY', { infer: true }) ?? ''
    ).replace(/\\n/g, '\n');

    super({
      clientID: config.get('APPLE_CLIENT_ID', { infer: true }) ?? '',
      teamID: config.get('APPLE_TEAM_ID', { infer: true }) ?? '',
      keyID: config.get('APPLE_KEY_ID', { infer: true }) ?? '',
      privateKeyString,
      callbackURL: resolveCallbackUrl(
        config.get('APPLE_CALLBACK_URL', { infer: true }),
        apiUrl,
        '/v1/auth/apple/callback',
      ),
      scope: 'name email',
      passReqToCallback: true,
    });
  }

  async validate(
    req: Request,
    _accessToken: string,
    _refreshToken: string,
    idToken: string,
    _profile: unknown,
    done: (err: Error | null, user?: AuthenticatedUser) => void,
  ): Promise<void> {
    try {
      const claims = (jwt.decode(idToken) ?? {}) as AppleIdTokenClaims;
      const email = claims.email?.toLowerCase().trim();
      if (!email) {
        throw new Error('Apple id_token missing email claim');
      }

      // Name arrives only on first auth, as a JSON string in the form_post body.
      let firstName = email.split('@')[0] || 'Apple';
      let lastName = 'User';
      const rawUser = (req.body as { user?: string } | undefined)?.user;
      if (rawUser) {
        try {
          const parsed = JSON.parse(rawUser) as AppleNamePayload;
          firstName = parsed.name?.firstName?.trim() || firstName;
          lastName = parsed.name?.lastName?.trim() || lastName;
        } catch {
          // Malformed name payload — keep the email-derived fallbacks.
        }
      }

      const user = await this.auth.findOrCreateOAuthUser({
        email,
        firstName,
        lastName,
        provider: 'apple',
        subjectId: claims.sub,
        // Apple only ever returns a verified email (real or private-relay).
        emailVerified:
          claims.email_verified === undefined
            ? true
            : claims.email_verified === true || claims.email_verified === 'true',
      });

      done(null, user);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('Apple OAuth validation failed: ' + err.message, err.stack);
      done(err, undefined);
    }
  }
}
