import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../../../config/app.config';
import { MediaUrlSigner } from './media-url-signer.service';

/**
 * Longer TTL than the dashboard's 1h. The player runs unattended on a
 * kiosk and reloads its config only when the screen socket pushes a
 * content-change event, so it can sit on a single payload for hours.
 * 8h covers a full business day from one morning fetch while shrinking the
 * window in which a presigned URL captured off a player's LAN stays usable;
 * the periodic config refresh on the player side (every 6h) re-signs well
 * before the boundary, so the shorter TTL is invisible in practice.
 */
export const PLAYER_MEDIA_SIGN_TTL_SECONDS = 8 * 60 * 60;

/**
 * Walks an arbitrary JSON value and substitutes every persisted media
 * URL with a short-lived presigned GET. Recognises a URL as ours by
 * matching it against the configured `STORAGE_CDN_URL` (prod path) and
 * `STORAGE_PUBLIC_ENDPOINT` + bucket (dev path); anything else passes
 * through verbatim (external livestream URLs, logo CDNs, etc.).
 *
 * The walker is intentionally **shape-agnostic**: canvasData blobs are
 * opaque at the shared-types boundary (`Record<string, unknown>` per
 * `packages/shared-types/src/design.ts`) so a structural walker would
 * have to be kept in lockstep with the fabric.js plugin schema. A
 * prefix-match walker scales to any new URL field added in the future
 * — including fields nested inside layouts, playlists, widget configs,
 * and animation specs.
 */
@Injectable()
export class PlayerPayloadSigner {
  private readonly logger = new Logger(PlayerPayloadSigner.name);
  private readonly cdnPrefix: string | null;
  private readonly endpointPrefix: string | null;

  constructor(
    config: ConfigService<EnvConfig, true>,
    private readonly mediaSigner: MediaUrlSigner,
  ) {
    const cdn = config.get('STORAGE_CDN_URL', { infer: true });
    const publicEndpoint = config.get('STORAGE_PUBLIC_ENDPOINT', { infer: true });
    const endpoint = config.get('STORAGE_ENDPOINT', { infer: true });
    const bucket = config.get('STORAGE_BUCKET', { infer: true });
    const browserEndpoint = publicEndpoint && publicEndpoint.length > 0
      ? publicEndpoint
      : endpoint && endpoint.length > 0
        ? endpoint
        : null;

    this.cdnPrefix = cdn && cdn.length > 0 ? cdn.replace(/\/$/, '') + '/' : null;
    this.endpointPrefix = browserEndpoint
      ? browserEndpoint.replace(/\/$/, '') + '/' + bucket + '/'
      : null;
  }

  /**
   * Recursively rewrite every string in `value` that looks like a
   * persisted bucket URL. Returns a structurally-identical clone with
   * URL strings replaced; non-URL strings, numbers, booleans, null,
   * and unrecognised values are passed through verbatim. Cyclic
   * structures throw — JSON payloads from the API never contain
   * cycles by construction.
   */
  async signPayload<T>(value: T, ttlSeconds: number = PLAYER_MEDIA_SIGN_TTL_SECONDS): Promise<T> {
    if (!this.cdnPrefix && !this.endpointPrefix) {
      // No storage configured — nothing meaningful to sign. Return as-is
      // so dev environments without S3 credentials don't crash here.
      return value;
    }
    return (await this.walk(value, ttlSeconds)) as T;
  }

  private async walk(value: unknown, ttlSeconds: number): Promise<unknown> {
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') {
      return this.maybeSignString(value, ttlSeconds);
    }
    if (typeof value !== 'object') return value;
    if (Array.isArray(value)) {
      const out = new Array(value.length);
      for (let i = 0; i < value.length; i++) {
        out[i] = await this.walk(value[i], ttlSeconds);
      }
      return out;
    }
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj)) {
      out[key] = await this.walk(obj[key], ttlSeconds);
    }
    return out;
  }

  private async maybeSignString(s: string, ttlSeconds: number): Promise<string> {
    const key = this.extractStorageKey(s);
    if (!key) return s;
    try {
      return await this.mediaSigner.signKey(key, ttlSeconds);
    } catch (err) {
      this.logger.warn(
        'player payload: failed to sign key ' + key + ' from ' + s + ': ' + describeError(err),
      );
      return s;
    }
  }

  private extractStorageKey(s: string): string | null {
    if (s.length < 8 || s.length > 4096) return null;
    // NOTE: an already-presigned URL for OUR bucket is deliberately NOT
    // skipped — it is the case that most needs re-signing. The designer
    // persists the dashboard's 1h-presigned URL into canvasData at save
    // time, so by the time a player renders it the signature is long dead
    // (403 on every loop). stripQuery() below drops the stale X-Amz query
    // and the key is re-signed fresh. Foreign presigned URLs (someone
    // else's bucket) never match the prefixes, so they still pass through.
    if (this.cdnPrefix && s.startsWith(this.cdnPrefix)) {
      return this.rejectTokenPath(stripQuery(s.slice(this.cdnPrefix.length)));
    }
    if (this.endpointPrefix && s.startsWith(this.endpointPrefix)) {
      return this.rejectTokenPath(stripQuery(s.slice(this.endpointPrefix.length)));
    }
    return null;
  }

  /**
   * Stabilization 3.3 guard — a stable `/m/<token>/<key>` media-gateway URL
   * (MediaTokenService.tokenUrl output) lives on the SAME host as the CDN
   * prefix, so without this check the walker would extract `m/<token>/<key>`
   * as a bucket key and "re-sign" it into a nested, 404ing
   * `/m/<token2>/m/<token>/<key>`. Token URLs are non-expiring by design
   * (that is the whole point — they edge-cache immutably), so the correct
   * treatment is verbatim pass-through: return null ⇒ not ours to rewrite.
   * This covers the pre-authored `master-token.m3u8` capability URL the
   * compositions resolver emits AND any /m/ URL a dashboard persisted into
   * canvasData while running in token mode.
   *
   * No real storage key can false-positive: keys live under `raw/`,
   * `thumbnails/`, `optimized/`, `transcoded/` — never a bare `m/` segment
   * followed by a 22-char base64url token (unpadded base64url MD5 is always
   * exactly 22 chars, mirroring MediaTokenService.computeToken).
   */
  private rejectTokenPath(key: string): string | null {
    return /^m\/[A-Za-z0-9_-]{22}\//.test(key) ? null : key;
  }
}

function stripQuery(s: string): string {
  const q = s.indexOf('?');
  return q === -1 ? s : s.slice(0, q);
}

function describeError(err: unknown): string {
  if (err instanceof Error) return err.message;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}
