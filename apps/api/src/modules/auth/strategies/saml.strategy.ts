import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import {
  MultiSamlStrategy,
  type Profile,
  type SamlConfig,
  type VerifiedCallback,
} from '@node-saml/passport-saml';
import type { Request } from 'express';
import type { EnvConfig } from '../../../config/app.config';
import { SamlService } from '../saml.service';
import type { AuthenticatedUser } from '../types/authenticated-user';

/**
 * Per-organization SAML 2.0 strategy (Phase 11.2 — enterprise SSO).
 *
 * Uses `@node-saml/passport-saml`'s {@link MultiSamlStrategy}, which
 * defers configuration to a per-request callback — exactly the shape we
 * need, because every organization connects its own identity provider
 * and the connection lives in the DB, not in env vars. `getSamlOptions`
 * reads the org slug from the route (`/auth/saml/:orgSlug/...`), loads
 * that org's enabled connection, and hands passport the IdP coordinates.
 *
 * Unlike the OAuth strategies, this one registers UNCONDITIONALLY — its
 * configuration is data, not deployment env, so there is no env-gated
 * factory. An org without a connection simply yields a 401 from
 * `getSamlOptions` rather than a missing route.
 *
 * SAML library option names (`@node-saml/passport-saml` v5 `SamlConfig`):
 *  - `callbackUrl`          — the ACS URL the IdP POSTs the assertion to.
 *  - `entryPoint`           — the IdP SSO login URL.
 *  - `issuer`               — the SP entity ID.
 *  - `idpCert`              — the IdP's public x509 signing cert
 *                             (`string | string[]`). v5 renamed the v4
 *                             `cert` option to `idpCert`.
 *  - `wantAssertionsSigned` — require the assertion to be signed.
 *  - `acceptedClockSkewMs`  — tolerance for IdP/SP clock drift.
 *  - `audience: false`      — v5 validates the assertion `Audience`
 *                             against `issuer` by default; we disable
 *                             that extra check (the signature + the
 *                             `idpCert` + the issuer-of-response checks
 *                             already authenticate the assertion).
 *  - `passReqToCallback: true` — makes the verify callback `(req,
 *                             profile, done)` so it can read
 *                             `req.params.orgSlug` and JIT-provision
 *                             the user into that exact org.
 *
 * Constructor note: TypeScript forbids any reference to `this` inside
 * the arguments of a `super()` call — even inside a nested function —
 * so the arrow functions handed to `super()` cannot call instance
 * methods directly. They instead close over a mutable `holder` that is
 * populated with the live `SamlStrategy` instance immediately after
 * `super()` returns. Passport only invokes those callbacks at request
 * time, long after the holder has been filled, so the deref is always
 * safe. This is the standard NestJS `MultiSamlStrategy` wiring pattern.
 */

/** Mutable box used to hand the constructed strategy to its own callbacks. */
interface StrategyHolder {
  instance: SamlStrategy | null;
}

/** Common SAML attribute-claim URIs for the email address. */
const EMAIL_CLAIM_URIS = [
  'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
  'http://schemas.xmlsoap.org/claims/EmailAddress',
  'urn:oid:0.9.2342.19200300.100.1.3',
] as const;

/** Common SAML attribute-claim URIs for the given (first) name. */
const FIRST_NAME_CLAIM_URIS = [
  'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname',
  'urn:oid:2.5.4.42',
] as const;

/** Common SAML attribute-claim URIs for the surname (last name). */
const LAST_NAME_CLAIM_URIS = [
  'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname',
  'urn:oid:2.5.4.4',
] as const;

/**
 * Reads the first defined string value for any of `keys` from a SAML
 * `Profile`. A `Profile` is an index-signature record of claim →
 * value; values can be strings or string arrays, so we normalize.
 */
function readClaim(profile: Profile, keys: readonly string[]): string {
  for (const key of keys) {
    const raw = (profile as Record<string, unknown>)[key];
    if (typeof raw === 'string' && raw.trim()) {
      return raw.trim();
    }
    if (Array.isArray(raw)) {
      const first = raw.find(
        (v): v is string => typeof v === 'string' && v.trim().length > 0,
      );
      if (first) {
        return first.trim();
      }
    }
  }
  return '';
}

/** Reads the `orgSlug` route param off a request, or `''` when absent. */
function orgSlugFromRequest(req: Request): string {
  const slug = req.params?.orgSlug;
  return typeof slug === 'string' ? slug.trim() : '';
}

@Injectable()
export class SamlStrategy extends PassportStrategy(MultiSamlStrategy, 'saml') {
  private readonly logger = new Logger(SamlStrategy.name);
  private readonly apiUrl: string;
  private readonly saml: SamlService;

  constructor(config: ConfigService<EnvConfig, true>, samlService: SamlService) {
    // The holder is captured by the callbacks below and filled with the
    // live instance right after `super()` — see the class JSDoc.
    const holder: StrategyHolder = { instance: null };

    super(
      {
        // `passReqToCallback` belongs on the strategy options (the
        // library reads it ONCE at construction), not on the per-request
        // SamlConfig. It makes the verify callback `(req, profile, done)`
        // so it can read `req.params.orgSlug` and JIT-provision into the
        // right org.
        passReqToCallback: true,
        // Per-request SAML config resolver — see `getSamlOptions`.
        getSamlOptions: (
          req: Request,
          done: (err: Error | null, samlConfig?: SamlConfig) => void,
        ): void => {
          holder.instance?.getSamlOptions(req, done);
        },
      },
      // Sign-on verify callback — (req, profile, done). `passReqToCallback`
      // is set inside each resolved SamlConfig.
      (req: Request, profile: Profile | null, done: VerifiedCallback): void => {
        holder.instance?.handleVerify(req, profile, done);
      },
      // Logout verify callback — SAML single-logout is not used; accept
      // and forward whatever profile the library passes.
      (
        _req: Request,
        profile: Profile | null,
        done: VerifiedCallback,
      ): void => {
        done(null, profile ?? undefined);
      },
    );

    this.saml = samlService;
    this.apiUrl = config.get('API_URL', { infer: true }).replace(/\/$/, '');
    holder.instance = this;
  }

  /**
   * Per-request SAML config resolver. Loads the org's enabled SAML
   * connection by the route slug and produces the `SamlConfig` passport
   * needs; a missing / disabled connection ends the request with a 401.
   */
  private getSamlOptions(
    req: Request,
    done: (err: Error | null, samlConfig?: SamlConfig) => void,
  ): void {
    void this.buildSamlConfig(req)
      .then((samlConfig) => done(null, samlConfig))
      .catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        if (!(err instanceof UnauthorizedException)) {
          this.logger.error(
            'Failed to resolve SAML options: ' + err.message,
            err.stack,
          );
        }
        done(err);
      });
  }

  /**
   * Verify callback. Resolves the verified `Profile` into an
   * `AuthenticatedUser` via JIT provisioning, or hands passport an
   * error that surfaces as a 401.
   */
  private handleVerify(
    req: Request,
    profile: Profile | null,
    done: VerifiedCallback,
  ): void {
    void this.verifyProfile(req, profile)
      // `VerifiedCallback` types the user as `Record<string, unknown>`;
      // passport just stows it on `req.user`, which the controller reads
      // back as `AuthenticatedUser`.
      .then((user) => done(null, user as unknown as Record<string, unknown>))
      .catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        if (!(err instanceof UnauthorizedException)) {
          this.logger.error('SAML verify failed: ' + err.message, err.stack);
        }
        done(err);
      });
  }

  /**
   * Builds the `SamlConfig` for the org named in the request route.
   * Throws `UnauthorizedException` when the org has no enabled SAML
   * connection — passport surfaces that as a 401.
   */
  private async buildSamlConfig(req: Request): Promise<SamlConfig> {
    const slug = orgSlugFromRequest(req);
    if (!slug) {
      throw new UnauthorizedException(
        'SAML login requires an organization slug in the URL',
      );
    }

    const resolved = await this.saml.getConnectionByOrgSlug(slug);
    if (!resolved) {
      throw new UnauthorizedException(
        'Single sign-on is not configured for this organization',
      );
    }

    return {
      callbackUrl: this.acsUrlForSlug(slug),
      entryPoint: resolved.connection.idpSsoUrl,
      // SP entity ID — a stable, per-org URL (the metadata endpoint) so
      // each org registers a distinct relying party with its IdP.
      issuer: this.metadataUrlForSlug(slug),
      idpCert: resolved.connection.idpCertificate,
      wantAssertionsSigned: true,
      acceptedClockSkewMs: 5000,
      // See class JSDoc — `issuer` is the SP entity id, not an
      // assertion-audience constraint, so disable the audience check.
      audience: false,
    };
  }

  /**
   * Verify-callback body. Extracts the email + name claims from the
   * verified assertion, resolves the org from the same route slug the
   * config resolver validated, and JIT-provisions (or matches) the user.
   */
  private async verifyProfile(
    req: Request,
    profile: Profile | null,
  ): Promise<AuthenticatedUser> {
    if (!profile) {
      throw new UnauthorizedException('SAML response carried no assertion');
    }

    const slug = orgSlugFromRequest(req);
    const resolved = slug
      ? await this.saml.getConnectionByOrgSlug(slug)
      : null;
    if (!resolved) {
      throw new UnauthorizedException(
        'Single sign-on is not configured for this organization',
      );
    }

    const email =
      readClaim(profile, EMAIL_CLAIM_URIS) ||
      (typeof profile.email === 'string' ? profile.email.trim() : '') ||
      (typeof profile.nameID === 'string' ? profile.nameID.trim() : '');
    if (!email || !email.includes('@')) {
      throw new UnauthorizedException(
        'SAML assertion did not carry a usable email address',
      );
    }

    const firstName =
      readClaim(profile, FIRST_NAME_CLAIM_URIS) ||
      (typeof profile.firstName === 'string' ? profile.firstName.trim() : '') ||
      email.split('@')[0] ||
      'SSO';
    const lastName =
      readClaim(profile, LAST_NAME_CLAIM_URIS) ||
      (typeof profile.lastName === 'string' ? profile.lastName.trim() : '') ||
      'User';

    return this.saml.findOrCreateSamlUser({
      email,
      firstName,
      lastName,
      organizationId: resolved.organization.id,
      defaultRole: resolved.connection.defaultRole,
    });
  }

  /** Builds the ACS (Assertion Consumer Service) URL for an org slug. */
  private acsUrlForSlug(slug: string): string {
    return this.apiUrl + '/v1/auth/saml/' + encodeURIComponent(slug) + '/acs';
  }

  /** Builds the SP metadata URL (also used as the SP entity ID) for a slug. */
  private metadataUrlForSlug(slug: string): string {
    return (
      this.apiUrl + '/v1/auth/saml/' + encodeURIComponent(slug) + '/metadata'
    );
  }
}
