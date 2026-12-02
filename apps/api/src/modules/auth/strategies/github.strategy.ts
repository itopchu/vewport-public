import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import {
  Strategy,
  type Profile,
  type StrategyOptions,
} from 'passport-github2';
import type { EnvConfig } from '../../../config/app.config';
import { AuthService } from '../auth.service';
import { resolveCallbackUrl } from './callback-url.util';
import type { AuthenticatedUser } from '../types/authenticated-user';

/**
 * GitHub OAuth2 strategy (Phase 11.1 — federated SSO).
 *
 * Standard GitHub OAuth flow:
 *
 *   GET  https://github.com/login/oauth/authorize         — authorization
 *   POST https://github.com/login/oauth/access_token      — token exchange
 *   GET  https://api.github.com/user                      — userinfo (in passport-github2)
 *   GET  https://api.github.com/user/emails               — email fallback
 *
 * `passport-github2` handles the first three legs and surfaces a
 * normalized `Profile` to `validate()`. The wrinkle: many GitHub users
 * keep their primary email private, so `profile.emails` is often empty
 * even with `scope: ['user:email']`. When that happens we explicitly
 * fetch `/user/emails` with the access token and pick the primary
 * verified address. If even that comes back empty (account has no
 * verified primary email) we throw — there's no usable join key.
 *
 * Email-verification trust: GitHub only marks an address as `verified`
 * inside the `/user/emails` payload — the public-profile email may be
 * unverified. So we pass `emailVerified: true` ONLY when the chosen
 * address came from `/user/emails` AND its `verified` flag is true.
 * Otherwise we pass `false` and `findOrCreateOAuthUser` will create
 * the local user with `emailVerified: false`.
 *
 * Strategy registers conditionally — `isGitHubStrategyEnabled()`
 * returns `false` unless GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET
 * are both set, which keeps deployments without GitHub OAuth wired up
 * free of a non-functional `/auth/github` route.
 */

interface GitHubEmail {
  email: string;
  primary: boolean;
  verified: boolean;
  visibility: string | null;
}

type DoneCallback = (error: Error | null, user?: AuthenticatedUser | false) => void;

export function isGitHubStrategyEnabled(config: ConfigService<EnvConfig, true>): boolean {
  const clientId = config.get('GITHUB_CLIENT_ID', { infer: true });
  const clientSecret = config.get('GITHUB_CLIENT_SECRET', { infer: true });
  return Boolean(clientId && clientSecret);
}

@Injectable()
export class GitHubStrategy extends PassportStrategy(Strategy, 'github') {
  private readonly logger = new Logger(GitHubStrategy.name);

  constructor(
    config: ConfigService<EnvConfig, true>,
    private readonly auth: AuthService,
  ) {
    const clientId = config.get('GITHUB_CLIENT_ID', { infer: true }) ?? '';
    const clientSecret = config.get('GITHUB_CLIENT_SECRET', { infer: true }) ?? '';
    const callbackURL = resolveCallbackUrl(
      config.get('GITHUB_CALLBACK_URL', { infer: true }),
      config.get('API_URL', { infer: true }),
      '/v1/auth/github/callback',
    );

    const opts: StrategyOptions = {
      clientID: clientId,
      clientSecret,
      callbackURL,
      // user:email is required to read the user's verified email
      // addresses. Without it /user/emails returns 404 even for the
      // currently-authenticated user.
      scope: ['user:email'],
    };

    super(opts);
  }

  async validate(
    accessToken: string,
    _refreshToken: string,
    profile: Profile,
    done: DoneCallback,
  ): Promise<void> {
    try {
      let email = profile.emails?.[0]?.value?.trim();
      // GitHub emails surfaced through the public profile are NOT
      // guaranteed to be verified, so default to false. We only flip
      // this to true when /user/emails confirms verified=true.
      let emailVerified = false;

      if (!email) {
        const fetched = await this.fetchPrimaryVerifiedEmail(accessToken);
        if (!fetched) {
          throw new UnauthorizedException(
            'GitHub account has no verified primary email. Add and verify a primary email under github.com/settings/emails, then retry.',
          );
        }
        email = fetched.email;
        emailVerified = fetched.verified;
      } else {
        // We have an email from the profile but don't know if it's
        // verified. Check /user/emails — if the same address is
        // listed there as verified, trust it; otherwise leave false.
        const fetched = await this.fetchPrimaryVerifiedEmail(accessToken);
        if (fetched && fetched.email.toLowerCase() === email.toLowerCase()) {
          emailVerified = fetched.verified;
        }
      }

      const displayName = profile.displayName?.trim() ?? '';
      let firstName: string;
      let lastName: string;
      const spaceIdx = displayName.indexOf(' ');
      if (spaceIdx === -1) {
        // Single-token displayName (or empty) — put it all in firstName.
        firstName = displayName || profile.username?.trim() || email.split('@')[0] || 'GitHub';
        lastName = '';
      } else {
        firstName = displayName.slice(0, spaceIdx);
        lastName = displayName.slice(spaceIdx + 1).trim();
      }

      const user = await this.auth.findOrCreateOAuthUser({
        email,
        firstName,
        lastName,
        provider: 'github',
        emailVerified,
        subjectId: profile.id,
      });

      done(null, user);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('GitHub OAuth validation failed: ' + err.message, err.stack);
      done(err);
    }
  }

  /**
   * Pulls /user/emails with the supplied access token and returns the
   * primary verified address (with its verified flag). Returns null
   * when the account has no primary verified address — caller decides
   * whether that's a hard failure.
   */
  private async fetchPrimaryVerifiedEmail(
    accessToken: string,
  ): Promise<{ email: string; verified: boolean } | null> {
    const response = await fetch('https://api.github.com/user/emails', {
      headers: {
        Authorization: 'token ' + accessToken,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Vewport-OAuth',
      },
    });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(
        'GitHub /user/emails request failed (' + response.status + '): ' + body.slice(0, 200),
      );
    }
    const emails = (await response.json()) as GitHubEmail[];
    const primary = emails.find((e) => e.primary && e.verified);
    if (primary) {
      return { email: primary.email, verified: true };
    }
    // Fall back to any verified email if no primary is verified.
    const anyVerified = emails.find((e) => e.verified);
    if (anyVerified) {
      return { email: anyVerified.email, verified: true };
    }
    // Last resort — primary unverified address. Caller decides.
    const fallbackPrimary = emails.find((e) => e.primary);
    if (fallbackPrimary) {
      return { email: fallbackPrimary.email, verified: false };
    }
    return null;
  }
}
