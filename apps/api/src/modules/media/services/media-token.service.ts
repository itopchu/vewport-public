import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../../../config/app.config';

/**
 * A minimal ConfigService stand-in that resolves every key to `undefined`,
 * used as the default for {@link MediaTokenService.disabled}. The app always
 * injects the real, config-backed instance via Nest DI; this only powers the
 * hand-rolled unit tests / call sites that construct {@link MediaUrlSigner}
 * by hand (see the default constructor param there).
 */
const DISABLED_CONFIG = {
  get: () => undefined,
} as unknown as ConfigService<EnvConfig, true>;

/**
 * Stable, edge-cacheable media-delivery URLs for the private media-gateway.
 *
 * Two delivery modes (selected by `MEDIA_DELIVERY`):
 *
 *  - **presign** (default): {@link MediaUrlSigner} emits rotating presigned
 *    S3 GET URLs. Correct ONLY if the bucket is private, and the rotating
 *    `X-Amz-*` signature defeats the Cloudflare edge cache (every fetch is a
 *    fresh URL ⇒ cache MISS), so every screen pulls from the origin.
 *
 *  - **token**: this service builds `<cdn>/m/<token>/<key>` URLs served by the
 *    media-gateway (nginx `secure_link`). The token is a pure function of the
 *    object key + a shared secret, so the URL is STABLE per key ⇒ the
 *    Cloudflare edge caches it fleet-wide, and UNGUESSABLE ⇒ the bucket can be
 *    de-exposed (true private media). See `plans/private-media-gateway.md`.
 *
 * The token formula mirrors the gateway's nginx directive EXACTLY:
 *
 *   secure_link_md5 "$mkey:0$media_url_secret";
 *   token = base64url( MD5( "<key>:0<secret>" ) )   // '=' padding stripped
 *
 * `0` is the v1 epoch (a per-object integer reserved for a future per-asset
 * revocation path). The epoch is DORMANT: it is the hardcoded literal `0` on
 * both sides and NO bump path exists anywhere in the codebase. Revocation
 * contract (v1): the gateway serves `/m/` with `Cache-Control: public,
 * max-age=31536000, immutable`, which is safe ONLY because
 * `MediaService.remove()` (and the blob-GC sweep) fire
 * `CdnPurgeService.purge(<key>)` for every removed key — delete ⇒ edge purge.
 * That purge covers BOTH public URL forms of the key — the direct
 * `https://<zone>/<key>` form AND this service's `/m/<token>/<key>` form
 * (see `CdnPurgeService.urlFormsFor`, which calls {@link tokenUrl} when
 * token mode is enabled). If epoch-bump revocation is ever built, the bump
 * MUST likewise purge the old `/m/<token>/<key>` URL at the edge, or the
 * pre-bump copy keeps serving for up to a year. Any drift between this formula and
 * `docker/nginx/conf.d/media-gateway.conf.template` makes every token 403.
 *
 * SECRET-ROTATION COUPLING (Stabilization 3.3): rotating `MEDIA_URL_SECRET`
 * does NOT only invalidate freshly-minted URLs — the pre-authored token
 * manifest twins (`master-token.m3u8` / `*-token.m3u8`, authored by the
 * media worker via `hls-token-manifests.ts`) are STORED OBJECTS whose bytes
 * embed absolute `/m/<old-token>/…` URLs, and the `tokenPlaylistKey`
 * markers on each rendition keep steering players at those twins after the
 * rotation. Result: every twin-backed video 403s at the gateway until the
 * twins are re-authored. Rotation runbook: re-transcode (or re-author the
 * twins for) every affected asset, or temporarily disable token manifests
 * so resolves fall back to the live player-hls rewrite path. Documented for
 * operators in `docs/EXTERNAL_PREREQS.md` §9.
 */
@Injectable()
export class MediaTokenService {
  private readonly logger = new Logger(MediaTokenService.name);
  private readonly mode: 'presign' | 'token';
  private readonly secret: string | null;
  private readonly cdnBase: string | null;

  constructor(config: ConfigService<EnvConfig, true>) {
    const mode = config.get('MEDIA_DELIVERY', { infer: true });
    this.mode = mode === 'token' ? 'token' : 'presign';

    const secret = config.get('MEDIA_URL_SECRET', { infer: true });
    this.secret = secret && secret.length > 0 ? secret : null;

    // Token URLs are served by the gateway on the CDN host (cdn.vewport.com),
    // bucket-less: the gateway prepends the bucket internally when it proxies
    // to MinIO. Prefer STORAGE_CDN_URL (the bucket-less CDN root); fall back to
    // STORAGE_PUBLIC_ENDPOINT (also bucket-less — the presign path appends the
    // bucket separately).
    const cdn = config.get('STORAGE_CDN_URL', { infer: true });
    const publicEndpoint = config.get('STORAGE_PUBLIC_ENDPOINT', { infer: true });
    const base =
      cdn && cdn.length > 0
        ? cdn
        : publicEndpoint && publicEndpoint.length > 0
          ? publicEndpoint
          : null;
    this.cdnBase = base ? base.replace(/\/+$/, '') : null;

    if (this.mode === 'token') {
      // Fail loud at construction (api boot) rather than silently emitting
      // broken 403 URLs at request time.
      if (!this.secret) {
        throw new Error(
          'MEDIA_DELIVERY=token requires MEDIA_URL_SECRET to be set (shared with the media-gateway).',
        );
      }
      if (!this.cdnBase) {
        throw new Error(
          'MEDIA_DELIVERY=token requires STORAGE_CDN_URL or STORAGE_PUBLIC_ENDPOINT to be set.',
        );
      }
      this.logger.log(
        'Media delivery mode: TOKEN (stable gateway URLs at ' + this.cdnBase + '/m/…)',
      );
    } else if (config.get('NODE_ENV', { infer: true }) === 'production') {
      // presign stays the CODE default because dev has no media-gateway
      // service — but in production it means every media fetch is a fresh
      // rotating URL, so nothing caches at the edge or in browsers and every
      // screen pulls from the origin. Prod compose pins MEDIA_DELIVERY=token;
      // this warning fires only when a prod deploy loses that pin.
      this.logger.warn(
        'MEDIA_DELIVERY=presign in production: rotating presigned URLs defeat edge/browser caching fleet-wide — token is the intended prod mode (set MEDIA_DELIVERY=token + MEDIA_URL_SECRET).',
      );
    }
  }

  /**
   * True when stable token URLs should be emitted instead of presigned ones.
   * Only true when the mode is `token` AND it is fully configured — so a
   * half-configured token mode degrades to presign rather than emitting 403s.
   * (The constructor already throws on a misconfigured token mode, so in
   * practice this is `mode === 'token'`.)
   */
  isEnabled(): boolean {
    return this.mode === 'token' && this.secret !== null && this.cdnBase !== null;
  }

  /**
   * Build the stable gateway URL for a bucket-relative object key. Throws if
   * called while not configured for token mode — callers must gate on
   * {@link isEnabled} first.
   */
  tokenUrl(key: string): string {
    if (!this.secret || !this.cdnBase) {
      throw new Error('MediaTokenService.tokenUrl called while not configured for token mode');
    }
    const token = this.computeToken(key);
    // Sign the original key; encode its segments for transport so a reserved
    // character cannot become a fragment/query or change the object identity.
    // The gateway validates the decoded key, then signs its encoded S3 URI.
    return this.cdnBase + '/m/' + token + '/' + key.split('/').map(segment => encodeURIComponent(segment)).join('/');
  }

  /**
   * `base64url( MD5( "<key>:0<secret>" ) )` with `=` padding stripped — the
   * exact value nginx's `secure_link_md5 "$mkey:0$media_url_secret"` compares
   * against. Exposed for the unit test that pins the formula.
   */
  computeToken(key: string): string {
    const secret = this.secret ?? '';
    const digest = createHash('md5')
      .update(key + ':0' + secret)
      .digest('base64');
    return digest.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  /**
   * A presign-mode (disabled) instance for unit tests and call sites that
   * construct {@link MediaUrlSigner} by hand. The app always injects the real,
   * config-backed instance via Nest DI.
   */
  static disabled(): MediaTokenService {
    return new MediaTokenService(DISABLED_CONFIG);
  }
}
