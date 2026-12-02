import * as crypto from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../../config/app.config';

/**
 * Screen-capture recordings (SA-16 / ST-11) — short-lived, single-purpose
 * RECORDER token.
 *
 * The headless screen-recorder worker must load a screen's resolved player
 * content WITHOUT a paired physical device — and it must NEVER reuse a real
 * device pairing token (a recorder grant must not be able to act as a kiosk).
 * So we mint a separate, signed, capability-scoped grant:
 *
 *   - bound to exactly ONE `screenId` (+ `orgId` for tenant scope);
 *   - carries an explicit `cap: 'recorder'` capability flag the
 *     `ScreenTokenGuard` checks;
 *   - expires after a few minutes (long enough for the longest supported
 *     capture + headless warm-up, short enough that a leaked token is inert
 *     almost immediately);
 *   - stateless: HMAC-SHA256 over the payload using the existing `JWT_SECRET`
 *     (no new secret, no DB row, no Redis key to clean up).
 *
 * Wire format: `recv1.<base64url(payloadJson)>.<base64url(hmac)>`. The `recv1`
 * prefix lets the guard cheaply distinguish a recorder token from an opaque
 * 43-char device token before doing any crypto.
 */

const RECORDER_TOKEN_PREFIX = 'recv1';
/**
 * TTL of a minted recorder grant. The longest supported capture is 5 minutes
 * (SCREEN_RECORDING_MAX_DURATION_SEC); 10 minutes leaves generous headroom for
 * headless warm-up, content resolution, and the post-capture upload while a
 * leaked token still self-invalidates quickly.
 */
export const RECORDER_TOKEN_TTL_SEC = 600;

/** Decoded, verified recorder-grant claims. */
export interface RecorderTokenClaims {
  /** Capability flag — always `'recorder'` for a valid grant. */
  cap: 'recorder';
  /** The single screen this grant authorises content resolution for. */
  screenId: string;
  /** Tenant scope — the owning organization. */
  orgId: string;
  /** Unix-epoch SECONDS at which the grant expires. */
  exp: number;
}

@Injectable()
export class RecorderTokenService {
  private readonly logger = new Logger(RecorderTokenService.name);

  constructor(private readonly config: ConfigService<EnvConfig, true>) {}

  /**
   * Mint a recorder grant for one screen. Returns the opaque token string the
   * worker plumbs into the kiosk URL (`?recorderToken=…`).
   */
  mint(screenId: string, orgId: string): string {
    const claims: RecorderTokenClaims = {
      cap: 'recorder',
      screenId,
      orgId,
      exp: Math.floor(Date.now() / 1000) + RECORDER_TOKEN_TTL_SEC,
    };
    const payload = base64urlEncode(JSON.stringify(claims));
    const sig = this.sign(payload);
    this.logger.log(
      'Minted recorder token for screen ' + screenId + ' (org ' + orgId +
        ', exp ' + new Date(claims.exp * 1000).toISOString() + ')',
    );
    return RECORDER_TOKEN_PREFIX + '.' + payload + '.' + sig;
  }

  /**
   * True when `token` carries the recorder prefix. A cheap shape check so the
   * guard can branch BEFORE attempting a constant-time HMAC verify or a
   * device-token DB lookup. Does NOT validate the signature or expiry.
   */
  isRecorderToken(token: string): boolean {
    return token.startsWith(RECORDER_TOKEN_PREFIX + '.');
  }

  /**
   * Verify a recorder token's signature + expiry and return its claims, or
   * `null` when the token is malformed, tampered, or expired. Never throws —
   * the caller (the guard) maps `null` onto a 401.
   */
  verify(token: string): RecorderTokenClaims | null {
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== RECORDER_TOKEN_PREFIX) {
      return null;
    }
    const [, payload, sig] = parts;
    const expected = this.sign(payload!);
    // Constant-time compare — both are equal-length base64url hex-free
    // strings, so a length-guarded timingSafeEqual is safe.
    if (
      sig!.length !== expected.length ||
      !crypto.timingSafeEqual(Buffer.from(sig!), Buffer.from(expected))
    ) {
      this.logger.warn('Recorder token rejected: bad signature');
      return null;
    }
    let claims: RecorderTokenClaims;
    try {
      const json = base64urlDecode(payload!);
      const parsed: unknown = JSON.parse(json);
      if (!isRecorderTokenClaims(parsed)) {
        this.logger.warn('Recorder token rejected: malformed claims');
        return null;
      }
      claims = parsed;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn('Recorder token rejected: undecodable payload (' + err.message + ')');
      return null;
    }
    if (claims.exp <= Math.floor(Date.now() / 1000)) {
      this.logger.warn(
        'Recorder token rejected: expired for screen ' + claims.screenId,
      );
      return null;
    }
    return claims;
  }

  private sign(payload: string): string {
    const secret = this.config.get('JWT_SECRET', { infer: true });
    return crypto
      .createHmac('sha256', secret)
      .update(RECORDER_TOKEN_PREFIX + '.' + payload)
      .digest('base64url');
  }
}

function base64urlEncode(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

function base64urlDecode(value: string): string {
  return Buffer.from(value, 'base64url').toString('utf8');
}

function isRecorderTokenClaims(value: unknown): value is RecorderTokenClaims {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const v = value as Record<string, unknown>;
  return (
    v.cap === 'recorder' &&
    typeof v.screenId === 'string' &&
    typeof v.orgId === 'string' &&
    typeof v.exp === 'number'
  );
}
