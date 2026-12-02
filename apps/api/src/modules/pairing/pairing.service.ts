import * as crypto from 'crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../../redis/redis.constants';
import type { EnvConfig } from '../../config/app.config';
import {
  generatePairingCode,
  hashToken,
  normalizePairingCode,
} from '../../common/tokens/screen-token.util';
import type { PairResponseDto } from '../player-api/dto/pair-response.dto';

/**
 * What a pairing code binds a device to. Video-wall "full fork" Phase 3: a code
 * can now claim a wall TILE (`video_wall_tiles` row) as well as a SCREEN. Carried
 * in the Redis payload exactly like {@link PairingPayload.issuedByUserId} was —
 * absent on legacy in-flight codes, which therefore read back as `'screen'`.
 */
export type PairingTargetKind = 'screen' | 'tile';

interface PairingPayload {
  /**
   * Id of the pairing TARGET. For a `kind:'screen'` code this is the screen id;
   * for a `kind:'tile'` code it is the `video_wall_tiles.id`. The field keeps its
   * historical name so legacy in-flight payloads (which have no `kind`) parse
   * unchanged and still resolve as a screen.
   */
  screenId: string;
  organizationId: string;
  issuedAt: string;
  // Phase 4b: the user who issued this pairing code. Persisted in
  // the Redis payload so the player-api `pair()` endpoint (which has
  // no logged-in user context — the call comes from an unpaired
  // device) can stamp `screens.created_by_user_id` to claim the
  // screen for that user. Optional only for legacy in-flight codes
  // issued before this migration landed; new issue() calls always
  // populate it.
  issuedByUserId?: string;
  /**
   * Video-wall full fork Phase 3: the kind of target this code claims. Absent on
   * legacy codes (and all screen codes issued before the fork) ⇒ treated as
   * `'screen'` by {@link consume}, so the screen flow is byte-for-byte unchanged.
   */
  kind?: PairingTargetKind;
}

export interface PairingIssueResult {
  code: string;
  expiresAt: Date;
}

export interface PairingConsumeResult {
  /** Id of the pairing target (a screen id, or a tile id when `kind:'tile'`). */
  screenId: string;
  organizationId: string;
  /** Phase 4b: user who issued the code, or null for legacy codes. */
  issuedByUserId: string | null;
  /**
   * Video-wall full fork Phase 3: whether this code claims a screen or a wall
   * tile. Legacy codes (no `kind` in the payload) resolve to `'screen'`.
   */
  kind: PairingTargetKind;
}

/**
 * Issue-side result of the device-initiated pairing flow (Issue 2). The
 * unpaired player displays {@link code} (big + QR) and persists
 * {@link deviceId} so it can poll for its claim.
 */
export interface DeviceCodeIssueResult {
  code: string;
  deviceId: string;
  expiresAt: Date;
}

/** Result of consuming a device pairing code: the opaque device handle. */
export interface DeviceCodeConsumeResult {
  deviceId: string;
}

/**
 * Device-auth sign-in (choose-on-TV, RFC 8628 shape). There is ONE code on a
 * waiting display — the device pairing code. A signed-in operator can enter
 * that SAME code at `/activate`; approval consumes it (single-use, so the
 * dashboard-scan path can no longer claim it), pins the org+user, and stages
 * a short-lived, single-purpose DEVICE-CLAIM SESSION under the deviceId. The
 * TV's EXISTING pairing-status poll delivers it exactly once and switches to
 * the on-TV screen picker. The session can ONLY list unpaired screens and
 * complete one bind — it is never a user JWT, and it is revoked the moment a
 * bind succeeds.
 */
export interface DeviceAuthApproveResult {
  deviceId: string;
}

/** Staged picker hand-off the TV's pairing-status poll collects once. */
export interface DeviceAuthClaim {
  sessionToken: string;
  organizationName: string;
}

/** Resolved identity of a live device-claim session (Bearer on the TV). */
export interface DeviceAuthSession {
  deviceId: string;
  organizationId: string;
  userId: string;
  organizationName: string;
}

/**
 * Outcome of recording a failed bind/exchange attempt against a code
 * (pairing-redesign P1.5). `attempts` is the running total of failed attempts
 * on this code; `overCap` is true once the configured per-code budget is
 * exhausted, signalling the caller to invalidate the live code and reject 429.
 */
export interface PairingAttemptResult {
  attempts: number;
  overCap: boolean;
}

@Injectable()
export class PairingService {
  private readonly logger = new Logger(PairingService.name);
  /**
   * On-screen code lifetime (seconds), read from config (P1.4). Applies to
   * both pairing flows and the device-claim/-phrase stash so a freshly-bound
   * device never loses its token before it polls. Was a fixed 600s.
   */
  private readonly ttlSeconds: number;
  /** Global per-code failed-attempt budget (P1.5). */
  private readonly maxCodeAttempts: number;
  private readonly maxIssueAttempts = 5;

  /**
   * Lifetime of an APPROVED device-claim session (TV sign-in). Long enough to
   * browse the on-TV screen list and complete one bind, short enough that an
   * abandoned approved session on a public display self-retires. Fixed, not
   * env-driven: it bounds a narrow-scope credential, not an operator lever.
   */
  private readonly deviceAuthSessionTtlSeconds = 600;

  /**
   * Platform-wide ceiling on FAILED pairing exchanges per minute, and the
   * window it counts over.
   *
   * Why a second, IP-independent counter when {@link maxCodeAttempts} already
   * exists: that budget is keyed on the hash of the SUBMITTED code, so it only
   * accumulates when the same code is tried repeatedly. An attacker walking the
   * code space — never repeating a guess — never lands twice in the same bucket
   * and never accumulates a count at all. Combined with a rate limiter that can
   * be keyed per source, distributed guessing had no global bound. This is that
   * bound, and it holds regardless of tracker key or source address.
   *
   * Sized so it cannot fire on organic traffic (real failures are typos, and
   * this is summed across ALL tenants) while still making the 30^6 space
   * unreachable: at the default ceiling, walking it would take centuries.
   * Env-tunable because, unlike a per-code budget, a platform-wide cap is a
   * lever an operator may need to raise during an incident without a deploy.
   */
  private readonly maxGlobalFailuresPerWindow: number;
  private readonly globalFailureWindowSeconds = 60;

  /**
   * Per-screen disconnect-PIN attempt budget (P2.4). A device authenticated for
   * exactly one screen may try the disconnect PIN at most this many times per
   * {@link disconnectPinWindowSeconds} window before further attempts are
   * rejected (429) — closing brute-force of a short numeric PIN. Conservative
   * fixed defaults (not env-driven): 5 attempts / 60s.
   */
  private readonly maxDisconnectPinAttempts = 5;
  private readonly disconnectPinWindowSeconds = 60;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    config: ConfigService<EnvConfig, true>,
  ) {
    this.ttlSeconds = config.get('PAIRING_CODE_TTL_SECONDS', { infer: true });
    this.maxCodeAttempts = config.get('PAIRING_CODE_MAX_ATTEMPTS', {
      infer: true,
    });
    this.maxGlobalFailuresPerWindow = config.get(
      'PAIRING_GLOBAL_MAX_FAILURES_PER_MINUTE',
      { infer: true },
    );
  }

  private key(codeHash: string): string {
    return 'pair:' + codeHash;
  }

  /**
   * Redis key for the GLOBAL per-code failed-attempt counter (P1.5). Keyed by
   * the hash of the SUBMITTED code so the budget is shared across every IP that
   * tries the same public code — a publicly-readable on-screen code can be
   * brute-poll-claimed from many addresses, defeating the per-IP throttle.
   * Covers BOTH the legacy `pair:` and device `devcode:` namespaces (a code is
   * either-or, the hash spaces don't collide in practice and a shared budget is
   * the safe, conservative choice).
   */
  private attemptKey(codeHash: string): string {
    return 'pairattempts:' + codeHash;
  }

  /**
   * Redis key for a device-initiated pairing CODE (Issue 2). Disjoint from
   * the legacy `pair:` namespace so the two flows never collide: the device
   * flow keys by the hash of the normalized code → { deviceId, requestedAt }.
   */
  private deviceCodeKey(codeHash: string): string {
    return 'devcode:' + codeHash;
  }

  /**
   * Redis key for a device-initiated pairing CLAIM (Issue 2). Keyed by the
   * opaque deviceId → the PairResponseDto the dashboard stashed at bind time.
   * One-shot: fetched with getdel so the token can never be replayed.
   */
  private deviceClaimKey(deviceId: string): string {
    return 'devclaim:' + deviceId;
  }

  /**
   * Redis key for a mutual-confirmation verification PHRASE (P2.1). Keyed by the
   * opaque deviceId → the human phrase (e.g. PURPLE-TIGER-42). Disjoint from the
   * claim namespace: the phrase is stashed at phase 1 (code consumed, NO token
   * yet) and PEEKED on every pairing-status poll until phase 2; the token bundle
   * lands in `devclaim:` only at confirm. The phrase carries the code TTL so an
   * abandoned confirmation self-cleans (no unbounded Redis) and the device falls
   * back to re-requesting a fresh code.
   */
  private devicePhraseKey(deviceId: string): string {
    return 'devphrase:' + deviceId;
  }

  /**
   * Device-auth (choose-on-TV) namespaces — two keys per flow, both keyed off
   * the SAME deviceId the pairing code resolves to (no second code namespace):
   *  - `devauthclaim:<deviceId>` → { sessionToken, organizationName } staged
   *    at approve, delivered ONCE (getdel) by the pairing-status poll;
   *  - `devauthsess:<hash(sessionToken)>` → the session identity the TV's
   *    Bearer resolves to (list screens + one bind), short fixed TTL.
   */
  private deviceAuthClaimKey(deviceId: string): string {
    return 'devauthclaim:' + deviceId;
  }

  private deviceAuthSessionKey(tokenHash: string): string {
    return 'devauthsess:' + tokenHash;
  }

  /**
   * Redis key for the per-screen disconnect-PIN attempt counter (P2.4). Keyed by
   * the screen id (NOT the IP) so the budget holds across every source that
   * targets the same screen's disconnect endpoint, and self-cleans via the
   * window TTL.
   */
  private disconnectPinAttemptKey(screenId: string): string {
    return 'disconnectpin:' + screenId;
  }

  /**
   * Redis key for the PLATFORM-WIDE failed-exchange counter. Keyed by a fixed
   * window bucket (not by code, screen, org, or IP) so every failed pairing on
   * the deployment lands in ONE counter — that is the whole point: it is the
   * only bound that survives an attacker who never repeats a guess and never
   * reuses a source address. The bucket index rolls the window forward and the
   * TTL retires old buckets, so the counter self-cleans.
   */
  private globalFailureKey(nowMs: number): string {
    const bucket = Math.floor(nowMs / (this.globalFailureWindowSeconds * 1000));
    return 'pairfail:global:' + String(bucket);
  }

  /**
   * Issue a fresh pairing code bound to a screen. Old pairing codes expire
   * naturally via TTL; explicit revocation is not implemented since Redis has
   * no secondary index on screenId and the short rotating TTL
   * (PAIRING_CODE_TTL_SECONDS, P1.4) is short enough.
   */
  async issue(
    screenId: string,
    organizationId: string,
    issuedByUserId?: string,
    // Video-wall full fork Phase 3: defaults to 'screen' so every existing
    // screen caller is unchanged. A wall-tile code passes 'tile' and `screenId`
    // carries the tile id.
    kind: PairingTargetKind = 'screen',
  ): Promise<PairingIssueResult> {
    const payload: PairingPayload = {
      screenId,
      organizationId,
      issuedAt: new Date().toISOString(),
      issuedByUserId,
      kind,
    };
    const serialized = JSON.stringify(payload);

    for (let attempt = 0; attempt < this.maxIssueAttempts; attempt += 1) {
      const code = generatePairingCode();
      const normalized = normalizePairingCode(code);
      const codeHash = hashToken(normalized);
      try {
        const result = await this.redis.set(
          this.key(codeHash),
          serialized,
          'EX',
          this.ttlSeconds,
          'NX',
        );
        if (result === 'OK') {
          this.logger.log(
            'Issued pairing code for screen ' + screenId + ' in org ' + organizationId,
          );
          return {
            code,
            expiresAt: new Date(Date.now() + this.ttlSeconds * 1000),
          };
        }
        this.logger.warn(
          'Pairing code collision on attempt ' +
            String(attempt + 1) +
            ' for screen ' +
            screenId,
        );
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'Redis error issuing pairing code for screen ' + screenId + ': ' + err.message,
          err.stack,
        );
        throw err;
      }
    }

    throw new Error(
      'Failed to issue unique pairing code for screen ' +
        screenId +
        ' after ' +
        String(this.maxIssueAttempts) +
        ' attempts',
    );
  }

  /**
   * Atomically consume a pairing code (single use). Returns null if the code
   * does not exist or has already expired / been consumed.
   */
  async consume(code: string): Promise<PairingConsumeResult | null> {
    const normalized = normalizePairingCode(code);
    const codeHash = hashToken(normalized);
    try {
      const raw = await this.redis.getdel(this.key(codeHash));
      if (!raw) {
        return null;
      }
      const parsed = JSON.parse(raw) as PairingPayload;
      if (
        typeof parsed.screenId !== 'string' ||
        typeof parsed.organizationId !== 'string'
      ) {
        this.logger.error('Corrupt pairing payload discarded: ' + raw);
        return null;
      }
      // Video-wall full fork Phase 3: a missing/unknown `kind` means a legacy or
      // screen code — never silently treat a corrupt value as a tile.
      const kind: PairingTargetKind = parsed.kind === 'tile' ? 'tile' : 'screen';
      this.logger.log(
        'Consumed ' + kind + ' pairing code for target ' + parsed.screenId,
      );
      return {
        screenId: parsed.screenId,
        organizationId: parsed.organizationId,
        issuedByUserId: parsed.issuedByUserId ?? null,
        kind,
      };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Redis error consuming pairing code: ' + err.message,
        err.stack,
      );
      throw err;
    }
  }

  // ===========================================================================
  // Issue 2 — device-initiated pairing (ADD-FIRST, THEN SCAN)
  //
  // An unpaired player asks for a code+deviceId, displays the code (big + QR),
  // and polls for its claim. The operator scans/types the code in the
  // dashboard, which binds an already-created screen to the deviceId. These
  // methods use the disjoint `devcode:` / `devclaim:` namespaces — the legacy
  // `pair:` flow (issue/consume above) is completely untouched.
  // ===========================================================================

  /**
   * Issue a fresh device pairing code bound to a freshly-minted, opaque
   * deviceId. The code maps (by hash) → { deviceId }; the deviceId is a random
   * UUID, NOT derived from the code, so it is unguessable. Collision-retry on
   * SET NX, mirroring {@link issue}.
   */
  async issueDeviceCode(): Promise<DeviceCodeIssueResult> {
    const deviceId = crypto.randomUUID();
    const payload = JSON.stringify({
      deviceId,
      requestedAt: new Date().toISOString(),
    });

    for (let attempt = 0; attempt < this.maxIssueAttempts; attempt += 1) {
      const code = generatePairingCode();
      const normalized = normalizePairingCode(code);
      const codeHash = hashToken(normalized);
      try {
        const result = await this.redis.set(
          this.deviceCodeKey(codeHash),
          payload,
          'EX',
          this.ttlSeconds,
          'NX',
        );
        if (result === 'OK') {
          this.logger.log(
            'Issued device pairing code for device ' + deviceId,
          );
          return {
            code,
            deviceId,
            expiresAt: new Date(Date.now() + this.ttlSeconds * 1000),
          };
        }
        this.logger.warn(
          'Device pairing code collision on attempt ' +
            String(attempt + 1) +
            ' for device ' +
            deviceId,
        );
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'Redis error issuing device pairing code for device ' +
            deviceId +
            ': ' +
            err.message,
          err.stack,
        );
        throw err;
      }
    }

    throw new Error(
      'Failed to issue unique device pairing code after ' +
        String(this.maxIssueAttempts) +
        ' attempts',
    );
  }

  /**
   * Atomically consume a device pairing code (single use). Returns the
   * deviceId the operator's scan resolves to, or null if the code does not
   * exist / has expired / was already consumed. Normalizes the code the same
   * way as {@link consume}.
   */
  async consumeDeviceCode(code: string): Promise<DeviceCodeConsumeResult | null> {
    const normalized = normalizePairingCode(code);
    const codeHash = hashToken(normalized);
    try {
      const raw = await this.redis.getdel(this.deviceCodeKey(codeHash));
      if (!raw) {
        return null;
      }
      const parsed = JSON.parse(raw) as { deviceId?: unknown };
      if (typeof parsed.deviceId !== 'string') {
        this.logger.error('Corrupt device-code payload discarded: ' + raw);
        return null;
      }
      this.logger.log('Consumed device pairing code for device ' + parsed.deviceId);
      return { deviceId: parsed.deviceId };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Redis error consuming device pairing code: ' + err.message,
        err.stack,
      );
      throw err;
    }
  }

  // ===========================================================================
  // Device-auth sign-in (choose-on-TV) — a signed-in operator enters the SAME
  // device pairing code the waiting display shows at /activate; approval
  // consumes it and stages a short-lived DEVICE-CLAIM session under the
  // deviceId, which the EXISTING pairing-status poll delivers exactly once.
  // The approve side shares the P1.5 per-code + global failure budgets
  // (recordFailedAttempt / recordGlobalFailure are keyed by submitted-code
  // hash / window, so they are flow-agnostic), and invalidateCode() already
  // burns a live `devcode:` on over-cap.
  // ===========================================================================

  /**
   * Approve a choose-on-TV request from the authenticated dashboard. Consumes
   * the DEVICE pairing code (single-use getdel — the dashboard-scan path can
   * no longer claim it), pins the approver's org + user, and mints the
   * device-claim session token — stored hashed for the TV's Bearer lookups,
   * and staged raw under the deviceId for EXACTLY ONE pairing-status
   * delivery. Returns null when the code is unknown / expired / already
   * consumed (the caller records the failed attempt against the shared
   * budgets).
   */
  async approveDeviceAuth(
    userCode: string,
    organizationId: string,
    userId: string,
    organizationName: string,
  ): Promise<DeviceAuthApproveResult | null> {
    const consumed = await this.consumeDeviceCode(userCode);
    if (!consumed) {
      return null;
    }
    const deviceId = consumed.deviceId;
    try {
      const sessionToken = crypto.randomBytes(32).toString('hex');
      const sessionTokenHash = hashToken(sessionToken);
      const session: DeviceAuthSession = {
        deviceId,
        organizationId,
        userId,
        organizationName,
      };
      const claim: DeviceAuthClaim = { sessionToken, organizationName };
      await this.redis
        .multi()
        .set(
          this.deviceAuthClaimKey(deviceId),
          JSON.stringify(claim),
          'EX',
          this.deviceAuthSessionTtlSeconds,
        )
        .set(
          this.deviceAuthSessionKey(sessionTokenHash),
          JSON.stringify(session),
          'EX',
          this.deviceAuthSessionTtlSeconds,
        )
        .exec();
      this.logger.log(
        'event=device_auth_approved device_id=' +
          deviceId +
          ' org_id=' +
          organizationId +
          ' actor_user_id=' +
          userId,
      );
      return { deviceId };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Redis error approving device-auth: ' + err.message,
        err.stack,
      );
      throw err;
    }
  }

  /**
   * One-shot fetch of a device's staged choose-on-TV hand-off, collected by
   * the pairing-status poll. getdel so the session token is delivered exactly
   * once; null while nothing is staged.
   */
  async fetchDeviceAuthClaim(deviceId: string): Promise<DeviceAuthClaim | null> {
    try {
      const raw = await this.redis.getdel(this.deviceAuthClaimKey(deviceId));
      if (!raw) {
        return null;
      }
      const parsed = JSON.parse(raw) as Partial<DeviceAuthClaim>;
      if (typeof parsed.sessionToken !== 'string') {
        this.logger.error('Corrupt device-auth claim discarded');
        return null;
      }
      this.logger.log('Device-auth session delivered for device ' + deviceId);
      return {
        sessionToken: parsed.sessionToken,
        organizationName:
          typeof parsed.organizationName === 'string'
            ? parsed.organizationName
            : '',
      };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Redis error fetching device-auth claim for ' +
          deviceId +
          ': ' +
          err.message,
        err.stack,
      );
      throw err;
    }
  }

  /**
   * Resolve a device-claim session from the TV's Bearer token. Plain GET (not
   * getdel) — the session serves the screens list AND the bind. Returns null
   * for unknown / expired / revoked tokens.
   */
  async resolveDeviceAuthSession(
    sessionToken: string,
  ): Promise<DeviceAuthSession | null> {
    try {
      const raw = await this.redis.get(
        this.deviceAuthSessionKey(hashToken(sessionToken)),
      );
      if (!raw) {
        return null;
      }
      const parsed = JSON.parse(raw) as Partial<DeviceAuthSession>;
      if (
        typeof parsed.deviceId !== 'string' ||
        typeof parsed.organizationId !== 'string' ||
        typeof parsed.userId !== 'string'
      ) {
        this.logger.error('Corrupt device-auth session discarded');
        return null;
      }
      return {
        deviceId: parsed.deviceId,
        organizationId: parsed.organizationId,
        userId: parsed.userId,
        organizationName:
          typeof parsed.organizationName === 'string'
            ? parsed.organizationName
            : '',
      };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Redis error resolving device-auth session: ' + err.message,
        err.stack,
      );
      throw err;
    }
  }

  /**
   * Revoke a device-claim session (called the moment a bind succeeds, and by
   * the TV's explicit cancel). Best-effort: the short TTL is the backstop.
   */
  async revokeDeviceAuthSession(
    sessionToken: string,
    deviceId: string,
  ): Promise<void> {
    try {
      await this.redis.del(
        this.deviceAuthSessionKey(hashToken(sessionToken)),
        this.deviceAuthClaimKey(deviceId),
      );
      this.logger.log('Revoked device-auth session for device ' + deviceId);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Redis error revoking device-auth session for device ' +
          deviceId +
          ': ' +
          err.message,
      );
    }
  }

  // ===========================================================================
  // P1.5 — global per-code attempt budget
  //
  // A successful single-use consume() / consumeDeviceCode() already removes the
  // code (getdel), so these methods are only ever hit on the FAILED path. The
  // counter is keyed by the submitted code's hash (NOT by IP), so the budget is
  // shared across every source that tries the same publicly-visible code — that
  // is what closes the multi-IP brute-poll hole the per-IP throttle cannot.
  // The EXPIRE equals the code TTL so the key self-cleans (no unbounded Redis
  // growth) and a fresh code minted after expiry starts from a clean budget.
  // ===========================================================================

  /**
   * Record one FAILED bind/exchange attempt against a code and report whether
   * the global per-code budget is now exhausted. INCR is atomic; the EXPIRE is
   * (re)set to the code TTL on every call so the counter never outlives the
   * window it guards. Never throws — a counter hiccup must not turn a benign
   * failed attempt into a 500; on a Redis error it logs and returns a
   * not-over-cap result so the original (e.g. 400 invalid-code) error stands.
   */
  async recordFailedAttempt(code: string): Promise<PairingAttemptResult> {
    try {
      // Normalization can throw on a malformed code; keep it INSIDE the catch so
      // a budget operation never turns into a 400 (the caller already raised the
      // real error — `consume()` validates format before we get here).
      const codeHash = hashToken(normalizePairingCode(code));
      const attemptKey = this.attemptKey(codeHash);
      const attempts = await this.redis.incr(attemptKey);
      // Always (re)assert the TTL: INCR on a missing key creates it with no
      // expiry, so without this the counter would leak forever.
      await this.redis.expire(attemptKey, this.ttlSeconds);
      const overCap = attempts > this.maxCodeAttempts;
      if (overCap) {
        this.logger.warn(
          'Pairing code exceeded its attempt budget (' +
            String(attempts) +
            '/' +
            String(this.maxCodeAttempts) +
            ') — invalidating code',
        );
      }
      return { attempts, overCap };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Redis error recording pairing attempt: ' + err.message,
        err.stack,
      );
      // Fail open on the COUNTER only — the caller's underlying failure (bad
      // code) is unaffected; we simply can't trip the cap this time.
      return { attempts: 0, overCap: false };
    }
  }

  /**
   * Record one FAILED pairing exchange against the PLATFORM-WIDE budget and
   * report whether that ceiling is now exhausted.
   *
   * This is the bound that {@link recordFailedAttempt} cannot provide. That one
   * keys on the hash of the submitted code, so an attacker walking the code
   * space never lands in the same bucket twice and never accumulates a count;
   * and a per-source rate limit is, by construction, per source. Only a counter
   * that ignores BOTH the code and the address bounds distributed guessing.
   *
   * Deliberate fail-OPEN on a Redis error, unlike the 2FA budget in
   * `AuthService`: the ceiling is a coarse anti-abuse backstop layered on top of
   * the per-code budget and the throttle, and a counter hiccup must not take
   * pairing offline platform-wide — the availability cost of failing shut here
   * is paid by every tenant at once, while the security value is redundant with
   * two controls that remain armed.
   */
  async recordGlobalFailure(): Promise<PairingAttemptResult> {
    try {
      const key = this.globalFailureKey(Date.now());
      const attempts = await this.redis.incr(key);
      if (attempts === 1) {
        // INCR on a missing key creates it with no expiry. Two windows of TTL so
        // a bucket is still readable while the clock straddles the boundary, and
        // still self-retires.
        await this.redis.expire(key, this.globalFailureWindowSeconds * 2);
      }
      const overCap = attempts > this.maxGlobalFailuresPerWindow;
      if (overCap) {
        this.logger.error(
          'PLATFORM-WIDE pairing failure ceiling exceeded (' +
            String(attempts) +
            '/' +
            String(this.maxGlobalFailuresPerWindow) +
            ' failures in ' +
            String(this.globalFailureWindowSeconds) +
            's) — pairing exchanges are being rejected. This is the signature of ' +
            'distributed code guessing; investigate before raising the ceiling.',
        );
      }
      return { attempts, overCap };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Redis error recording global pairing failure: ' + err.message,
        err.stack,
      );
      return { attempts: 0, overCap: false };
    }
  }

  /**
   * Invalidate (delete) a live code in BOTH pairing namespaces and clear its
   * attempt counter. Called when the per-code budget is exceeded so a code that
   * is under active brute-poll is burned immediately — the operator must
   * re-issue (the player re-requests on expiry). Best-effort: a delete that
   * finds nothing is a no-op (the code may already be expired/consumed).
   */
  async invalidateCode(code: string): Promise<void> {
    try {
      const codeHash = hashToken(normalizePairingCode(code));
      await this.redis.del(
        this.key(codeHash),
        this.deviceCodeKey(codeHash),
        this.attemptKey(codeHash),
      );
      this.logger.warn('Invalidated pairing code after exceeding attempt budget');
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Redis error invalidating pairing code: ' + err.message,
        err.stack,
      );
      // Swallow: the code carries its own short TTL, so even if the explicit
      // delete fails it expires shortly. We never want this to mask the 429.
    }
  }

  /**
   * Stash the token + screen + config bundle the dashboard produced at bind
   * time under the deviceId, with the same short TTL as the code. The polling
   * device picks it up exactly once via {@link fetchClaim}.
   */
  async stashClaim(deviceId: string, payload: PairResponseDto): Promise<void> {
    try {
      await this.redis.set(
        this.deviceClaimKey(deviceId),
        JSON.stringify(payload),
        'EX',
        this.ttlSeconds,
      );
      this.logger.log('Stashed pairing claim for device ' + deviceId);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Redis error stashing pairing claim for device ' +
          deviceId +
          ': ' +
          err.message,
        err.stack,
      );
      throw err;
    }
  }

  /**
   * One-shot fetch of a device's pairing claim. Uses getdel so the token can
   * never be replayed: once the polling device collects it, it is gone.
   * Returns null while the device is still unpaired (no claim yet).
   */
  async fetchClaim(deviceId: string): Promise<PairResponseDto | null> {
    try {
      const raw = await this.redis.getdel(this.deviceClaimKey(deviceId));
      if (!raw) {
        return null;
      }
      return JSON.parse(raw) as PairResponseDto;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Redis error fetching pairing claim for device ' +
          deviceId +
          ': ' +
          err.message,
        err.stack,
      );
      throw err;
    }
  }

  // ===========================================================================
  // P2.1 — mutual-confirmation verification phrase
  //
  // Phase 1 (`bindDevice`, flag ON) consumes the code → deviceId and stashes a
  // human phrase HERE — NO token is minted (CK_screens_no_token_without_owner is
  // never approached). The polling device PEEKs the phrase (read, not consume)
  // on every `pairing-status` call and renders it big. Phase 2
  // (`confirmBinding`) requires the phrase to still be live, mints the token,
  // and CONSUMES the phrase. The phrase carries the code TTL so an abandoned
  // confirmation self-cleans and the device re-requests a fresh code.
  // ===========================================================================

  /**
   * Stash the verification phrase for a device under the code TTL (P2.1 phase
   * 1). Overwrites any prior phrase (a fresh phase-1 supersedes a stale one).
   */
  async stashVerificationPhrase(deviceId: string, phrase: string): Promise<void> {
    try {
      await this.redis.set(
        this.devicePhraseKey(deviceId),
        phrase,
        'EX',
        this.ttlSeconds,
      );
      this.logger.log('Stashed verification phrase for device ' + deviceId);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Redis error stashing verification phrase for device ' +
          deviceId +
          ': ' +
          err.message,
        err.stack,
      );
      throw err;
    }
  }

  /**
   * PEEK the verification phrase for a device (P2.1). A plain GET — NOT a
   * getdel — so the polling device sees the same phrase on every poll until the
   * operator confirms (phase 2 consumes it) or it expires. Returns null when no
   * phrase is live (never set, already confirmed, or TTL-expired).
   */
  async peekVerificationPhrase(deviceId: string): Promise<string | null> {
    try {
      return await this.redis.get(this.devicePhraseKey(deviceId));
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Redis error peeking verification phrase for device ' +
          deviceId +
          ': ' +
          err.message,
        err.stack,
      );
      throw err;
    }
  }

  /**
   * CONSUME (delete) the verification phrase for a device and report whether a
   * live phrase existed (P2.1 phase 2). Uses getdel so the confirmation is
   * single-use: a second confirm finds nothing. The boolean lets `confirmBinding`
   * reject a confirm with no live phrase (expired / never started / already
   * confirmed) BEFORE it mints any token.
   */
  async consumeVerificationPhrase(deviceId: string): Promise<boolean> {
    try {
      const raw = await this.redis.getdel(this.devicePhraseKey(deviceId));
      if (raw === null) {
        return false;
      }
      this.logger.log('Consumed verification phrase for device ' + deviceId);
      return true;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Redis error consuming verification phrase for device ' +
          deviceId +
          ': ' +
          err.message,
        err.stack,
      );
      throw err;
    }
  }

  // ===========================================================================
  // P2.4 — per-screen disconnect-PIN attempt cap
  //
  // The disconnect-PIN verify endpoint is reachable only by an authenticated
  // screen, but a short numeric PIN (4..8 digits) is brute-forceable, so we cap
  // attempts per SCREEN within a rolling window on top of the HTTP throttle.
  // The counter is keyed by screen id, INCR-then-EXPIRE (sliding the TTL on the
  // FIRST attempt of a window only, so the window does not extend forever under
  // load), and self-cleans via TTL.
  // ===========================================================================

  /**
   * Reserve one disconnect-PIN verification attempt for a screen and report
   * whether the budget is now exhausted. Call BEFORE comparing the PIN: a
   * successful verification still consumes one slot, which is the desired
   * behaviour (it bounds total verify calls regardless of outcome). When
   * `overCap` is true the caller must reject with 429 and NOT compare the PIN.
   *
   * Atomic INCR; the EXPIRE is set only on the first attempt (when INCR returns
   * 1) so the window is fixed (not sliding) and a burst can't keep pushing the
   * reset out. Fails OPEN on a Redis error (logs + returns not-over-cap) so a
   * counter hiccup never strands an operator who entered the right PIN — the
   * HTTP throttle remains as the outer bound.
   */
  async recordDisconnectPinAttempt(
    screenId: string,
  ): Promise<PairingAttemptResult> {
    try {
      const attemptKey = this.disconnectPinAttemptKey(screenId);
      const attempts = await this.redis.incr(attemptKey);
      if (attempts === 1) {
        await this.redis.expire(attemptKey, this.disconnectPinWindowSeconds);
      }
      const overCap = attempts > this.maxDisconnectPinAttempts;
      if (overCap) {
        this.logger.warn(
          'Screen ' +
            screenId +
            ' exceeded its disconnect-PIN attempt budget (' +
            String(attempts) +
            '/' +
            String(this.maxDisconnectPinAttempts) +
            ')',
        );
      }
      return { attempts, overCap };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Redis error recording disconnect-PIN attempt for screen ' +
          screenId +
          ': ' +
          err.message,
        err.stack,
      );
      return { attempts: 0, overCap: false };
    }
  }

  /**
   * Clear a screen's disconnect-PIN attempt counter (best-effort). Called after a
   * SUCCESSFUL verification so a correct PIN resets the window — an operator who
   * just proved knowledge of the PIN should not be locked out by earlier
   * fat-finger attempts. Swallows Redis errors (the key self-cleans via TTL).
   */
  async clearDisconnectPinAttempts(screenId: string): Promise<void> {
    try {
      await this.redis.del(this.disconnectPinAttemptKey(screenId));
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Redis error clearing disconnect-PIN attempts for screen ' +
          screenId +
          ': ' +
          err.message,
      );
    }
  }
}
