import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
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
import { IsNull, LessThan, QueryFailedError, Repository } from 'typeorm';
import type { Redis } from 'ioredis';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import * as jwt from 'jsonwebtoken';
import ms from 'ms';
import { REDIS_CLIENT } from '../../redis/redis.constants';
import {
  ADMIN_JWT_AUDIENCE,
  type AdminAccountSummary,
  type AdminAuthUser,
  type AdminLoginResult,
  type AdminSession,
  type AdminTotpChallenge,
  type AdminTotpEnrollment,
} from '@vewport/shared-types';
import {
  buildOtpauthUri,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
} from '../auth/totp';
import { sealTotpSecret, verifyStoredTotp } from '../auth/totp-secret-storage';
import { SecretCipher } from '../../common/crypto/secret-cipher.service';
import type { EnvConfig } from '../../config/app.config';
import { AdminUser } from './entities/admin-user.entity';
import { AdminRefreshToken } from './entities/admin-refresh-token.entity';
import type { CreateAdminAccountDto } from './dto/create-admin-account.dto';

const BCRYPT_ROUNDS = 12;
const REFRESH_TOKEN_BYTES = 48;
const MAX_FAILED_LOGINS = 5;
const LOGIN_LOCK_MS = 15 * 60 * 1000;
const TOTP_ISSUER = 'Vewport Admin';
const TOTP_CHALLENGE_TTL = '5m';
const TOTP_CHALLENGE_PURPOSE = 'admin-totp';
// Second-factor brute-force floor, mirroring the tenant AuthService. A 6-digit
// code needs one try from a real authenticator, not five; the window matches the
// challenge TTL so one challenge ≈ one budget. Fixed, not env-driven — this is a
// security floor, not a capacity knob.
const MAX_TOTP_ATTEMPTS = 5;
const TOTP_ATTEMPT_WINDOW_SECONDS = 300;

export interface AdminRequestContext {
  ipAddress?: string;
  userAgent?: string;
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function parseExpiry(spec: string): number {
  const value = ms(spec as ms.StringValue);
  if (typeof value !== 'number' || Number.isNaN(value) || value <= 0) {
    throw new Error('Invalid expiry spec: ' + spec);
  }
  return value;
}

/**
 * Authentication + account management for the SEPARATE platform-admin
 * identity (admin_users). Mirrors the tenant AuthService — bcrypt passwords,
 * opaque rotating refresh tokens with reuse-detection, the same RFC-6238 TOTP
 * helpers — but issues tokens signed with `ADMIN_JWT_SECRET` carrying
 * `aud: vewport-admin`, so the two identity spaces never cross. Disabled (every
 * auth call → 503) until `ADMIN_JWT_SECRET` is configured, so the module ships
 * dark and is turned on purely by env.
 */
@Injectable()
export class AdminAuthService {
  private readonly logger = new Logger(AdminAuthService.name);
  private readonly accessSecret: string | null;
  private readonly accessExpiresIn: string;
  private readonly refreshTtlMs: number;

  constructor(
    config: ConfigService<EnvConfig, true>,
    @InjectRepository(AdminUser)
    private readonly admins: Repository<AdminUser>,
    @InjectRepository(AdminRefreshToken)
    private readonly refreshRepo: Repository<AdminRefreshToken>,
    // RedisModule is @Global, so no AdminAuthModule import is needed. Redis is a
    // hard dependency of every throttled request already, which is what lets the
    // 2FA attempt budget below fail CLOSED without adding a new SPOF.
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    // At-rest sealing for TOTP seeds — the SAME cipher + helpers as the tenant
    // AuthService (CryptoModule, imported by AdminAuthModule), so the two
    // identity spaces share one sealing implementation.
    private readonly secretCipher: SecretCipher,
  ) {
    const secret = config.get('ADMIN_JWT_SECRET', { infer: true });
    this.accessSecret = secret && secret.length > 0 ? secret : null;
    this.accessExpiresIn = config.get('ADMIN_JWT_EXPIRES_IN', { infer: true });
    this.refreshTtlMs = parseExpiry(
      config.get('ADMIN_JWT_REFRESH_EXPIRES_IN', { infer: true }),
    );
    if (this.accessSecret) {
      this.logger.log('Platform-admin identity ENABLED (separate admin login active)');
      // Make the Layer-2 posture explicit in prod logs: if the admin console is
      // live but the Cloudflare origin-assertion check is still dark, the only
      // protections are the admin JWT + the edge gate on the web host.
      const cfTeam = config.get('CF_ACCESS_TEAM_DOMAIN', { infer: true });
      const cfAud = config.get('CF_ACCESS_AUD', { infer: true });
      if (!cfTeam || !cfAud) {
        this.logger.warn(
          'Cloudflare Access origin verification is DARK (CF_ACCESS_TEAM_DOMAIN/CF_ACCESS_AUD unset) — admin API requests are not origin-asserted; rely on the admin JWT + the web-host edge gate. See docs/EXTERNAL_PREREQS.md §8.',
        );
      }
    } else {
      this.logger.warn(
        'Platform-admin identity DISABLED — set ADMIN_JWT_SECRET to enable admin login',
      );
    }
  }

  /** True only when the admin secret is configured. Guards every auth entry point. */
  isEnabled(): boolean {
    return this.accessSecret !== null;
  }

  private assertEnabled(): string {
    if (!this.accessSecret) {
      throw new ServiceUnavailableException(
        'Admin authentication is not configured on this deployment',
      );
    }
    return this.accessSecret;
  }

  // ─────────────────────────── login ───────────────────────────

  async login(
    email: string,
    password: string,
    ctx: AdminRequestContext = {},
  ): Promise<AdminLoginResult> {
    this.assertEnabled();
    const normalized = email.toLowerCase().trim();
    const admin = await this.admins.findOne({ where: { email: normalized } });

    // Uniform-cost path for a missing/inactive account so the response time
    // does not reveal which admin emails exist.
    if (!admin || !admin.isActive) {
      await bcrypt.compare(
        password,
        '$2b$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvali',
      );
      throw new UnauthorizedException('Invalid email or password');
    }

    if (admin.lockedUntil && admin.lockedUntil.getTime() > Date.now()) {
      throw new UnauthorizedException(
        'Account temporarily locked after repeated failures. Try again later.',
      );
    }

    const ok = await bcrypt.compare(password, admin.passwordHash);
    if (!ok) {
      await this.registerFailedLogin(admin);
      throw new UnauthorizedException('Invalid email or password');
    }

    // Clean password → clear any failure counter/lock.
    if (admin.failedLoginCount !== 0 || admin.lockedUntil !== null) {
      admin.failedLoginCount = 0;
      admin.lockedUntil = null;
      await this.admins.save(admin);
    }

    // TOTP gate: if armed, no tokens until the authenticator code is verified.
    if (admin.totpEnabled && admin.totpSecret) {
      return this.issueTotpChallenge(admin);
    }

    // No TOTP yet → issue a session, but it carries mustEnrollTotp=true so the
    // console forces enrollment before any other admin surface is reachable.
    return this.buildSession(admin, ctx);
  }

  private async registerFailedLogin(admin: AdminUser): Promise<void> {
    admin.failedLoginCount += 1;
    if (admin.failedLoginCount >= MAX_FAILED_LOGINS) {
      admin.lockedUntil = new Date(Date.now() + LOGIN_LOCK_MS);
      admin.failedLoginCount = 0;
      this.logger.warn('Admin ' + admin.id + ' locked after repeated failed logins');
    }
    await this.admins.save(admin);
  }

  private totpAttemptKey(adminId: string): string {
    return 'admintotpattempts:' + adminId;
  }

  /** Redis key marking a challenge `jti` SPENT. Keyed by jti so concurrent
   * challenges for one admin stay independent; carries the challenge TTL. */
  private totpChallengeUsedKey(jti: string): string {
    return 'admintotpchal:' + jti;
  }

  private issueTotpChallenge(admin: AdminUser): AdminTotpChallenge {
    const secret = this.assertEnabled();
    const ttlMs = parseExpiry(TOTP_CHALLENGE_TTL);
    // `jti` makes the challenge SINGLE-USE (consumed atomically in
    // `consumeTotpChallenge`). Without it the token is a stateless bearer
    // credential valid, unlimited times, for its whole TTL — one capture could
    // mint multiple admin sessions.
    const challengeToken = jwt.sign(
      {
        sub: admin.id,
        purpose: TOTP_CHALLENGE_PURPOSE,
        jti: crypto.randomBytes(16).toString('hex'),
      },
      secret,
      {
        algorithm: 'HS256',
        expiresIn: TOTP_CHALLENGE_TTL as jwt.SignOptions['expiresIn'],
      },
    );
    return {
      totpRequired: true,
      challengeToken,
      challengeExpiresAt: new Date(Date.now() + ttlMs).toISOString(),
    };
  }

  private async adminFromChallenge(
    challengeToken: string,
  ): Promise<{ admin: AdminUser; jti: string }> {
    const secret = this.assertEnabled();
    let adminId: string;
    let jti: string;
    try {
      const decoded = jwt.verify(challengeToken, secret) as {
        sub?: unknown;
        purpose?: unknown;
        jti?: unknown;
      };
      if (decoded.purpose !== TOTP_CHALLENGE_PURPOSE || typeof decoded.sub !== 'string') {
        throw new Error('bad challenge payload');
      }
      // A challenge minted before single-use shipped carries no jti. Reject it:
      // challenges live 5 minutes, so the only cost is that a login begun
      // seconds before deploy re-prompts, and accepting them would leave an
      // un-consumable token type.
      if (typeof decoded.jti !== 'string' || decoded.jti.length === 0) {
        throw new Error('challenge missing jti');
      }
      adminId = decoded.sub;
      jti = decoded.jti;
    } catch {
      throw new UnauthorizedException('Two-factor challenge is invalid or expired');
    }
    const admin = await this.admins.findOne({ where: { id: adminId } });
    if (!admin || !admin.isActive) {
      throw new UnauthorizedException('Admin account is inactive');
    }
    if (!admin.totpEnabled || !admin.totpSecret) {
      throw new UnauthorizedException('Two-factor is not active for this account');
    }
    return { admin, jti };
  }

  /**
   * Per-admin second-factor attempt budget. Fails CLOSED: a Redis error here is
   * an authorization decision we cannot make, so it 503s rather than waving the
   * attempt through. The challenge is unforgeable and requires the password to
   * reach here, so this cannot be used to lock a stranger out of their account.
   */
  private async enforceTotpAttemptBudget(adminId: string): Promise<void> {
    let attempts: number;
    try {
      const key = this.totpAttemptKey(adminId);
      // Atomic INCR + first-write EXPIRE — a death between two separate calls
      // could orphan a TTL-less counter and lock the admin out of login forever.
      const raw = await this.redis.eval(
        `local n = redis.call('INCR', KEYS[1])
         if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
         return n`,
        1,
        key,
        String(TOTP_ATTEMPT_WINDOW_SECONDS),
      );
      attempts = typeof raw === 'number' ? raw : Number(raw);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Redis error recording admin 2FA attempt for ' + adminId + ': ' + err.message,
        err.stack,
      );
      throw new ServiceUnavailableException(
        'Two-factor verification is temporarily unavailable. Please try again.',
      );
    }
    if (attempts > MAX_TOTP_ATTEMPTS) {
      this.logger.warn(
        'Admin ' + adminId + ' exceeded the 2FA attempt budget (' +
          String(attempts) + '/' + String(MAX_TOTP_ATTEMPTS) + ')',
      );
      throw new HttpException(
        'Too many two-factor attempts. Wait a few minutes and sign in again.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /** Spend a challenge exactly once via atomic `SET NX`. Fails CLOSED. */
  private async consumeTotpChallenge(jti: string, adminId: string): Promise<void> {
    let claimed: string | null;
    try {
      claimed = await this.redis.set(
        this.totpChallengeUsedKey(jti),
        adminId,
        'EX',
        TOTP_ATTEMPT_WINDOW_SECONDS,
        'NX',
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Redis error consuming admin 2FA challenge for ' + adminId + ': ' + err.message,
        err.stack,
      );
      throw new ServiceUnavailableException(
        'Two-factor verification is temporarily unavailable. Please try again.',
      );
    }
    if (claimed === null) {
      this.logger.warn('Replayed admin 2FA challenge rejected for ' + adminId);
      throw new UnauthorizedException('Two-factor challenge is invalid or expired');
    }
  }

  private async clearTotpAttempts(adminId: string): Promise<void> {
    try {
      await this.redis.del(this.totpAttemptKey(adminId));
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Redis error clearing admin 2FA attempts for ' + adminId + ': ' + err.message,
      );
    }
  }

  async completeTotpChallenge(
    challengeToken: string,
    code: string,
    ctx: AdminRequestContext = {},
  ): Promise<AdminSession> {
    const { admin, jti } = await this.adminFromChallenge(challengeToken);
    // Count BEFORE verifying, so a wrong code always costs budget.
    await this.enforceTotpAttemptBudget(admin.id);
    if (!verifyStoredTotp(this.secretCipher, admin.totpSecret as string, code)) {
      throw new UnauthorizedException('Incorrect authentication code');
    }
    // Spend the challenge once the factor is proven, BEFORE minting a session —
    // the loser of a concurrent replay gets no session.
    await this.consumeTotpChallenge(jti, admin.id);
    await this.clearTotpAttempts(admin.id);
    return this.buildSession(admin, ctx);
  }

  async completeTotpRecovery(
    challengeToken: string,
    recoveryCode: string,
    ctx: AdminRequestContext = {},
  ): Promise<AdminSession> {
    const { admin, jti } = await this.adminFromChallenge(challengeToken);
    await this.enforceTotpAttemptBudget(admin.id);
    const target = hashRecoveryCode(recoveryCode);
    // Fast-fail an invalid/typo'd code before the challenge is spent (racy read;
    // the atomic burn below is authoritative).
    const known = (admin.totpRecoveryCodes ?? []).some(
      (c) => c.hash === target && c.usedAt === null,
    );
    if (!known) {
      throw new UnauthorizedException('Recovery code is invalid or already used');
    }
    // Spend the challenge BEFORE burning a recovery code, so a code is never
    // burned without this request going on to issue a session.
    await this.consumeTotpChallenge(jti, admin.id);
    await this.clearTotpAttempts(admin.id);

    // Atomic single-code consume under a row lock: two concurrent recoveries
    // (from two DIFFERENT challenges) presenting the SAME code serialize here,
    // and the second sees `used_at` already set — closing the read-modify-write
    // lost update that let one code mint two sessions.
    const consumed = await this.admins.manager.transaction(async (tx) => {
      const locked = await tx.findOne(AdminUser, {
        where: { id: admin.id },
        lock: { mode: 'pessimistic_write' },
      });
      const codes = locked?.totpRecoveryCodes ?? [];
      const match = codes.find((c) => c.hash === target && c.usedAt === null);
      if (!locked || !match) return false;
      match.usedAt = new Date().toISOString();
      locked.totpRecoveryCodes = codes;
      await tx.save(AdminUser, locked);
      return true;
    });
    if (!consumed) {
      throw new UnauthorizedException('Recovery code is invalid or already used');
    }
    this.logger.warn('Admin recovery code consumed for ' + admin.id);
    return this.buildSession(admin, ctx);
  }

  // ─────────────────────────── refresh / logout ───────────────────────────

  async refresh(
    refreshToken: string,
    ctx: AdminRequestContext = {},
  ): Promise<AdminSession> {
    this.assertEnabled();
    const tokenHash = sha256(refreshToken);
    const record = await this.refreshRepo.findOne({
      where: { tokenHash },
      relations: { adminUser: true },
    });
    if (
      !record ||
      record.revokedAt !== null ||
      record.expiresAt.getTime() < Date.now()
    ) {
      if (record && record.revokedAt !== null) {
        await this.revokeAllForAdmin(record.adminUserId, 'reuse-detected');
        this.logger.warn(
          'Admin refresh token reuse detected for ' +
            record.adminUserId +
            '; revoked all sessions',
        );
      }
      throw new UnauthorizedException('Refresh token is invalid or expired');
    }
    const admin = record.adminUser;
    if (!admin.isActive) {
      throw new UnauthorizedException('Admin account is inactive');
    }
    record.revokedAt = new Date();
    await this.refreshRepo.save(record);
    return this.buildSession(admin, ctx, record);
  }

  async logout(refreshToken: string): Promise<void> {
    if (!this.isEnabled()) return;
    const tokenHash = sha256(refreshToken);
    await this.refreshRepo.update(
      { tokenHash, revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
  }

  async revokeAllForAdmin(adminUserId: string, reason: string): Promise<void> {
    await this.refreshRepo
      .createQueryBuilder()
      .update()
      .set({ revokedAt: new Date() })
      .where('admin_user_id = :adminUserId', { adminUserId })
      .andWhere('revoked_at IS NULL')
      .execute();
    this.logger.log(
      'Revoked all active admin refresh tokens for ' + adminUserId + ' (' + reason + ')',
    );
  }

  async pruneExpiredTokens(): Promise<number> {
    const result = await this.refreshRepo.delete({ expiresAt: LessThan(new Date()) });
    return result.affected ?? 0;
  }

  // ─────────────────────────── profile / TOTP enroll ───────────────────────────

  async getProfile(adminId: string): Promise<AdminAuthUser> {
    const admin = await this.requireAdmin(adminId);
    return this.toAdminAuthUser(admin);
  }

  async beginTotpEnrollment(adminId: string): Promise<AdminTotpEnrollment> {
    const admin = await this.requireAdmin(adminId);
    if (admin.totpEnabled) {
      throw new BadRequestException('Two-factor is already enabled');
    }
    const secret = generateTotpSecret();
    const { plain, hashes } = generateRecoveryCodes(10);
    // Seal BEFORE persisting — throws (503) when STREAM_SECRET_ENC_KEY is
    // unset rather than ever storing a new plaintext seed. The plaintext
    // feeds only the one-time otpauth:// QR response below.
    admin.totpSecret = sealTotpSecret(this.secretCipher, secret);
    admin.totpRecoveryCodes = hashes.map((hash) => ({ hash, usedAt: null }));
    await this.admins.save(admin);
    return {
      secret,
      otpauthUri: buildOtpauthUri({
        secretBase32: secret,
        accountEmail: admin.email,
        issuer: TOTP_ISSUER,
      }),
      recoveryCodes: plain,
    };
  }

  async activateTotp(
    adminId: string,
    code: string,
    ctx: AdminRequestContext = {},
  ): Promise<AdminSession> {
    const admin = await this.requireAdmin(adminId);
    if (admin.totpEnabled) {
      throw new BadRequestException('Two-factor is already enabled');
    }
    if (!admin.totpSecret) {
      throw new BadRequestException('Start enrollment before activating');
    }
    if (!verifyStoredTotp(this.secretCipher, admin.totpSecret, code)) {
      throw new UnauthorizedException('Incorrect authentication code');
    }
    admin.totpEnabled = true;
    await this.admins.save(admin);
    this.logger.log('Admin TOTP activated for ' + adminId);
    // The caller still holds the restricted pre-TOTP `enroll` token; re-mint a
    // FULL session now that TOTP is armed (also rotates a fresh refresh token)
    // so the console becomes reachable without a second password login.
    return this.buildSession(admin, ctx);
  }

  // ─────────────────────────── account management ───────────────────────────

  async listAccounts(): Promise<AdminAccountSummary[]> {
    const rows = await this.admins.find({ order: { createdAt: 'ASC' } });
    return rows.map((a) => this.toAccountSummary(a));
  }

  async createAccount(dto: CreateAdminAccountDto): Promise<AdminAccountSummary> {
    this.assertEnabled();
    const email = dto.email.toLowerCase().trim();
    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);
    try {
      const created = await this.admins.save(
        this.admins.create({
          email,
          passwordHash,
          displayName: dto.displayName.trim(),
          isActive: true,
          totpEnabled: false,
        }),
      );
      this.logger.log('Admin account created: ' + created.id + ' (' + email + ')');
      return this.toAccountSummary(created);
    } catch (error: unknown) {
      if (
        error instanceof QueryFailedError &&
        /duplicate|unique/i.test(error.message)
      ) {
        throw new ConflictException('An admin with this email already exists');
      }
      throw error;
    }
  }

  /**
   * Enable/disable an admin account. Refuses to disable the last active admin
   * (lockout prevention) or to disable yourself. Disabling revokes the
   * target's live sessions and bumps its token version immediately.
   */
  async setAccountActive(
    actorId: string,
    targetId: string,
    isActive: boolean,
  ): Promise<AdminAccountSummary> {
    this.assertEnabled();
    const target = await this.requireAdmin(targetId);
    if (!isActive) {
      if (target.id === actorId) {
        throw new ForbiddenException('You cannot disable your own admin account');
      }
      const activeCount = await this.admins.count({ where: { isActive: true } });
      if (activeCount <= 1) {
        throw new BadRequestException('Cannot disable the last active admin');
      }
    }
    if (target.isActive === isActive) {
      return this.toAccountSummary(target); // idempotent no-op
    }
    target.isActive = isActive;
    target.tokenVersion += 1; // invalidate live access tokens immediately
    await this.admins.save(target);
    if (!isActive) {
      await this.revokeAllForAdmin(target.id, 'account-disabled');
    }
    this.logger.log(
      'Admin account ' + target.id + (isActive ? ' enabled' : ' disabled') + ' by ' + actorId,
    );
    return this.toAccountSummary(target);
  }

  /**
   * Idempotent first-admin bootstrap, used only by the seed-admin script. A
   * no-op when ANY admin already exists, so re-running it is always safe.
   * Returns the created summary, or null when an admin already existed.
   */
  async bootstrapFirstAdmin(
    email: string,
    password: string,
    displayName: string,
  ): Promise<AdminAccountSummary | null> {
    const existing = await this.admins.count();
    if (existing > 0) {
      return null;
    }
    return this.createAccount({ email, password, displayName });
  }

  // ─────────────────────────── helpers ───────────────────────────

  private async requireAdmin(adminId: string): Promise<AdminUser> {
    const admin = await this.admins.findOne({ where: { id: adminId } });
    if (!admin) {
      throw new NotFoundException('Admin not found');
    }
    return admin;
  }

  private async buildSession(
    admin: AdminUser,
    ctx: AdminRequestContext,
    rotatedFrom?: AdminRefreshToken,
  ): Promise<AdminSession> {
    const secret = this.assertEnabled();
    const accessTtl = parseExpiry(this.accessExpiresIn);
    const accessTokenExpiresAt = new Date(Date.now() + accessTtl);
    const accessToken = jwt.sign(
      {
        sub: admin.id,
        email: admin.email,
        // Pre-TOTP admins get a RESTRICTED `enroll` token that the API accepts
        // only on the enroll/activate/profile routes (RequireActivatedTotpGuard
        // rejects it everywhere else); a `full` token is minted once TOTP is on.
        scope: admin.totpEnabled ? 'full' : 'enroll',
        tokenVersion: admin.tokenVersion ?? 0,
      },
      secret,
      {
        algorithm: 'HS256',
        audience: ADMIN_JWT_AUDIENCE,
        expiresIn: this.accessExpiresIn as jwt.SignOptions['expiresIn'],
      },
    );

    const rawRefresh = crypto.randomBytes(REFRESH_TOKEN_BYTES).toString('base64url');
    const refreshHash = sha256(rawRefresh);
    const refreshExpiresAt = new Date(Date.now() + this.refreshTtlMs);
    const saved = await this.refreshRepo.save(
      this.refreshRepo.create({
        adminUserId: admin.id,
        tokenHash: refreshHash,
        expiresAt: refreshExpiresAt,
        userAgent: ctx.userAgent ?? null,
        ipAddress: ctx.ipAddress ?? null,
      }),
    );
    if (rotatedFrom) {
      rotatedFrom.replacedById = saved.id;
      await this.refreshRepo.save(rotatedFrom);
    }

    // Stamp last login on every freshly-minted session (login + refresh).
    admin.lastLoginAt = new Date();
    await this.admins.save(admin);

    return {
      accessToken,
      refreshToken: rawRefresh,
      accessTokenExpiresAt: accessTokenExpiresAt.toISOString(),
      refreshTokenExpiresAt: refreshExpiresAt.toISOString(),
      admin: this.toAdminAuthUser(admin),
      mustEnrollTotp: !admin.totpEnabled,
    };
  }

  private toAdminAuthUser(admin: AdminUser): AdminAuthUser {
    return {
      id: admin.id,
      email: admin.email,
      displayName: admin.displayName,
      totpEnabled: admin.totpEnabled,
      isActive: admin.isActive,
      lastLoginAt: admin.lastLoginAt ? admin.lastLoginAt.toISOString() : null,
      createdAt: admin.createdAt.toISOString(),
    };
  }

  private toAccountSummary(admin: AdminUser): AdminAccountSummary {
    return {
      id: admin.id,
      email: admin.email,
      displayName: admin.displayName,
      isActive: admin.isActive,
      totpEnabled: admin.totpEnabled,
      lastLoginAt: admin.lastLoginAt ? admin.lastLoginAt.toISOString() : null,
      createdAt: admin.createdAt.toISOString(),
    };
  }
}
