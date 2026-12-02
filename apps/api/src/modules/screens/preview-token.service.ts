import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'crypto';
import type { EnvConfig } from '../../config/app.config';

/**
 * Minimal local mirror of the DOM `RTCIceServer` shape. The api compiles
 * against `lib: ["ES2022"]` (no DOM lib), so the browser type isn't in
 * scope here. Coturn / browsers accept both `string` and `string[]` for
 * `urls`; we always emit `string[]` from `issueTurnCredential` but keep
 * the union to round-trip whatever the operator typed into
 * `WEBRTC_ICE_SERVERS`.
 */
export interface RTCIceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

/**
 * One Coturn-compatible time-limited credential. Returned by
 * {@link PreviewTokenService.issueTurnCredential} and embedded as a
 * single entry in {@link IceConfig.iceServers}.
 */
export interface TurnCredential {
  /** TURN URLs to try, parsed from the comma-separated `TURN_URLS` env. */
  urls: string[];
  /** `${expiresAt}:${userId}` — Coturn's static-auth-secret format. */
  username: string;
  /** `base64(HMAC-SHA1(username, TURN_AUTH_SECRET))` (standard base64). */
  credential: string;
  /** TTL applied at issuance (seconds), copied from `TURN_TTL_SECONDS`. */
  ttlSeconds: number;
  /** Unix timestamp (seconds) at which Coturn will reject this credential. */
  expiresAt: number;
}

/**
 * The effective ICE configuration handed to the browser
 * `RTCPeerConnection`. `iceServers` always contains the parsed
 * `WEBRTC_ICE_SERVERS` entries (STUN); when TURN is configured, a
 * fresh TURN entry is appended. `turnExpiresAt` is the unix-ts the
 * client should use to schedule a re-fetch (or `null` when no TURN
 * credential was minted).
 */
export interface IceConfig {
  iceServers: ReadonlyArray<RTCIceServer>;
  turnExpiresAt: number | null;
}

/**
 * Issues short-lived TURN credentials per the Coturn
 * `--static-auth-secret` recipe and composes the effective ICE
 * configuration that browsers should use for live preview.
 *
 * The api is signaling-only — these credentials are consumed by the
 * designer browser (and player) directly when constructing the
 * `RTCPeerConnection`. Coturn validates by reproducing the HMAC over
 * the username, so the secret never travels over the wire.
 */
@Injectable()
export class PreviewTokenService {
  private readonly logger = new Logger(PreviewTokenService.name);

  constructor(private readonly config: ConfigService<EnvConfig, true>) {}

  /**
   * Mints a fresh TURN credential for the given user. Returns `null`
   * when either `TURN_AUTH_SECRET` or `TURN_URLS` is unset (operator
   * hasn't provisioned TURN yet) — callers should treat this as
   * "STUN-only deployment" and fall back to the static
   * `WEBRTC_ICE_SERVERS` list.
   *
   * The username format `${expiresAt}:${userId}` is the canonical
   * Coturn recipe; the credential is `base64(HMAC-SHA1(username,
   * secret))` using STANDARD base64 (Coturn rejects base64url).
   */
  issueTurnCredential(userId: string): TurnCredential | null {
    const secret = this.config.get('TURN_AUTH_SECRET', { infer: true });
    const turnUrls = this.config.get('TURN_URLS', { infer: true });
    if (!secret || !turnUrls) {
      return null;
    }
    const ttl = this.config.get('TURN_TTL_SECONDS', { infer: true });
    const expiresAt = Math.floor(Date.now() / 1000) + ttl;
    const username = expiresAt + ':' + userId;
    const credential = createHmac('sha1', secret).update(username).digest('base64');
    const urls = turnUrls
      .split(',')
      .map((u) => u.trim())
      .filter((u) => u.length > 0);
    return {
      urls,
      username,
      credential,
      ttlSeconds: ttl,
      expiresAt,
    };
  }

  /**
   * Composes the effective ICE config for the given user: parses
   * `WEBRTC_ICE_SERVERS` JSON env (existing STUN entries) and appends
   * the just-issued TURN credential when `TURN_AUTH_SECRET` /
   * `TURN_URLS` are set. Falls back to STUN-only when TURN isn't
   * configured. A malformed `WEBRTC_ICE_SERVERS` is logged and
   * treated as an empty list rather than thrown — the api should
   * never refuse to issue ICE config for a misconfigured operator
   * env (the underlying Zod validator at boot will already have
   * rejected the bad value, this is defence in depth).
   */
  getEffectiveIceServers(userId: string): IceConfig {
    const raw = this.config.get('WEBRTC_ICE_SERVERS', { infer: true });
    let parsed: ReadonlyArray<RTCIceServer> = [];
    try {
      const json = JSON.parse(raw) as unknown;
      if (Array.isArray(json)) {
        const out: RTCIceServer[] = [];
        for (const entry of json) {
          if (!entry || typeof entry !== 'object') continue;
          const record = entry as Record<string, unknown>;
          const urls = record['urls'];
          if (typeof urls === 'string') {
            out.push({ urls });
          } else if (Array.isArray(urls) && urls.every((u) => typeof u === 'string')) {
            out.push({ urls: urls as string[] });
          } else {
            continue;
          }
          const last = out[out.length - 1];
          if (last) {
            const username = record['username'];
            const credential = record['credential'];
            if (typeof username === 'string') last.username = username;
            if (typeof credential === 'string') last.credential = credential;
          }
        }
        parsed = out;
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn('WEBRTC_ICE_SERVERS parse failure: ' + msg);
    }

    const turn = this.issueTurnCredential(userId);
    if (!turn) {
      return { iceServers: parsed, turnExpiresAt: null };
    }
    const turnEntry: RTCIceServer = {
      urls: turn.urls,
      username: turn.username,
      credential: turn.credential,
    };
    return {
      iceServers: [...parsed, turnEntry],
      turnExpiresAt: turn.expiresAt,
    };
  }
}
