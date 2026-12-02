import {
  BadRequestException,
  ConflictException,
  forwardRef,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  IsNull,
  LessThan,
  MoreThan,
  QueryFailedError,
  Repository,
} from 'typeorm';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import * as jwt from 'jsonwebtoken';
import ms from 'ms';
import { Redis } from 'ioredis';
import {
  REDIS_CLIENT,
  SESSION_REVOCATION_CHANNEL,
  type SessionRevocationMessage,
} from '../../redis/redis.constants';
import type {
  AuthOrganization,
  AuthSession,
  AuthUser,
  JWTPayload,
  LoginResult,
  OrganizationAttribution,
  RevokeOtherSessionsResult,
  TotpChallenge,
  TotpEnrollment,
  UserSession,
  UserSessionList,
} from '@vewport/shared-types';
import { OrgPlan, OrgRole, SystemRole } from '@vewport/shared-types';
import {
  buildOtpauthUri,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
} from './totp';
import { sealTotpSecret, verifyStoredTotp } from './totp-secret-storage';
import { SecretCipher } from '../../common/crypto/secret-cipher.service';
import type { EnvConfig } from '../../config/app.config';
import { MailService } from '../../mail/mail.service';
import { Organization } from '../organizations/entities/organization.entity';
import { Membership } from '../organizations/entities/membership.entity';
import {
  OrganizationsService,
  addMonths,
  defaultLimitsFor,
  FREE_PERIOD_MONTHS,
} from '../organizations/organizations.service';
import { MembersService } from '../organizations/members.service';
import { ReferralsService } from '../referrals/referrals.service';
import { SitesService } from '../sites/sites.service';
import { User } from '../users/entities/user.entity';
import { PasswordHistoryService } from '../users/password-history.service';
import { UsersService } from '../users/users.service';
import {
  RefreshToken,
  RefreshTokenRevocationReason,
} from './entities/refresh-token.entity';
import { OAuthIdentity } from './entities/oauth-identity.entity';
import { LoginAlertService } from './login-alert.service';
import type { RegisterDto, AttributionDto } from './dto/register.dto';
import type { LoginDto } from './dto/login.dto';
import type { ForgotPasswordDto } from './dto/forgot-password.dto';
import type { ResetPasswordDto } from './dto/reset-password.dto';
import type { AcceptInviteDto } from './dto/accept-invite.dto';
import type { AuthenticatedUser } from './types/authenticated-user';

/**
 * Inputs accepted by the federated-SSO `findOrCreateOAuthUser` flow.
 * Shared across every OAuth strategy (Odoo, Google, GitHub, Microsoft).
 *
 * `emailVerified` is optional and defaults to `true` — every existing
 * caller (Odoo, Google) gets a verified email straight from the IdP,
 * so the trust assumption is correct for them. GitHub and Microsoft
 * personal MSA accounts can return an unverified email through the
 * public profile, so those strategies pass `emailVerified: false`
 * explicitly to keep the local user's `emailVerified` flag honest.
 */
export interface OAuthUserInput {
  email: string;
  firstName: string;
  lastName: string;
  provider: 'google' | 'apple' | 'github' | 'microsoft' | 'odoo';
  emailVerified?: boolean;
  /**
   * The provider's stable, opaque subject id (OIDC `sub` / passport profile
   * id). When present it is the PRIMARY join key (bound in `oauth_identities`)
   * — email is only a secondary, verified-only link. Optional so a provider
   * that cannot surface a subject degrades to the email path + verified gate.
   */
  subjectId?: string;
}

const BCRYPT_ROUNDS = 12;
const REFRESH_TOKEN_BYTES = 48;

/**
 * Hard cap on rows returned by `GET /auth/sessions`.
 *
 * A human cannot have 100 devices signed in at once; anything approaching this
 * is a misbehaving client looping sign-ins, and the cap keeps that from turning
 * an authenticated endpoint into an unbounded read. It is a safety ceiling, not
 * pagination — the UI is a short device list, and a truncated list still shows
 * the most recently used sessions first, which are the ones a user acts on.
 */
const MAX_LISTED_SESSIONS = 100;
const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;

/**
 * Domain-separation label for the pre-2FA challenge signing key, derived from
 * `JWT_SECRET`. Never reuse this string for another derived key — reuse would
 * make two different token types interchangeable, which is the very bug this
 * derivation exists to fix. See `AuthService.totpChallengeSecret`.
 */
const TOTP_CHALLENGE_KEY_DOMAIN = 'vewport/totp-challenge/v1';

export interface RequestContext {
  ipAddress?: string;
  userAgent?: string;
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/**
 * Is presenting this already-revoked row evidence of a STOLEN token?
 *
 * True only when the row was consumed by a rotation. That is the case where
 * the legitimate holder was handed a replacement and therefore has no reason
 * to ever send this token again — so a second presentation means a second
 * party holds it, and the account-wide revocation is warranted.
 *
 * False for every deliberate revocation (sign-out, per-session revoke,
 * revoke-others, account-wide sweeps). Those holders were never given a
 * successor, so replaying the token they still have is the ordinary,
 * predicted behaviour of a client that has not yet noticed it was ejected. It
 * is not a second copy of anything.
 *
 * A revoked row with NO reason can only come from an API instance that
 * predates the column (a rolling deploy — the migration backfilled everything
 * that existed before it). It resolves to TRUE so the ambiguous case keeps the
 * stronger control armed rather than silently disarming reuse detection.
 *
 * Do not "simplify" this to `record.revokedAt !== null`. That was the bug.
 */
function isReplayOfConsumedToken(record: RefreshToken): boolean {
  return (
    record.revokedReason === null ||
    record.revokedReason === RefreshTokenRevocationReason.ROTATED
  );
}

function parseExpiry(spec: string): number {
  const value = ms(spec as ms.StringValue);
  if (typeof value !== 'number' || Number.isNaN(value) || value <= 0) {
    throw new Error(`Invalid expiry spec: ${spec}`);
  }
  return value;
}

/**
 * Normalise a signup attribution DTO into the stored blob, dropping empty
 * fields and stamping the capture instant. Returns null when there is nothing
 * to record (a direct signup), so `organizations.attribution` stays NULL.
 */
function buildAttribution(
  input?: AttributionDto,
): OrganizationAttribution | null {
  if (!input) return null;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'string' && value.trim() !== '') out[key] = value;
  }
  if (Object.keys(out).length === 0) return null;
  return { ...out, capturedAt: new Date().toISOString() } as OrganizationAttribution;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly accessTokenSecret: string;
  /**
   * SECURITY (P0, 2026-07-19): the pre-2FA challenge token MUST NOT be signable
   * or verifiable with the access-token key. It previously was — it was signed
   * with `JWT_SECRET` and carried no `aud`, while `JwtStrategy.validate` never
   * inspected `purpose` and coerced its absent `tokenVersion` claim to 0 (which
   * matches every user who has never reset a password). The token proving only
   * "password known, second factor NOT yet proven" therefore satisfied
   * `JwtAuthGuard` on every authenticated route — including `DELETE /auth/2fa`,
   * which turns the second factor off. That is a complete 2FA bypass.
   *
   * The key is DERIVED from `JWT_SECRET` rather than read from a new env var on
   * purpose: a new variable would need a default, and a committed default for a
   * security-critical key is the exact failure mode already catalogued for
   * `UNSUBSCRIBE_SECRET` (see docs/security/README.md). Derivation keeps the
   * key material single-sourced, rotates with `JWT_SECRET`, and needs no deploy
   * change. The domain-separation string must never be reused elsewhere.
   *
   * Do not "simplify" this back to `accessTokenSecret`.
   */
  private readonly totpChallengeSecret: string;
  private readonly accessTokenExpiresIn: string;
  private readonly refreshTokenTtlMs: number;
  private readonly appUrl: string;

  constructor(
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly dataSource: DataSource,
    private readonly users: UsersService,
    @Inject(forwardRef(() => OrganizationsService))
    private readonly orgs: OrganizationsService,
    private readonly mail: MailService,
    @InjectRepository(RefreshToken)
    private readonly refreshRepo: Repository<RefreshToken>,
    @Inject(forwardRef(() => MembersService))
    private readonly members: MembersService,
    @Inject(forwardRef(() => ReferralsService))
    private readonly referrals: ReferralsService,
    @InjectRepository(OAuthIdentity)
    private readonly oauthIdentities: Repository<OAuthIdentity>,
    // Multi-site: every new org gets a default "Main site" seeded in the same
    // creation transaction (register + OAuth provision). forwardRef mirrors the
    // SitesModule import in AuthModule (Sites → Organizations → Auth cycle).
    @Inject(forwardRef(() => SitesService))
    private readonly sites: SitesService,
    private readonly loginAlerts: LoginAlertService,
    // Password-reuse enforcement. Lives in UsersModule (which AuthModule
    // already forwardRef-imports) so all four password-set paths — the two
    // here and the two on UsersController — share one implementation.
    private readonly passwordHistory: PasswordHistoryService,
    // Second-factor attempt budget + challenge single-use marker. RedisModule is
    // @Global, so this needs no AuthModule import. Redis is already a hard
    // dependency of every request path (RedisThrottlerStorage lets its errors
    // surface), which is what makes the fail-CLOSED handling below affordable.
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    // At-rest sealing for TOTP seeds (CryptoModule, imported by AuthModule).
    // Same STREAM_SECRET_ENC_KEY-derived AES-256-GCM cipher the data-sources
    // module uses; the seal/read policy lives in totp-secret-storage.ts.
    private readonly secretCipher: SecretCipher,
  ) {
    this.accessTokenSecret = config.get('JWT_SECRET', { infer: true });
    // Domain-separated derivation — see the field docblock above.
    this.totpChallengeSecret = crypto
      .createHmac('sha256', this.accessTokenSecret)
      .update(TOTP_CHALLENGE_KEY_DOMAIN)
      .digest('hex');
    this.accessTokenExpiresIn = config.get('JWT_EXPIRES_IN', { infer: true });
    this.refreshTokenTtlMs = parseExpiry(
      config.get('JWT_REFRESH_EXPIRES_IN', { infer: true }),
    );
    this.appUrl = config.get('APP_URL', { infer: true });
  }

  async register(dto: RegisterDto, ctx: RequestContext = {}): Promise<AuthSession> {
    const email = dto.email.toLowerCase();
    const existing = await this.users.findByEmail(email);
    if (existing) {
      throw new ConflictException('A user with this email already exists');
    }

    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);

    const firstName = (dto.firstName?.trim() || this.deriveFirstNameFromEmail(email)).slice(0, 100);
    const lastName = (dto.lastName?.trim() ?? '').slice(0, 100);
    const orgName = (dto.orgName?.trim() || `${firstName}'s Workspace`).slice(0, 255);
    const slug = await this.orgs.allocateSlug(orgName);

    // First-touch attribution + marketing-email opt-in captured at signup.
    // Attribution rides onto the org (the billable/CAC unit); consent is the
    // user's (the GDPR data subject's). Both default to "none" for a plain
    // direct signup, so existing behaviour is unchanged.
    const attribution = buildAttribution(dto.attribution);
    const marketingConsentAt = dto.marketingConsent === true ? new Date() : null;

    const { user, organization, membership } = await this.dataSource.transaction(async (tx) => {
      const userRepo = tx.getRepository(User);
      const orgRepo = tx.getRepository(Organization);
      const membershipRepo = tx.getRepository(Membership);

      const createdUser = await userRepo.save(
        userRepo.create({
          email,
          passwordHash,
          firstName,
          lastName,
          systemRole: SystemRole.USER,
          emailVerified: false,
          // The registrant picked this password, so the row is credentialed
          // from birth — it can never be silently adopted by a later OAuth
          // sign-in on the strength of a matching email alone.
          passwordSetAt: new Date(),
          marketingConsentAt,
          marketingConsentSource: marketingConsentAt ? 'signup' : null,
        }),
      );

      const createdOrg = await orgRepo.save(
        orgRepo.create({
          name: orgName,
          slug,
          plan: OrgPlan.FREE,
          settings: {},
          limits: defaultLimitsFor(OrgPlan.FREE),
          branding: null,
          attribution,
          // Stamp the complimentary-period end explicitly at INSERT so
          // lifecycle countdown queries (`freeExpiresAt: Not(IsNull())`)
          // can target self-signup orgs. Enforcement-neutral: the lazy
          // resolver (resolveFreeExpiresAt) derives the same instant from
          // createdAt + FREE_PERIOD_MONTHS; app-vs-DB clock skew is
          // immaterial at month scale.
          freeExpiresAt: addMonths(new Date(), FREE_PERIOD_MONTHS),
        }),
      );

      const createdMembership = await membershipRepo.save(
        membershipRepo.create({
          userId: createdUser.id,
          organizationId: createdOrg.id,
          role: OrgRole.OWNER,
          isActive: true,
        }),
      );

      // Multi-site: seed the org's default "Main site" in the SAME transaction
      // so a brand-new org always has exactly one site that screens bind to.
      await this.sites.ensureDefaultSite(createdOrg.id, tx);

      // Immutable per-signup attribution log — the join target for channel
      // analytics (admin Growth tab) and, later, referral attribution. Only
      // written when there is something to record (utm/click-id or a referral
      // code); pure direct signups are represented by the null org attribution.
      if (attribution || dto.referralCode) {
        const a = dto.attribution;
        await tx.query(
          `INSERT INTO "signup_attributions" ` +
            `("user_id","organization_id","utm_source","utm_medium","utm_campaign",` +
            `"utm_term","utm_content","referrer","landing_path","gclid","fbclid","referral_code") ` +
            `VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [
            createdUser.id,
            createdOrg.id,
            a?.utmSource ?? null,
            a?.utmMedium ?? null,
            a?.utmCampaign ?? null,
            a?.utmTerm ?? null,
            a?.utmContent ?? null,
            a?.referrer ?? null,
            a?.landingPath ?? null,
            a?.gclid ?? null,
            a?.fbclid ?? null,
            dto.referralCode ?? null,
          ],
        );
      }

      // Give-get referral edge: when a referral code rode in on the signup,
      // record a `pending` referral row + stamp the new org's referrer inside
      // this same transaction. The call is best-effort by contract (unknown
      // code / self-referral / already-referred org are skipped, not thrown),
      // so a referral edge-case can never abort a legitimate registration.
      if (dto.referralCode) {
        await this.referrals.recordReferralAtSignup(
          tx,
          dto.referralCode,
          createdOrg.id,
          createdUser.id,
        );
      }

      return {
        user: createdUser,
        organization: createdOrg,
        membership: createdMembership,
      };
    });

    this.logger.log(
      `Registered user ${user.id} and organization ${organization.id} (${organization.slug})`,
    );

    // ADR 182 — send an email-verification link so `emailVerified` becomes real
    // for self-signups (it gates request-to-join). Best-effort: a mail failure
    // must NEVER block registration. `emailVerified` is deliberately NOT set —
    // it only flips when the user consumes the emailed token.
    try {
      const verifyToken = await this.users.issueEmailVerificationToken(user.id);
      const verifyUrl =
        `${this.appUrl.replace(/\/$/, '')}/verify-email?token=${encodeURIComponent(verifyToken)}`;
      await this.mail.sendEmailVerification(user.email, verifyUrl);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        `Best-effort email verification send failed for user ${user.id}: ${err.message}`,
      );
    }

    return this.buildSession(user, [{ organization, role: membership.role }], ctx);
  }

  async login(dto: LoginDto, ctx: RequestContext = {}): Promise<LoginResult> {
    const email = dto.email.toLowerCase();
    const user = await this.users.findByEmail(email);
    // A deleted account has its email rewritten + password scrambled, so this
    // lookup already misses; the explicit `deletedAt` guard is defence in
    // depth in case the address is ever reused before the row is reaped.
    if (!user || user.deletedAt) {
      await bcrypt.compare(dto.password, '$2b$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvali');
      throw new UnauthorizedException('Invalid email or password');
    }

    const ok = await bcrypt.compare(dto.password, user.passwordHash);
    if (!ok) {
      throw new UnauthorizedException('Invalid email or password');
    }

    // Globally-banned account (platform-staff governance): refuse to issue any
    // tokens, BEFORE the session is minted. Sits next to the deletedAt lockout;
    // the message is deliberately generic so a ban is indistinguishable from a
    // bad password to the caller.
    if (user.disabledAt) {
      this.logger.warn('Login refused for disabled (banned) user ' + user.id);
      throw new UnauthorizedException('This account has been disabled');
    }

    // 2FA gate: password is correct but no tokens are issued until the
    // authenticator (or a recovery code) is verified. lastLogin is
    // stamped only on full success, inside completeTotpChallenge.
    if (user.totpEnabled && user.totpSecret) {
      // Alert on a NEW device even though no session was minted: a correct
      // password stopped at the second factor is the earliest signal the
      // password itself is compromised. Fire-and-forget (never blocks the
      // challenge), and the shared (user, fingerprint) rate-limit slot means
      // completing the challenge seconds later cannot double-email.
      this.loginAlerts.scheduleAlert(
        { id: user.id, email: user.email, firstName: user.firstName },
        ctx,
        { reason: 'blocked-by-2fa' },
      );
      return this.issueTotpChallenge(user);
    }

    await this.users.updateLastLogin(user.id);
    const orgs = await this.orgs.listForUser(user.id);
    return this.buildSession(user, orgs, ctx, undefined, true);
  }

  async refresh(refreshToken: string, ctx: RequestContext = {}): Promise<AuthSession> {
    const tokenHash = sha256(refreshToken);
    const record = await this.refreshRepo.findOne({
      where: { tokenHash },
      relations: { user: true },
    });

    if (!record || record.revokedAt !== null || record.expiresAt.getTime() < Date.now()) {
      if (record && record.revokedAt !== null) {
        // A revoked row presented again is EITHER theft or the expected
        // aftermath of a deliberate sign-out, and the two demand opposite
        // responses. `revokedReason` is the only thing that tells them apart —
        // see RefreshTokenRevocationReason for why.
        if (isReplayOfConsumedToken(record)) {
          await this.revokeAllForUser(record.userId, 'reuse-detected');
          this.logger.warn(
            `Refresh token reuse detected for user ${record.userId}: a token already consumed by rotation was replayed. Revoked all active sessions`,
          );
        } else {
          // The holder was ejected on purpose and never got a replacement, so
          // retrying with the token they still have is exactly what we told
          // them to do by revoking it. Cascading here is what used to make
          // "sign out my other device" sign the user out of every device.
          // Refuse this ONE token; leave the sessions the user chose to keep.
          this.logger.log(
            `Refresh refused for user ${record.userId}: session was deliberately revoked (${record.revokedReason}). Not treated as reuse`,
          );
        }
      }
      throw new UnauthorizedException('Refresh token is invalid or expired');
    }

    const user = record.user;
    const now = new Date();

    // ATOMIC CLAIM. Consume the row with a single conditional UPDATE keyed on
    // `revoked_at IS NULL`, and only proceed when it actually flipped the row
    // (`affected === 1`). A read-then-blind-save would be a TOCTOU: two
    // concurrent presentations of the SAME token both pass the liveness read
    // above and both mint live successors — one credential yields two sessions
    // and reuse detection never fires — and a deliberate revoke that commits
    // between the read and the save would be silently overwritten back to
    // ROTATED, handing out a fresh session for a session the user just killed.
    // Whoever flips `revoked_at` from NULL wins; every racing loser gets 0.
    const claim = await this.refreshRepo
      .createQueryBuilder()
      .update()
      .set({ revokedAt: now, revokedReason: RefreshTokenRevocationReason.ROTATED })
      .where('id = :id', { id: record.id })
      .andWhere('revoked_at IS NULL')
      .execute();

    if ((claim.affected ?? 0) !== 1) {
      // Someone else already consumed or revoked this exact row between our read
      // and our claim. Re-resolve its current state and route it through the
      // same reuse-vs-deliberate decision the top of this method makes, so a
      // lost race is judged on the row's REAL post-claim state — not on the
      // stale snapshot we read a moment ago.
      const fresh = await this.refreshRepo.findOne({ where: { id: record.id } });
      if (fresh && isReplayOfConsumedToken(fresh)) {
        await this.revokeAllForUser(fresh.userId, 'reuse-detected');
        this.logger.warn(
          `Refresh token reuse detected for user ${fresh.userId}: concurrent replay of a token consumed by rotation. Revoked all active sessions`,
        );
      } else {
        this.logger.log(
          `Refresh lost the rotation race for user ${user.id} (row already ${fresh?.revokedReason ?? 'gone'}); not treated as reuse`,
        );
      }
      throw new UnauthorizedException('Refresh token is invalid or expired');
    }

    // Keep the in-memory entity consistent with the row we just claimed, so
    // buildSession stamps `replacedById` onto the correct predecessor.
    record.revokedAt = now;
    record.revokedReason = RefreshTokenRevocationReason.ROTATED;

    const orgs = await this.orgs.listForUser(user.id);
    const session = await this.buildSession(user, orgs, ctx, record);
    return session;
  }

  async logout(refreshToken: string): Promise<void> {
    const tokenHash = sha256(refreshToken);
    await this.refreshRepo.update(
      { tokenHash, revokedAt: IsNull() },
      {
        revokedAt: new Date(),
        // Deliberate: this holder is not handed a successor, so a later
        // presentation of this token is expected, not theft.
        revokedReason: RefreshTokenRevocationReason.LOGOUT,
      },
    );
  }

  async forgotPassword(dto: ForgotPasswordDto): Promise<void> {
    const email = dto.email.toLowerCase();
    const user = await this.users.findByEmail(email);
    if (!user) {
      this.logger.log(`Password reset requested for unknown email ${email}`);
      return;
    }

    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256(rawToken);
    const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MS);
    await this.users.setPasswordResetToken(user.id, tokenHash, expiresAt);

    const resetUrl =
      `${this.appUrl.replace(/\/$/, '')}/reset-password?token=${rawToken}` +
      `&email=${encodeURIComponent(user.email)}`;
    await this.mail.sendPasswordReset(user.email, resetUrl, PASSWORD_RESET_TTL_MS / 60000);
    this.logger.log(`Password reset email dispatched for user ${user.id}`);
  }

  async acceptInvite(dto: AcceptInviteDto, ctx: RequestContext = {}): Promise<AuthSession> {
    const tokenHash = sha256(dto.token);
    const invitation = await this.members.findPendingByTokenHash(tokenHash);
    if (!invitation) {
      throw new UnauthorizedException('Invitation token is invalid or already used');
    }
    if (invitation.expiresAt.getTime() < Date.now()) {
      throw new UnauthorizedException('Invitation token has expired');
    }

    const user = invitation.user;

    // ADR 182 (consent-at-accept): an established account (one with a human-set
    // password) NEVER accepts through this token+password path — it would be an
    // account-takeover surface, and re-crediting is exactly what we refuse. They
    // accept from their authenticated invitation inbox (Sub-wave 2) instead. No
    // password is set, NO membership is created, the invitation is left intact.
    if (user.passwordSetAt !== null) {
      this.logger.warn(
        'Invitation ' + invitation.id + ' token-accept refused for user ' + user.id +
          ' who already has a self-set password — must accept from the authenticated inbox',
      );
      throw new ConflictException({
        code: 'ACCOUNT_EXISTS',
        message:
          'You already have a Vewport account — sign in and accept from your invitations.',
      });
    }

    // Domain access policy (ADR 176, SECURITY.md I-34): re-checked at ACCEPT
    // time (the policy may have changed since the invite was issued). ADR 182:
    // a refusal is a pure 403 DOMAIN_POLICY_BLOCKED — there is no invite-time
    // stub seat to deactivate, and no membership is created below.
    await this.members.enforceInviteAcceptPolicy(invitation);

    // Below here the row is an invite stub: its only password is the random
    // throwaway `inviteNewUser` generated, which nobody has ever seen. Setting
    // the first real one — and minting the active membership — is what this
    // endpoint is for (ADR 182: the membership is created HERE, at accept, not
    // at invite time).
    await this.passwordHistory.assertNotReused(
      user.id,
      dto.password,
      user.passwordHash,
    );

    const previousHash = user.passwordHash;
    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);
    await this.dataSource.transaction(async (tx) => {
      await tx.getRepository(User).update(
        { id: user.id },
        {
          passwordHash,
          firstName: dto.firstName,
          lastName: dto.lastName,
          // NOT `emailVerified: true`. This flag means "we have proof this
          // human controls this mailbox", and the only evidence on offer here
          // is possession of the token — which is proof of the mailbox ONLY if
          // the token could not have been obtained any other way. Stamping it
          // here is what let a pre-empted account pass later as mailbox-proven
          // and get silently adopted by `findOrCreateOAuthUser`. Verification
          // stays where it belongs: consuming an emailed verification or
          // password-reset token.
          passwordSetAt: new Date(),
          passwordResetTokenHash: null,
          passwordResetExpiresAt: null,
        },
      );

      // ADR 182 (consent-at-accept): create the ACTIVE membership now — this is
      // the invitee's first act of consent to join the org. Guard the
      // uq_memberships_user_org race: if an inactive row somehow already exists
      // (a prior leave/remove), reactivate it instead of inserting a duplicate.
      const membershipRepo = tx.getRepository(Membership);
      const existingMembership = await membershipRepo.findOne({
        where: { userId: user.id, organizationId: invitation.organizationId },
      });
      if (existingMembership) {
        if (!existingMembership.isActive) {
          existingMembership.isActive = true;
          existingMembership.role = invitation.role;
          await membershipRepo.save(existingMembership);
        }
      } else {
        try {
          await membershipRepo.save(
            membershipRepo.create({
              userId: user.id,
              organizationId: invitation.organizationId,
              role: invitation.role,
              isActive: true,
            }),
          );
        } catch (error: unknown) {
          if (
            error instanceof QueryFailedError &&
            error.message.toLowerCase().includes('uq_memberships_user_org')
          ) {
            const raced = await membershipRepo.findOne({
              where: { userId: user.id, organizationId: invitation.organizationId },
            });
            if (raced && !raced.isActive) {
              raced.isActive = true;
              raced.role = invitation.role;
              await membershipRepo.save(raced);
            }
          } else {
            throw error;
          }
        }
      }

      // Same transaction as the credential write: the retired digest and the
      // password replacing it commit together or not at all.
      await this.passwordHistory.recordPrevious(user.id, previousHash, tx);
    });
    await this.members.markAccepted(invitation.id);

    // A credential was just written — retire every session minted against the
    // old one, exactly as `resetPassword` does. The stub's throwaway password
    // was never usable, but this path also runs after a resend rotates a token,
    // and a credential change must never leave earlier sessions alive.
    await this.users.bumpTokenVersion(user.id);
    await this.revokeAllForUser(user.id, 'invite-accepted');

    const freshUser = await this.users.findById(user.id);
    const orgs = await this.orgs.listForUser(freshUser.id);
    this.logger.log(
      'Invitation ' + invitation.id + ' accepted by user ' + freshUser.id + ' for org ' + invitation.organizationId,
    );
    return this.buildSession(freshUser, orgs, ctx);
  }

  async resetPassword(dto: ResetPasswordDto): Promise<void> {
    const email = dto.email.toLowerCase();
    const user = await this.users.findByEmail(email);
    if (!user || !user.passwordResetTokenHash || !user.passwordResetExpiresAt) {
      throw new BadRequestException('Reset token is invalid or expired');
    }
    if (user.passwordResetExpiresAt.getTime() < Date.now()) {
      throw new BadRequestException('Reset token is invalid or expired');
    }
    if (sha256(dto.token) !== user.passwordResetTokenHash) {
      throw new BadRequestException('Reset token is invalid or expired');
    }

    // A reset is the path a user reaches for after a breach scare, so it is the
    // one that most needs to refuse "the same password again". The reset token
    // has already been validated above, so this cannot be probed anonymously.
    await this.passwordHistory.assertNotReused(
      user.id,
      dto.newPassword,
      user.passwordHash,
    );

    const passwordHash = await bcrypt.hash(dto.newPassword, BCRYPT_ROUNDS);
    const previousHash = user.passwordHash;
    // ONE transaction for the credential write and the retirement of the digest
    // it replaces, matching acceptInvite. Sequenced separately, a crash between
    // them left the account on the new password with the old one absent from
    // history — so the very password the user was resetting away from would
    // pass the reuse check next time.
    await this.dataSource.transaction(async (tx) => {
      await tx.getRepository(User).update(
        { id: user.id },
        {
          passwordHash,
          // Consuming a token that was emailed to this address, and replacing
          // the credential with it, is the strongest mailbox proof the product
          // has: whoever did it reads the mailbox AND now owns the only working
          // password. So a reset is what RESTORES `emailVerified` — and it is
          // the documented recovery for an account someone else credentialed
          // before the owner ever registered. `revokeAllForUser` + the token
          // bump below evict that someone in the same operation.
          emailVerified: true,
          passwordSetAt: new Date(),
          passwordResetTokenHash: null,
          passwordResetExpiresAt: null,
        },
      );
      await this.passwordHistory.recordPrevious(user.id, previousHash, tx);
    });
    this.logger.log(`Password updated for user ${user.id} (reset)`);
    // Revoke BOTH halves of the session: refresh tokens (DB) and access tokens
    // (bump token_version) so a stolen token can't outlive the reset.
    await this.users.bumpTokenVersion(user.id);
    await this.revokeAllForUser(user.id, 'password-reset');
    this.logger.log(`Password reset completed for user ${user.id}`);
  }

  async verifyEmail(token: string): Promise<void> {
    const user = await this.users.consumeEmailVerificationToken(token);
    this.logger.log(`Email verification completed for user ${user.id}`);
  }

  async buildAuthProfile(userId: string): Promise<{
    user: AuthUser;
    organizations: AuthOrganization[];
  }> {
    const user = await this.users.findById(userId);
    const orgs = await this.orgs.listForUser(userId);
    return {
      user: this.toAuthUser(user),
      organizations: orgs.map((m) => this.toAuthOrganization(m.organization, m.role)),
    };
  }

  private async buildSession(
    user: User,
    orgs: Array<{ organization: Organization; role: OrgRole }>,
    ctx: RequestContext,
    rotatedFrom?: RefreshToken,
    /**
     * True only on the paths that represent a genuine interactive SIGN-IN
     * (password, TOTP challenge, TOTP recovery, OAuth callback). Deliberately
     * false for register/acceptInvite (the account is being created — there is
     * no prior device to compare against) and for refresh (a token rotation is
     * not a new sign-in; alerting there would email on every rotation).
     */
    alertOnNewDevice = false,
  ): Promise<AuthSession> {
    // The refresh row is persisted FIRST so its id can be stamped into the
    // access token as the `sid` (session) claim. That claim is what lets
    // `GET /auth/sessions` mark the caller's own row and what lets
    // "sign out other devices" spare it. Order matters: the id does not
    // exist until the row is saved.
    const rawRefresh = crypto.randomBytes(REFRESH_TOKEN_BYTES).toString('base64url');
    const refreshHash = sha256(rawRefresh);
    const refreshExpiresAt = new Date(Date.now() + this.refreshTokenTtlMs);

    const saved = await this.refreshRepo.save(
      this.refreshRepo.create({
        userId: user.id,
        tokenHash: refreshHash,
        expiresAt: refreshExpiresAt,
        // Prefer what this request observed; inherit the predecessor's capture
        // when a rotation arrives without the header, so the session list does
        // not lose the device it has been showing. (The read path used to do
        // this fallback by walking ancestors — doing it at write time keeps
        // the same answer now that the read is a single bounded query.)
        userAgent: ctx.userAgent ?? rotatedFrom?.userAgent ?? null,
        ipAddress: ctx.ipAddress ?? rotatedFrom?.ipAddress ?? null,
        // Carry the session's origin across the rotation. A fresh sign-in has
        // no predecessor and stores NULL, meaning "this row IS the origin";
        // `rotatedFrom.createdAt` is the fallback for a predecessor that
        // itself predates the column. Persisting it here is what makes
        // `listSessions` a single bounded read instead of a backwards walk
        // over every row the user has ever held.
        chainStartedAt: rotatedFrom
          ? (rotatedFrom.chainStartedAt ?? rotatedFrom.createdAt)
          : null,
      }),
    );

    const accessTokenTtl = parseExpiry(this.accessTokenExpiresIn);
    const accessTokenExpiresAt = new Date(Date.now() + accessTokenTtl);
    const payload: Pick<
      JWTPayload,
      'sub' | 'email' | 'systemRole' | 'tokenVersion' | 'sid'
    > = {
      sub: user.id,
      email: user.email,
      systemRole: user.systemRole,
      // Session generation — the JWT strategy rejects the token once this is
      // bumped (password reset / 2FA disable), revoking access tokens too.
      tokenVersion: user.tokenVersion ?? 0,
      // Session identity — the refresh row id, NOT the token or its hash.
      // Rotation mints a new row and a new access token together, so a
      // client's live access token always names its current session.
      sid: saved.id,
    };
    const accessToken = jwt.sign(payload, this.accessTokenSecret, {
      algorithm: 'HS256',
      expiresIn: this.accessTokenExpiresIn as jwt.SignOptions['expiresIn'],
    });

    if (rotatedFrom) {
      rotatedFrom.replacedById = saved.id;
      await this.refreshRepo.save(rotatedFrom);
    }

    if (alertOnNewDevice) {
      // Fire-and-forget: NOT awaited, so neither the novelty lookup nor the
      // SMTP round-trip is on the login critical path, and a mail outage can
      // never fail a sign-in. `saved.id` is excluded from the "known devices"
      // lookup — that row is this very sign-in.
      this.loginAlerts.scheduleAlert(
        { id: user.id, email: user.email, firstName: user.firstName },
        ctx,
        { excludeRefreshTokenId: saved.id },
      );
    }

    return {
      accessToken,
      refreshToken: rawRefresh,
      accessTokenExpiresAt: accessTokenExpiresAt.toISOString(),
      refreshTokenExpiresAt: refreshExpiresAt.toISOString(),
      user: this.toAuthUser(user),
      organizations: orgs.map((m) => this.toAuthOrganization(m.organization, m.role)),
    };
  }

  /**
   * Lists the caller's ACTIVE login sessions — one entry per live
   * refresh-token rotation chain.
   *
   * Strictly self-scoped: `userId` comes from the verified access token, never
   * from client input, so there is no parameter an attacker could pivot on to
   * read someone else's device list.
   *
   * Deriving sign-in time: refresh rotation replaces the row on every use, so
   * the surviving row's `createdAt` is the LAST use, not the sign-in. The
   * sign-in instant is read from `chainStartedAt`, which each rotation copies
   * forward from its predecessor. Rows written before that column existed
   * carry NULL and fall back to their own `createdAt` — the same answer the
   * old backwards walk gave once the earlier links had expired.
   *
   * BOUNDED BY CONSTRUCTION. The query filters to live, unexpired rows in SQL
   * and caps the result at {@link MAX_LISTED_SESSIONS}. It previously loaded
   * EVERY refresh row the user had ever held — revoked and expired included —
   * because the backwards walk needed the ancestors. That made a
   * cheap-to-call authenticated endpoint's cost grow without limit in the
   * user's lifetime login count, with no prune job scheduled to hold it down.
   * Storing the origin on the row removed the need for the ancestors, which
   * removed the need for the unbounded read.
   *
   * @param userId  Authenticated caller.
   * @param currentSessionId  The caller's own session (`sid` claim), or
   *   undefined when the access token predates that claim.
   */
  async listSessions(
    userId: string,
    currentSessionId?: string,
  ): Promise<UserSessionList> {
    const active = await this.refreshRepo.find({
      where: {
        userId,
        revokedAt: IsNull(),
        expiresAt: MoreThan(new Date()),
      },
      order: { createdAt: 'DESC' },
      take: MAX_LISTED_SESSIONS,
    });

    const sessions: UserSession[] = active.map((row) => ({
      id: row.id,
      // The session's origin, not this row's creation — see chainStartedAt.
      createdAt: (row.chainStartedAt ?? row.createdAt).toISOString(),
      lastUsedAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      ipAddress: row.ipAddress ?? null,
      userAgent: row.userAgent ?? null,
      // `current` is only ever true on an exact id match. With no `sid`
      // claim every row stays false and the envelope says so, rather than
      // this method guessing (e.g. "newest row must be you") and
      // mislabelling the row the user is about to revoke.
      current: currentSessionId !== undefined && row.id === currentSessionId,
    }));

    sessions.sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));

    return {
      sessions,
      // Honest only if the claimed session is genuinely in the caller's own
      // active list. A stale `sid` (already rotated away) marks nothing, so we
      // report it as unknown instead of showing a list with no "this device".
      currentSessionKnown:
        currentSessionId !== undefined && sessions.some((s) => s.current),
    };
  }

  /**
   * Revokes ONE of the caller's sessions.
   *
   * THE user-scoping in the `where` clause below is the whole security
   * control: the lookup is keyed on (id AND userId) together, so a row
   * belonging to another user simply does not match and can never be reached,
   * let alone revoked. Do not "simplify" this to a lookup by bare id — that
   * would be an IDOR letting any authenticated user sign out any other user.
   *
   * A miss returns 404 whether the row is absent or owned by someone else:
   * a 403 would confirm the id exists, turning the endpoint into an oracle for
   * probing valid session ids.
   *
   * Idempotent — revoking an already-revoked session succeeds quietly.
   */
  async revokeSession(userId: string, sessionId: string): Promise<void> {
    const row = await this.refreshRepo.findOne({
      where: { id: sessionId, userId },
    });
    if (!row) {
      this.logger.warn(
        `Session revoke denied: user ${userId} does not own session ${sessionId} (or it does not exist)`,
      );
      throw new NotFoundException('Session not found');
    }

    if (row.revokedAt !== null) {
      this.logger.log(
        `Session ${sessionId} for user ${userId} was already revoked; no-op`,
      );
      return;
    }

    row.revokedAt = new Date();
    // Deliberate revocation, NOT a rotation. This is what keeps the ejected
    // device's next refresh attempt from being read as token theft and taking
    // the caller's own session down with it.
    row.revokedReason = RefreshTokenRevocationReason.REVOKED_BY_USER;
    await this.refreshRepo.save(row);
    this.logger.warn(`Session ${sessionId} revoked by its owner (user ${userId})`);
    // Drop that session's live dashboard socket now, not whenever its access
    // token happens to expire. Only the node holding the socket can close it,
    // so this fans out over Redis; see publishSessionRevocation.
    this.publishSessionRevocation({
      userId,
      sessionId,
      reason: 'revoke-session',
    });
  }

  /**
   * "Sign out other devices" — revokes every active session EXCEPT the
   * caller's own.
   *
   * Fails CLOSED when the caller's session cannot be identified. Without a
   * `sid` claim we cannot tell which row to spare, and the two failure modes
   * are both unacceptable: sparing nothing silently signs the caller out of
   * the device they are sitting at, and sparing a guess revokes the wrong
   * session. So we refuse and tell the caller to re-authenticate — one refresh
   * mints a token carrying the claim.
   */
  async revokeOtherSessions(
    userId: string,
    currentSessionId?: string,
  ): Promise<RevokeOtherSessionsResult> {
    if (!currentSessionId) {
      this.logger.warn(
        `revoke-others refused for user ${userId}: access token carries no session claim`,
      );
      throw new ConflictException(
        'This session predates device management. Sign in again, then retry.',
      );
    }

    // Confirm the claimed session is genuinely this user's AND still LIVE before
    // trusting it as the one to spare. Two guards, both load-bearing:
    //  - `userId` — a `sid` naming another user's row must not cause us to spare
    //    that row (nor to leak that it exists).
    //  - `revokedAt IS NULL` + unexpired — the `sid` claim rides an access token
    //    that lives ~15 min, so a client still holding a PRE-rotation token names
    //    its own already-rotated (revoked) ancestor row. Without this guard the
    //    lookup would find that dead row, the sweep below would spare it and
    //    revoke the caller's real LIVE successor instead — signing the user out
    //    of the very device they are sitting at (the exact failure I-16 exists to
    //    prevent). Refuse a stale claim; one refresh mints a token naming the
    //    current row and the retry spares it correctly.
    const current = await this.refreshRepo.findOne({
      where: { id: currentSessionId, userId, revokedAt: IsNull(), expiresAt: MoreThan(new Date()) },
    });
    if (!current) {
      this.logger.warn(
        `revoke-others refused for user ${userId}: session claim ${currentSessionId} is not a live session of theirs`,
      );
      throw new UnauthorizedException('Session is no longer valid');
    }

    const result = await this.refreshRepo
      .createQueryBuilder()
      .update()
      .set({
        revokedAt: new Date(),
        // Every row swept here is revoked ON PURPOSE while still live. Marking
        // them as such is what lets each ejected device fail its own refresh
        // quietly instead of tripping reuse detection and revoking the one
        // session this call exists to preserve.
        revokedReason: RefreshTokenRevocationReason.REVOKED_OTHERS,
      })
      .where('user_id = :userId', { userId })
      .andWhere('revoked_at IS NULL')
      // Only rows the session list would actually show. An expired-but-never-
      // revoked row is not a session the user can see or act on, so sweeping it
      // would make `revokedCount` over-report versus what the UI displayed.
      .andWhere('expires_at > :now', { now: new Date() })
      .andWhere('id != :currentSessionId', { currentSessionId })
      .execute();

    const revokedCount = result.affected ?? 0;
    this.logger.warn(
      `User ${userId} revoked ${revokedCount} other session(s), sparing ${currentSessionId}`,
    );
    if (revokedCount > 0) {
      // Evict every live dashboard socket for this user EXCEPT the spared one,
      // so "sign out other devices" also cuts the realtime channel immediately
      // instead of leaving it up until the access token expires. See
      // publishSessionRevocation.
      this.publishSessionRevocation({
        userId,
        exceptSessionId: currentSessionId,
        reason: 'revoke-others',
      });
    }
    return { revokedCount };
  }

  /**
   * Account-wide revocation (password change/reset, 2FA change, ban, deletion,
   * and genuine reuse detection).
   *
   * Only rows that are still LIVE are touched (`revoked_at IS NULL`), so a row
   * already marked ROTATED keeps that marking and stays armed for reuse
   * detection — a sweep must never launder theft evidence into a deliberate
   * revocation.
   */
  async revokeAllForUser(userId: string, reason: string): Promise<void> {
    const now = new Date();
    await this.refreshRepo
      .createQueryBuilder()
      .update()
      .set({
        revokedAt: now,
        revokedReason: RefreshTokenRevocationReason.REVOKED_ALL,
      })
      .where('user_id = :userId', { userId })
      .andWhere('revoked_at IS NULL')
      .execute();
    this.logger.log(`Revoked all active refresh tokens for user ${userId} (${reason})`);
    // Every session is gone — evict ALL of this user's live dashboard sockets
    // (no `sessionId`/`exceptSessionId` selector). tokenVersion-bumping callers
    // (password change/reset, 2FA disable, ban) are ALSO caught by the gateway's
    // 60s revocation sweep, but publishing here makes the eviction immediate
    // instead of up-to-a-minute late, and it is the ONLY signal for a
    // reuse-detected revoke, which does not bump tokenVersion.
    this.publishSessionRevocation({ userId, reason });
  }

  /**
   * Fan a "drop this user's live dashboard socket(s)" signal out over Redis to
   * every API replica. Only the node that owns a socket handle can close it, so
   * a revoke handled on node A must reach node B — the same broadcast-and-each-
   * node-kicks-its-own shape as media-status delivery. Best-effort and
   * fire-and-forget: a publish failure must never fail the revocation itself
   * (the row is already revoked; the 60s sweep is the backstop for the paths it
   * covers, and refresh is dead regardless), so this swallows and logs.
   */
  private publishSessionRevocation(message: SessionRevocationMessage): void {
    void this.redis
      .publish(SESSION_REVOCATION_CHANNEL, JSON.stringify(message))
      .catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          `Failed to publish session revocation for user ${message.userId}: ${err.message}`,
          err.stack,
        );
      });
  }

  private deriveFirstNameFromEmail(email: string): string {
    const local = email.split('@')[0] ?? '';
    const cleaned = local.replace(/[._+-]+/g, ' ').trim();
    if (!cleaned) return 'There';
    return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }

  private toAuthUser(user: User): AuthUser {
    return {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      avatarUrl: user.avatarUrl,
      emailVerified: user.emailVerified,
      systemRole: user.systemRole,
      totpEnabled: user.totpEnabled,
      mustSetPassword: user.mustSetPassword,
      // ADR 182 — UI hint for the multi-workspace chooser (confers no access).
      lastActiveOrgId: user.lastActiveOrgId ?? null,
    };
  }

  private toAuthOrganization(org: Organization, role: OrgRole): AuthOrganization {
    return {
      id: org.id,
      name: org.name,
      slug: org.slug,
      plan: org.plan,
      role,
    };
  }

  async pruneExpiredTokens(): Promise<number> {
    const result = await this.refreshRepo.delete({ expiresAt: LessThan(new Date()) });
    return result.affected ?? 0;
  }

  /**
   * Federated-SSO entry point. Looks up the user by email; if missing,
   * creates the user (with a random unguessable password — the user
   * always signs in via the upstream provider, never with this hash)
   * and a starter organization. Returns the trimmed `AuthenticatedUser`
   * payload, identical to what `JwtStrategy.validate()` returns — so
   * controllers can issue a session straight from a passport `req.user`.
   *
   * Email is the join key. We deliberately do NOT store a provider_id
   * link — a user that signs in once via Google and once via Odoo
   * with the same address ends up on the same account. This matches
   * the existing local-auth / invite flow which also keys on email.
   *
   * SECURITY (R-002): because we merge on email alone, we MUST refuse to
   * merge onto a pre-existing account when the provider's email claim is not
   * verified — otherwise an IdP that lets a user assert an arbitrary
   * (unverified) address could take over someone else's local account. The
   * GitHub / Microsoft-MSA strategies pass `emailVerified: false`; we reject
   * the merge in that case and tell the user to sign in with their password
   * (or verify the email with the provider) to link. A full provider+subject
   * identity binding is the stronger fix and is tracked separately.
   */
  async findOrCreateOAuthUser(input: OAuthUserInput): Promise<AuthenticatedUser> {
    const email = input.email.toLowerCase().trim();
    if (!email) {
      throw new BadRequestException('OAuth provider returned an empty email');
    }
    const subjectId = input.subjectId?.trim() || null;

    // 1) Strongest match — a provider identity we have already bound. Keyed on
    // the IdP's stable (provider, subject) pair, NOT email, so a returning user
    // is recognised even after changing their email at the provider, and a
    // mutable/unverified email can never resolve to someone else's account.
    if (subjectId) {
      const identity = await this.oauthIdentities.findOne({
        where: { provider: input.provider, subjectId },
      });
      if (identity) {
        const user = await this.users.findById(identity.userId);
        await this.users.updateLastLogin(user.id);
        this.logger.log(
          'OAuth sign-in (' + input.provider + ') via linked identity for user ' + user.id,
        );
        return {
          id: user.id,
          email: user.email,
          systemRole: user.systemRole,
          mustSetPassword: user.mustSetPassword,
          emailVerified: user.emailVerified,
        };
      }
    }

    // 2) An existing local account with this email and no prior link. Merging
    // is allowed ONLY when the provider VERIFIED the address (R-002) — an
    // unverified claim is refused so a provider that lets a user assert an
    // arbitrary email cannot take over a pre-existing account. On success we
    // bind the identity so future sign-ins take path (1).
    const existing = await this.users.findByEmail(email);
    if (existing) {
      if (input.emailVerified === false) {
        this.logger.warn(
          'OAuth merge refused (' + input.provider + '): provider returned an ' +
            'UNVERIFIED email for existing user ' + existing.id + ' (' + email + ')',
        );
        throw new UnauthorizedException(
          'This email is already registered. Sign in with your password, or ' +
            'verify your email with the provider, to link this account.',
        );
      }
      // SECURITY (P0, 2026-07-19): a verified provider email proves the person
      // signing in owns the MAILBOX. It says nothing about who owns this ROW.
      // Anyone could put a row on an address they don't control — by inviting
      // it, or simply by registering it — and set a password on it. Adopting
      // such a row would sign the rightful mailbox owner straight into an
      // account whose password a stranger knows, and neither party could tell.
      // So merging requires the row itself to be trustworthy, on one of two
      // independent grounds; with neither, fail closed.
      const nobodyHoldsAPassword = existing.passwordSetAt === null;
      const mailboxAlreadyProven = existing.emailVerified;
      if (!nobodyHoldsAPassword && !mailboxAlreadyProven) {
        this.logger.warn(
          'OAuth merge refused (' + input.provider + '): existing user ' + existing.id +
            ' has an unproven self-set password — possible account pre-emption',
        );
        throw new UnauthorizedException(
          'This email already has a Vewport account that was never confirmed. ' +
            'Sign in with its password, or use "forgot password" to take ' +
            'control of it — then this provider can be linked.',
        );
      }

      if (nobodyHoldsAPassword) {
        // An invite stub (or a federated placeholder): its only password is a
        // random value nobody has ever seen, so there is no second party to
        // displace. Adopting is safe AND is the flow that keeps "invite a
        // colleague, they sign in with Google instead of accepting" working.
        // The IdP's verified claim becomes the row's mailbox proof, and
        // `mustSetPassword` keeps the placeholder hash from standing in as a
        // real credential.
        await this.users.adoptUnclaimedAccountForOAuth(existing.id);
        this.logger.log(
          'OAuth sign-in (' + input.provider + ') adopted unclaimed account ' +
            existing.id + ' (' + email + ')',
        );
      }

      if (subjectId) {
        await this.linkOAuthIdentity(existing.id, input.provider, subjectId, email);
      }
      await this.users.updateLastLogin(existing.id);
      this.logger.log(
        'OAuth sign-in (' + input.provider + ') linked to existing user ' + existing.id + ' (' + email + ')',
      );
      return {
        id: existing.id,
        email: existing.email,
        systemRole: existing.systemRole,
        // Report the POST-adoption value: the in-memory `existing` predates the
        // update above, and the client uses this flag to gate the user to
        // /set-password. Reading the stale false would let an account whose
        // only password is an unknown placeholder look fully credentialed.
        mustSetPassword: nobodyHoldsAPassword ? true : existing.mustSetPassword,
        // Same stale-read rule: adoption just flipped the row's emailVerified
        // to true; the other merge branch required it true already.
        emailVerified: nobodyHoldsAPassword ? true : existing.emailVerified,
      };
    }

    const placeholderPassword = crypto.randomBytes(32).toString('base64url');
    const passwordHash = await bcrypt.hash(placeholderPassword, BCRYPT_ROUNDS);
    const orgName = (input.firstName + "'s Workspace").trim() || 'My Workspace';
    const slug = await this.orgs.allocateSlug(orgName);

    const created = await this.dataSource.transaction(async (tx) => {
      const userRepo = tx.getRepository(User);
      const orgRepo = tx.getRepository(Organization);
      const membershipRepo = tx.getRepository(Membership);

      const newUser = await userRepo.save(
        userRepo.create({
          email,
          passwordHash,
          firstName: input.firstName,
          lastName: input.lastName,
          systemRole: SystemRole.USER,
          // Default trust the upstream IdP. Strategies whose email
          // claim is not always verified (GitHub public profile,
          // Microsoft personal MSA) pass emailVerified: false to
          // keep the local flag honest.
          emailVerified: input.emailVerified ?? true,
          // Vewport keeps no OAuth-only accounts: `passwordHash` above is an
          // unguessable random value the user never learns, so they MUST set
          // a real local password. The web app gates them to /set-password
          // until they do; this flag is the server-side source of truth.
          mustSetPassword: true,
          lastLoginAt: new Date(),
        }),
      );

      const newOrg = await orgRepo.save(
        orgRepo.create({
          name: orgName,
          slug,
          plan: OrgPlan.FREE,
          settings: {},
          limits: defaultLimitsFor(OrgPlan.FREE),
          branding: null,
          // Same INSERT-time stamp as register(): makes lifecycle countdown
          // queries see OAuth-provisioned orgs; the lazy resolver derives
          // the identical instant either way.
          freeExpiresAt: addMonths(new Date(), FREE_PERIOD_MONTHS),
        }),
      );

      await membershipRepo.save(
        membershipRepo.create({
          userId: newUser.id,
          organizationId: newOrg.id,
          role: OrgRole.OWNER,
          isActive: true,
        }),
      );

      // Multi-site: seed the org's default "Main site" in the SAME transaction
      // so an OAuth-provisioned org always has exactly one site for screens.
      await this.sites.ensureDefaultSite(newOrg.id, tx);

      // Bind the provider identity in the SAME transaction so a returning
      // sign-in matches by (provider, subject) — path (1) — not by email.
      if (subjectId) {
        const identityRepo = tx.getRepository(OAuthIdentity);
        await identityRepo.save(
          identityRepo.create({
            userId: newUser.id,
            provider: input.provider,
            subjectId,
            email,
          }),
        );
      }

      return newUser;
    });

    this.logger.log(
      'OAuth sign-in (' + input.provider + ') created new user ' + created.id + ' (' + email + ') and starter org',
    );

    return {
      id: created.id,
      email: created.email,
      systemRole: created.systemRole,
      mustSetPassword: created.mustSetPassword,
      emailVerified: created.emailVerified,
    };
  }

  /**
   * Bind a provider identity to a user, tolerating the concurrent-link race
   * (two simultaneous first sign-ins). The UNIQUE `(provider, subject_id)`
   * constraint turns a duplicate insert into a no-op rather than a 500.
   */
  private async linkOAuthIdentity(
    userId: string,
    provider: OAuthUserInput['provider'],
    subjectId: string,
    email: string,
  ): Promise<void> {
    try {
      await this.oauthIdentities.insert({ userId, provider, subjectId, email });
    } catch (error: unknown) {
      if (
        error instanceof QueryFailedError &&
        /duplicate|unique/i.test(error.message)
      ) {
        return; // already linked (race or prior link) — fine
      }
      throw error;
    }
  }

  /**
   * Issue a fresh `AuthSession` for an already-authenticated user
   * (e.g. one that just completed an OAuth callback). Identical to the
   * tail half of `login()` — fetches memberships, mints access + refresh
   * tokens, persists the refresh token. Lives separately so OAuth
   * callbacks don't have to fake a `LoginDto` to reuse `login()`.
   */
  async issueSessionForUserId(
    userId: string,
    ctx: RequestContext = {},
  ): Promise<AuthSession> {
    const user = await this.users.findById(userId);
    const orgs = await this.orgs.listForUser(user.id);
    return this.buildSession(user, orgs, ctx, undefined, true);
  }

  // ---------------- TOTP two-factor authentication ----------------

  private static readonly TOTP_ISSUER = 'Vewport';
  private static readonly TOTP_CHALLENGE_TTL = '5m';

  /**
   * Per-user second-factor attempt budget, and the window it self-cleans on.
   *
   * The HTTP throttle used to be the ONLY control over a 6-digit code: nothing
   * here counted attempts, so anything that got past the throttle could walk
   * the whole 10^6 space. It is now defence in depth that survives ANY future
   * throttle bypass, keyed on the user (IP-independent, so distributing the
   * guessing across addresses does not help).
   *
   * Conservative fixed defaults, not env-driven — the same call as
   * `PairingService.maxDisconnectPinAttempts`, for the same reason: this is a
   * brute-force floor, not a capacity knob an operator should be tuning. The
   * window matches {@link TOTP_CHALLENGE_TTL} so one challenge ≈ one budget.
   * Reaching a genuine authenticator app's code takes one try, not five.
   */
  private static readonly MAX_TOTP_ATTEMPTS = 5;
  private static readonly TOTP_ATTEMPT_WINDOW_SECONDS = 300;

  private totpAttemptKey(userId: string): string {
    return 'totpattempts:' + userId;
  }

  /**
   * Redis key marking a challenge `jti` as SPENT. Keyed by the jti (not the
   * user) so concurrent challenges for the same account stay independent, and
   * carries the challenge TTL so the marker never outlives the token it guards.
   */
  private totpChallengeUsedKey(jti: string): string {
    return 'totpchal:' + jti;
  }

  private issueTotpChallenge(user: User): TotpChallenge {
    const ttlMs = parseExpiry(AuthService.TOTP_CHALLENGE_TTL);
    // SECURITY: signed with the DERIVED challenge key, never `accessTokenSecret`
    // — a challenge must not be verifiable by `JwtStrategy`. See the field docblock.
    //
    // `jti` makes the challenge SINGLE-USE. Without it the token is a stateless
    // bearer credential that is valid, unlimited times, for its whole 5-minute
    // life: one captured challenge could be replayed to mint a second session.
    // It is consumed atomically in `consumeTotpChallenge` on success.
    const challengeToken = jwt.sign(
      { sub: user.id, purpose: 'totp', jti: crypto.randomBytes(16).toString('hex') },
      this.totpChallengeSecret,
      {
        algorithm: 'HS256',
        expiresIn: AuthService.TOTP_CHALLENGE_TTL as jwt.SignOptions['expiresIn'],
      },
    );
    return {
      totpRequired: true,
      challengeToken,
      challengeExpiresAt: new Date(Date.now() + ttlMs).toISOString(),
    };
  }

  /**
   * Verify a challenge and resolve its user. Returns the `jti` alongside so the
   * caller can spend it exactly once (see {@link consumeTotpChallenge}).
   */
  private async userFromChallenge(
    challengeToken: string,
  ): Promise<{ user: User; jti: string }> {
    let userId: string;
    let jti: string;
    try {
      const decoded = jwt.verify(challengeToken, this.totpChallengeSecret) as {
        sub?: unknown;
        purpose?: unknown;
        jti?: unknown;
      };
      if (decoded.purpose !== 'totp' || typeof decoded.sub !== 'string') {
        throw new Error('bad challenge payload');
      }
      // A challenge minted before the single-use change carries no jti. Reject
      // rather than waving it through: challenges live 5 minutes, so the only
      // cost is that a login begun seconds before the deploy re-prompts for the
      // password — and accepting them would leave an un-consumable token type.
      if (typeof decoded.jti !== 'string' || decoded.jti.length === 0) {
        throw new Error('challenge missing jti');
      }
      userId = decoded.sub;
      jti = decoded.jti;
    } catch {
      throw new UnauthorizedException('Two-factor challenge is invalid or expired');
    }
    const user = await this.users.findById(userId);
    if (!user.totpEnabled || !user.totpSecret) {
      throw new UnauthorizedException('Two-factor is not active for this account');
    }
    return { user, jti };
  }

  /**
   * Count this second-factor attempt and refuse once the per-user budget is
   * spent. Mirrors `PairingService.recordDisconnectPinAttempt` (atomic INCR,
   * TTL armed on first hit so the key self-cleans) with ONE deliberate
   * difference: it fails CLOSED.
   *
   * The pairing counter may fail open because a Redis hiccup there must not
   * turn a benign wrong PIN into a 500. Here the counter IS the brute-force
   * control on a 6-digit code, so "we could not count" must not read as "carry
   * on" — that is an authorization decision, and it fails shut. The cost is
   * bounded: a Redis outage already breaks every throttled request
   * (`RedisThrottlerStorage` does not swallow either), so this adds no new
   * single point of failure, and it only affects 2FA accounts mid-login.
   */
  private async enforceTotpAttemptBudget(userId: string): Promise<void> {
    let attempts: number;
    try {
      const key = this.totpAttemptKey(userId);
      // Atomic INCR + first-write EXPIRE. Done as two separate awaited calls,
      // a process death (or a dropped connection) between the INCR and the
      // EXPIRE leaves a counter with NO TTL: it never resets, and after five
      // failures the account is locked out of login PERMANENTLY. One Lua script
      // executes both under Redis's single-threaded atomicity, so the TTL is set
      // in the same indivisible step that creates the key.
      const raw = await this.redis.eval(
        `local n = redis.call('INCR', KEYS[1])
         if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
         return n`,
        1,
        key,
        String(AuthService.TOTP_ATTEMPT_WINDOW_SECONDS),
      );
      attempts = typeof raw === 'number' ? raw : Number(raw);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Redis error recording 2FA attempt for user ' + userId + ': ' + err.message,
        err.stack,
      );
      throw new ServiceUnavailableException(
        'Two-factor verification is temporarily unavailable. Please try again.',
      );
    }
    if (attempts > AuthService.MAX_TOTP_ATTEMPTS) {
      this.logger.warn(
        'User ' +
          userId +
          ' exceeded the 2FA attempt budget (' +
          String(attempts) +
          '/' +
          String(AuthService.MAX_TOTP_ATTEMPTS) +
          ')',
      );
      throw new HttpException(
        'Too many two-factor attempts. Wait a few minutes and sign in again.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /**
   * Clear a user's 2FA attempt counter after a SUCCESSFUL verification, so a
   * correct code resets the window — someone who just proved possession of the
   * factor must not stay locked out by earlier fat-fingered codes. Best-effort:
   * a failure here only leaves a counter that expires on its own, so unlike the
   * budget check it deliberately swallows.
   */
  private async clearTotpAttempts(userId: string): Promise<void> {
    try {
      await this.redis.del(this.totpAttemptKey(userId));
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Redis error clearing 2FA attempts for user ' + userId + ': ' + err.message,
      );
    }
  }

  /**
   * Spend a challenge exactly once. `SET NX` is atomic, so of two concurrent
   * requests presenting the same challenge exactly one wins and the loser is
   * rejected — the marker is written only on the success path, so a wrong code
   * costs an attempt from the budget but does not burn the challenge.
   *
   * Fails CLOSED for the same reason as the attempt budget: if we cannot record
   * that a challenge was spent, we cannot promise it is single-use.
   */
  private async consumeTotpChallenge(jti: string, userId: string): Promise<void> {
    let claimed: string | null;
    try {
      claimed = await this.redis.set(
        this.totpChallengeUsedKey(jti),
        '1',
        'EX',
        AuthService.TOTP_ATTEMPT_WINDOW_SECONDS,
        'NX',
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Redis error consuming 2FA challenge for user ' + userId + ': ' + err.message,
        err.stack,
      );
      throw new ServiceUnavailableException(
        'Two-factor verification is temporarily unavailable. Please try again.',
      );
    }
    if (claimed === null) {
      this.logger.warn(
        'Replayed 2FA challenge rejected for user ' + userId + ' (already spent)',
      );
      throw new UnauthorizedException('Two-factor challenge is invalid or expired');
    }
  }

  /**
   * Start enrollment: mint a secret + 10 recovery codes and persist them
   * (still `totpEnabled = false`, so login is unaffected until the user
   * proves possession via `activateTotp`). Plaintext secret + codes are
   * returned exactly once for the user to store.
   */
  async beginTotpEnrollment(userId: string): Promise<TotpEnrollment> {
    const user = await this.users.findById(userId);
    if (user.totpEnabled) {
      throw new BadRequestException('Two-factor is already enabled');
    }
    const secret = generateTotpSecret();
    const { plain, hashes } = generateRecoveryCodes(10);
    // Seal BEFORE persisting — on a box without STREAM_SECRET_ENC_KEY this
    // throws (503) rather than ever storing a new plaintext seed. The
    // plaintext below feeds only the one-time otpauth:// QR response.
    await this.users.setTotpSecret(
      userId,
      sealTotpSecret(this.secretCipher, secret),
      hashes.map((hash) => ({ hash, usedAt: null })),
    );
    return {
      secret,
      otpauthUri: buildOtpauthUri({
        secretBase32: secret,
        accountEmail: user.email,
        issuer: AuthService.TOTP_ISSUER,
      }),
      recoveryCodes: plain,
    };
  }

  /** Confirm the authenticator is set up correctly, then arm 2FA. */
  async activateTotp(userId: string, code: string): Promise<void> {
    const user = await this.users.findById(userId);
    if (user.totpEnabled) {
      throw new BadRequestException('Two-factor is already enabled');
    }
    if (!user.totpSecret) {
      throw new BadRequestException('Start enrollment before activating');
    }
    if (!verifyStoredTotp(this.secretCipher, user.totpSecret, code)) {
      throw new UnauthorizedException('Incorrect authentication code');
    }
    await this.users.setTotpEnabled(userId, true);
    this.logger.log(`TOTP 2FA activated for user ${userId}`);
  }

  /**
   * Step-up 2FA verification for an irreversible action. Only invoked when
   * the account has 2FA enabled. Authenticator codes are verified directly;
   * recovery codes are consumed atomically so a clear-workspace step-up cannot
   * reuse the same one.
   */
  async verifyStepUpTotp(user: User, code: string | undefined): Promise<void> {
    const trimmed = (code ?? '').trim();
    if (!trimmed) {
      throw new UnauthorizedException({
        statusCode: 401,
        code: 'TOTP_REQUIRED',
        message: 'A two-factor authentication code is required',
      });
    }
    if (user.totpSecret && verifyStoredTotp(this.secretCipher, user.totpSecret, trimmed)) {
      return;
    }
    const target = hashRecoveryCode(trimmed);
    if (await this.users.consumeRecoveryCode(user.id, target)) {
      return;
    }
    throw new UnauthorizedException(
      'Two-factor authentication code is incorrect',
    );
  }

  /** Disable 2FA — re-checks the password and revokes every session. */
  async disableTotp(userId: string, password: string): Promise<void> {
    const user = await this.users.findById(userId);
    const ok = await bcrypt.compare(password, user.passwordHash);
    if (!ok) {
      throw new UnauthorizedException('Incorrect password');
    }
    await this.users.clearTotp(userId);
    await this.users.bumpTokenVersion(userId);
    await this.revokeAllForUser(userId, 'totp-disabled');
    this.logger.log(`TOTP 2FA disabled for user ${userId}`);
  }

  /**
   * Issue a fresh set of one-time recovery codes, invalidating the old
   * set. Returned in plaintext exactly once; only sha256 hashes persist.
   */
  async regenerateRecoveryCodes(userId: string): Promise<string[]> {
    const user = await this.users.findById(userId);
    if (!user.totpEnabled) {
      throw new BadRequestException('Two-factor is not enabled');
    }
    const { plain, hashes } = generateRecoveryCodes(10);
    await this.users.setTotpRecoveryCodes(
      userId,
      hashes.map((hash) => ({ hash, usedAt: null })),
    );
    this.logger.log(`Recovery codes regenerated for user ${userId}`);
    return plain;
  }

  /** Exchange a challenge + authenticator code for a real session. */
  async completeTotpChallenge(
    challengeToken: string,
    code: string,
    ctx: RequestContext = {},
  ): Promise<AuthSession> {
    const { user, jti } = await this.userFromChallenge(challengeToken);
    // Count BEFORE verifying, so a wrong code always costs budget. The challenge
    // is unforgeable, so reaching this counter already required the password —
    // it can't be used to lock a stranger out of their own account.
    await this.enforceTotpAttemptBudget(user.id);
    if (!verifyStoredTotp(this.secretCipher, user.totpSecret as string, code)) {
      throw new UnauthorizedException('Incorrect authentication code');
    }
    // Spend the challenge only once the factor is proven, and BEFORE any session
    // is minted — the loser of a concurrent replay must get no session at all.
    await this.consumeTotpChallenge(jti, user.id);
    await this.clearTotpAttempts(user.id);
    await this.users.updateLastLogin(user.id);
    const orgs = await this.orgs.listForUser(user.id);
    return this.buildSession(user, orgs, ctx, undefined, true);
  }

  /** Exchange a challenge + a one-time recovery code for a session. */
  async completeTotpRecovery(
    challengeToken: string,
    recoveryCode: string,
    ctx: RequestContext = {},
  ): Promise<AuthSession> {
    const { user, jti } = await this.userFromChallenge(challengeToken);
    // Same budget as the authenticator path — a recovery code is higher entropy,
    // but it is still a guessable secret and shares the challenge, so it shares
    // the counter rather than offering an uncounted second door.
    await this.enforceTotpAttemptBudget(user.id);
    const target = hashRecoveryCode(recoveryCode);
    // Fast-fail an obviously invalid/typo'd code BEFORE the challenge is spent,
    // so a wrong entry re-prompts on the same challenge rather than forcing a
    // full re-login. This read is racy by design — the authoritative burn below
    // is what actually guarantees single use.
    const known = (user.totpRecoveryCodes ?? []).some(
      (c) => c.hash === target && c.usedAt === null,
    );
    if (!known) {
      throw new UnauthorizedException('Recovery code is invalid or already used');
    }
    // Spend the challenge BEFORE burning the recovery code, so a code is never
    // burned without this request going on to mint a session.
    await this.consumeTotpChallenge(jti, user.id);
    await this.clearTotpAttempts(user.id);
    // ATOMIC single-code consume under a row lock — two concurrent recoveries
    // (from two different challenges) presenting the same code serialize, so a
    // code can never mint two sessions. Was a read-modify-write lost update.
    const consumed = await this.users.consumeRecoveryCode(user.id, target);
    if (!consumed) {
      throw new UnauthorizedException('Recovery code is invalid or already used');
    }
    await this.users.updateLastLogin(user.id);
    const orgs = await this.orgs.listForUser(user.id);
    this.logger.warn(`Recovery code consumed for user ${user.id}`);
    return this.buildSession(user, orgs, ctx, undefined, true);
  }
}
