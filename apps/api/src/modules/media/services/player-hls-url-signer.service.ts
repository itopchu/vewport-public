import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { EnvConfig } from '../../../config/app.config';
import { PLAYER_MEDIA_SIGN_TTL_SECONDS } from './player-payload-signer.service';

/**
 * Mints and verifies the capability URLs behind the PUBLIC (guard-free)
 * player HLS routes (`media/player-hls/:id/master.m3u8` + `…/playlist`).
 *
 * Why these exist: a signage player authenticates with a screen device
 * token (`ScreenTokenGuard`) and fetches media headerlessly — `<video>` /
 * native HLS cannot attach custom headers, and the renderer's hls.js path
 * must work for the dashboard preview too. The existing dashboard HLS
 * endpoints (`media/:id/manifest.m3u8`) sit behind JWT/API-key guards the
 * player can never satisfy, and a direct presigned/token URL to the raw
 * `master.m3u8` breaks on its RELATIVE variant URIs (each nested fetch
 * needs its own signature — see `MediaTokenService.tokenUrl`, one token
 * per key). So, exactly like the presigned `url`/`posterUrl` the player
 * already consumes, the manifest URL folds its auth INTO the URL: an
 * HMAC-SHA256 signature over (org, asset, [variant key,] expiry) that the
 * public controller verifies before doing the org-scoped lookup + rewrite.
 *
 * Threat model matches presigned GETs: a leaked URL replays until `exp`
 * (default {@link PLAYER_MEDIA_SIGN_TTL_SECONDS} = 8 h, the player media
 * TTL) and grants exactly one asset's HLS ladder, nothing else. The key is
 * derived from the always-present `JWT_SECRET` with a domain-separation
 * prefix so these signatures can never be confused with a JWT (and no new
 * prod env var is required).
 *
 * DEDUPE STABILITY: `exp` is QUANTIZED (see {@link expiry}), never
 * `now + ttl`. Back-to-back resolves inside one bucket window mint
 * byte-identical URLs, so the player's contentSignature dedupe recognises
 * an unchanged video payload instead of re-mounting hls.js on every
 * schedule boundary / config nudge.
 */
@Injectable()
export class PlayerHlsUrlSigner {
  /** `API_URL` + `/` + `API_PREFIX`, no trailing slash — e.g. `https://api.vewport.com/v1`. */
  private readonly apiBase: string;
  private readonly secret: string;

  constructor(config: ConfigService<EnvConfig, true>) {
    const apiUrl = config.get('API_URL', { infer: true });
    const prefix = config.get('API_PREFIX', { infer: true });
    this.apiBase = apiUrl.replace(/\/+$/, '') + '/' + prefix.replace(/^\/+|\/+$/g, '');
    // Domain separation: never sign with the raw JWT secret directly.
    this.secret = 'player-hls:' + config.get('JWT_SECRET', { infer: true });
  }

  /**
   * Absolute, self-authenticating master-manifest URL for one asset —
   * fetchable by any headerless client (player `<video>`/hls.js, dashboard
   * preview). Emitted by `CompositionsService.resolvePlacementContent` for
   * VIDEO placements whose transcode succeeded. The `PlayerPayloadSigner`
   * walk passes it through verbatim (it only rewrites bucket-prefixed
   * URLs), so the signature minted here survives to the player intact.
   */
  manifestUrl(
    orgId: string,
    assetId: string,
    ttlSeconds: number = PLAYER_MEDIA_SIGN_TTL_SECONDS,
  ): string {
    const exp = this.expiry(ttlSeconds);
    const sig = this.sign(this.manifestPayload(orgId, assetId, exp));
    return (
      this.apiBase +
      '/media/player-hls/' +
      assetId +
      '/master.m3u8?org=' +
      encodeURIComponent(orgId) +
      '&exp=' +
      exp +
      '&sig=' +
      sig
    );
  }

  /**
   * RELATIVE variant-playlist URI for one rung, used as the
   * `variantUrlBuilder` when rewriting the master. Relative resolution
   * against the master URL (`…/player-hls/:id/master.m3u8`) lands on
   * `…/player-hls/:id/playlist` — the query (with its own signature over
   * the variant key) travels inside the URI, so each nested fetch carries
   * its own capability exactly as HLS resolution requires.
   */
  playlistPath(
    orgId: string,
    assetId: string,
    variantKey: string,
    ttlSeconds: number = PLAYER_MEDIA_SIGN_TTL_SECONDS,
  ): string {
    const exp = this.expiry(ttlSeconds);
    const sig = this.sign(this.playlistPayload(orgId, assetId, variantKey, exp));
    return (
      'playlist?org=' +
      encodeURIComponent(orgId) +
      '&key=' +
      encodeURIComponent(variantKey) +
      '&exp=' +
      exp +
      '&sig=' +
      sig
    );
  }

  /** Verify a master-manifest signature. Constant-time; false on any mismatch. */
  verifyManifest(orgId: string, assetId: string, exp: number, sig: string): boolean {
    return this.verify(this.manifestPayload(orgId, assetId, exp), sig);
  }

  /** Verify a variant-playlist signature (binds the variant key). */
  verifyPlaylist(
    orgId: string,
    assetId: string,
    variantKey: string,
    exp: number,
    sig: string,
  ): boolean {
    return this.verify(this.playlistPayload(orgId, assetId, variantKey, exp), sig);
  }

  /** True when `exp` (unix seconds) is still in the future. */
  isFresh(exp: number): boolean {
    return Number.isFinite(exp) && exp > Math.floor(Date.now() / 1000);
  }

  /**
   * QUANTIZED expiry — the dedupe-stability contract of this signer.
   *
   * A naive `now + ttl` mints a byte-different `exp` (hence `sig`, hence
   * URL) on EVERY resolve, so consecutive config resolves of an unchanged
   * composition produce different `hlsManifestUrl`s and the player's
   * contentSignature dedupe always misses for video payloads — a full
   * re-render flash on every schedule boundary. Instead the expiry is
   * snapped to a bucket grid:
   *
   *   BUCKET = ttl / 2
   *   exp    = (floor(now / BUCKET) + 3) * BUCKET
   *
   * Guarantees (for `now` anywhere inside a bucket window):
   *
   *  - DETERMINISM: every mint within one BUCKET window produces the SAME
   *    `exp` — same signature — byte-identical URL. The minted URL rotates
   *    exactly once per BUCKET (= ttl/2), not per resolve.
   *  - VALIDITY: `exp - now` ∈ (ttl, 1.5·ttl] — a minted URL is ALWAYS
   *    valid for at least the full advertised TTL (a resolve just before a
   *    bucket boundary must not undercut the player's 6 h refresh cadence)
   *    and never for more than 1.5× it, so the replay window stays the
   *    same order as a presigned GET's.
   */
  private expiry(ttlSeconds: number): number {
    const ttl = Math.max(1, Math.floor(ttlSeconds));
    const bucket = Math.max(1, Math.floor(ttl / 2));
    return (Math.floor(Date.now() / 1000 / bucket) + 3) * bucket;
  }

  private manifestPayload(orgId: string, assetId: string, exp: number): string {
    return 'manifest\n' + orgId + '\n' + assetId + '\n' + exp;
  }

  private playlistPayload(
    orgId: string,
    assetId: string,
    variantKey: string,
    exp: number,
  ): string {
    return 'playlist\n' + orgId + '\n' + assetId + '\n' + variantKey + '\n' + exp;
  }

  private sign(payload: string): string {
    return createHmac('sha256', this.secret).update(payload).digest('base64url');
  }

  private verify(payload: string, sig: string): boolean {
    if (typeof sig !== 'string' || sig.length === 0 || sig.length > 128) {
      return false;
    }
    const expected = Buffer.from(this.sign(payload));
    const provided = Buffer.from(sig);
    // timingSafeEqual throws on length mismatch — a wrong-length sig is
    // simply invalid, and comparing lengths is not a timing side-channel
    // (the length of a base64url HMAC-SHA256 digest is public knowledge).
    if (expected.length !== provided.length) {
      return false;
    }
    return timingSafeEqual(expected, provided);
  }
}
