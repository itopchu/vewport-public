import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Not, Repository } from 'typeorm';
import type { EnvConfig } from '../../config/app.config';
import { MailService } from '../../mail/mail.service';
import { RefreshToken } from './entities/refresh-token.entity';
import { LoginAlert } from './entities/login-alert.entity';
import {
  deviceIdentity,
  describeDevice,
  fingerprintFor,
} from './device-fingerprint';

/** Context captured from the HTTP request that produced the sign-in. */
export interface LoginAlertContext {
  ipAddress?: string;
  userAgent?: string;
}

/** The account owner. Only `id`, `email` and `firstName` are ever used. */
export interface LoginAlertUser {
  id: string;
  email: string;
  firstName?: string | null;
}

/**
 * Why the alert is firing. Affects the WORDING only — both reasons share one
 * rate-limit slot per (user, fingerprint), so a blocked-by-2FA attempt followed
 * by a successful sign-in from the same device emails once, not twice.
 */
export type LoginAlertReason = 'new-device' | 'blocked-by-2fa';

export interface LoginAlertOptions {
  /**
   * Id of the refresh-token row this very sign-in just created.
   *
   * The session row is persisted before this runs (its id becomes the access
   * token's `sid` claim), so the row carrying THIS request's user-agent and IP
   * is already in the table. Left in, it would make every new device look
   * already-known and the alert would never fire. Excluding it by primary key —
   * rather than by a timestamp cutoff — keeps the check deterministic no matter
   * how the fire-and-forget task is scheduled, and avoids depending on app/DB
   * clock agreement.
   *
   * Absent on the blocked-by-2FA path: that path mints no session row.
   */
  excludeRefreshTokenId?: string;

  /** Defaults to `'new-device'`. */
  reason?: LoginAlertReason;
}

/**
 * Re-alert cooldown for a device/network we have already warned about. A month
 * is long enough that a returning-but-rotating device stays quiet, short enough
 * that a genuinely suspicious sign-in months later is still reported.
 */
const ALERT_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;

/** Hard per-user burst cap. Bounds the blast radius of any detection bug. */
const MAX_ALERTS_PER_DAY = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Upper bound on distinct historical (user-agent, IP) pairs pulled in to build
 * the "known devices" set. Refresh-token rotation means one device produces
 * many rows, but they collapse to a single DISTINCT pair, so this is bounded by
 * real device diversity rather than session count.
 */
const MAX_KNOWN_PAIRS = 500;

const PG_UNIQUE_VIOLATION = '23505';

/**
 * Emails the account owner when a sign-in arrives from a device/network we have
 * never seen on that account.
 *
 * Non-goals, deliberately:
 *  - This is NOT an access-control check. It never blocks, delays, or fails a
 *    sign-in. Every path here is best-effort and swallows its own errors.
 *  - It never geolocates. See `notifyIfUnrecognised` for the privacy note.
 */
@Injectable()
export class LoginAlertService {
  private readonly logger = new Logger(LoginAlertService.name);
  private readonly appUrl: string;

  constructor(
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly mail: MailService,
    @InjectRepository(RefreshToken)
    private readonly refreshRepo: Repository<RefreshToken>,
    @InjectRepository(LoginAlert)
    private readonly alertRepo: Repository<LoginAlert>,
  ) {
    this.appUrl = this.config.get('APP_URL', { infer: true });
  }

  /**
   * Fire-and-forget entry point. Returns immediately; the caller (the sign-in
   * path) never awaits the result, so neither the novelty queries nor the SMTP
   * round-trip are on the login critical path. Any failure — DB down, mail
   * transport throwing, malformed context — is logged and dropped.
   *
   * Deliberately NOT `async`: it must be impossible for a caller to accidentally
   * `await` this into the request path.
   */
  scheduleAlert(
    user: LoginAlertUser,
    ctx: LoginAlertContext,
    options: LoginAlertOptions = {},
  ): void {
    void this.notifyIfUnrecognised(user, ctx, options).catch((error: unknown) => {
      const err = error instanceof Error ? error : new Error(String(error));
      // Swallowed on purpose: a missed alert must never surface as a failed
      // sign-in. Logged with the stack so the outage is still visible in ops.
      this.logger.error(
        `New-device alert failed for user ${user.id}: ${err.message}`,
        err.stack,
      );
    });
  }

  /**
   * The real work. Exposed (not private) so tests can await a deterministic
   * result instead of racing the fire-and-forget wrapper.
   *
   * PRIVACY — no third party is contacted. There is no IP-geolocation lookup
   * here and no geo-IP database dependency: doing either would mean either
   * shipping the user's address to an external service (which the owner has
   * forbidden) or carrying a licensed dataset. The email therefore reports the
   * IP address verbatim and lets the reader judge it. Nothing about the user
   * leaves this system except the alert email itself, sent to the address
   * already on the account.
   */
  async notifyIfUnrecognised(
    user: LoginAlertUser,
    ctx: LoginAlertContext,
    options: LoginAlertOptions = {},
  ): Promise<void> {
    const reason: LoginAlertReason = options.reason ?? 'new-device';
    const fingerprint = fingerprintFor(ctx.userAgent, ctx.ipAddress);

    const knownPairs = await this.loadKnownPairs(
      user.id,
      options.excludeRefreshTokenId,
    );

    if (knownPairs.length === 0) {
      // Nothing ACTIVE to compare against. Two very different situations hide
      // behind that, and conflating them is what silences the alert exactly
      // when it matters most:
      //
      //  - the account has never held a session → genuine first sign-in. There
      //    is no baseline, and alerting would email every brand-new user about
      //    their own first login. Stay quiet; this sign-in becomes the baseline.
      //  - the account HAS held sessions, but every one is now revoked (the
      //    user signed them all out) → a cleaned-out account. A sign-in into
      //    that is the takeover case. Treat it as unrecognised and alert.
      const hadAnySession = await this.hasAnySession(
        user.id,
        options.excludeRefreshTokenId,
      );
      if (!hadAnySession) {
        this.logger.log(
          `Skipping ${reason} alert for user ${user.id}: no prior session to compare against`,
        );
        return;
      }
      this.logger.warn(
        `User ${user.id} has prior sessions but none active — treating this sign-in as unrecognised`,
      );
    }

    const known = new Set(
      knownPairs.map((pair) => fingerprintFor(pair.userAgent, pair.ipAddress)),
    );
    if (known.has(fingerprint)) return;

    const claimed = await this.claimAlertSlot(user.id, fingerprint);
    if (!claimed) return;

    const identity = deviceIdentity(ctx.userAgent, ctx.ipAddress);
    await this.mail.sendNewDeviceLoginAlert(user.email, {
      firstName: user.firstName ?? null,
      deviceDescription: describeDevice(identity),
      ipAddress: ctx.ipAddress ?? null,
      signedInAt: new Date(),
      securityUrl: `${this.appUrl.replace(/\/$/, '')}/settings/security`,
      blockedBySecondFactor: reason === 'blocked-by-2fa',
    });

    this.logger.warn(
      `Sign-in alert (${reason}) sent to user ${user.id} (fingerprint ${fingerprint.slice(0, 12)}…)`,
    );
  }

  /**
   * Distinct (user-agent, IP) pairs on the account's ACTIVE session rows.
   * Revoked rows are deliberately excluded: a device the user swept out of the
   * session list has been explicitly dis-trusted, and treating it as "known"
   * would silence the alert for exactly the sign-in the sweep was meant to
   * catch. (`hasAnySession` is what still sees the revoked rows, so a
   * cleaned-out account is distinguishable from a brand-new one.) Fingerprints
   * are derived here rather than stored, so the coarsening rules can be tuned
   * without a backfill and without adding a column to a hot table.
   */
  private async loadKnownPairs(
    userId: string,
    excludeRefreshTokenId?: string,
  ): Promise<Array<{ userAgent: string | null; ipAddress: string | null }>> {
    // Raw select → snake_case column names (repo TypeORM convention).
    const qb = this.refreshRepo
      .createQueryBuilder('rt')
      .select('rt.user_agent', 'userAgent')
      .addSelect('rt.ip_address', 'ipAddress')
      .where('rt.user_id = :userId', { userId })
      .andWhere('rt.revoked_at IS NULL')
      .distinct(true)
      .limit(MAX_KNOWN_PAIRS);

    if (excludeRefreshTokenId !== undefined) {
      qb.andWhere('rt.id != :excludeRefreshTokenId', { excludeRefreshTokenId });
    }

    return qb.getRawMany<{ userAgent: string | null; ipAddress: string | null }>();
  }

  /**
   * Whether the account has EVER minted a session — live, rotated, or revoked —
   * other than the row this very sign-in created. `loadKnownPairs` deliberately
   * sees only active rows, so on an empty result it alone cannot tell a
   * brand-new account (no baseline — stay quiet) from a cleaned-out one (every
   * session revoked — the takeover case, alert).
   */
  private async hasAnySession(
    userId: string,
    excludeRefreshTokenId?: string,
  ): Promise<boolean> {
    const total = await this.refreshRepo.count({
      where:
        excludeRefreshTokenId !== undefined
          ? { userId, id: Not(excludeRefreshTokenId) }
          : { userId },
    });
    return total > 0;
  }

  /**
   * Reserve the right to send one alert for this (user, fingerprint).
   * Returns false when the cooldown is still running, the daily burst cap is
   * hit, or a concurrent sign-in from the same new device won the race.
   *
   * The row is written BEFORE the email is dispatched: if the send then fails,
   * we have suppressed one alert rather than opened a window in which a retry
   * storm could mail the user repeatedly.
   */
  private async claimAlertSlot(
    userId: string,
    fingerprint: string,
  ): Promise<boolean> {
    const now = new Date();

    const existing = await this.alertRepo.findOne({
      where: { userId, fingerprint },
    });
    if (existing && now.getTime() - existing.lastSentAt.getTime() < ALERT_COOLDOWN_MS) {
      return false;
    }

    const recentCount = await this.alertRepo
      .createQueryBuilder('la')
      .where('la.user_id = :userId', { userId })
      .andWhere('la.last_sent_at > :since', { since: new Date(now.getTime() - DAY_MS) })
      .getCount();
    if (recentCount >= MAX_ALERTS_PER_DAY) {
      this.logger.warn(
        `Suppressing new-device alert for user ${userId}: daily cap of ${MAX_ALERTS_PER_DAY} reached`,
      );
      return false;
    }

    if (existing) {
      existing.lastSentAt = now;
      await this.alertRepo.save(existing);
      return true;
    }

    try {
      await this.alertRepo.insert({ userId, fingerprint, lastSentAt: now });
      return true;
    } catch (error: unknown) {
      if (isUniqueViolation(error)) {
        // A concurrent sign-in from the same new device already claimed it.
        return false;
      }
      throw error;
    }
  }
}

/** Narrow an unknown driver error to a Postgres unique-constraint violation. */
function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return code === PG_UNIQUE_VIOLATION;
}
