import { Inject, Injectable, Logger } from '@nestjs/common';
import type {
  MediaRendition,
  OptimizedImageVariants,
  OptimizedImageWidth,
} from '@vewport/shared-types';
import { MEDIA_STORAGE } from '../../../workers/storage/media-storage.token';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';
import type { MediaAsset } from '../entities/media-asset.entity';
import {
  extractKeyFromUrl,
  hlsTokenManifestKey,
  normalizeThumbnailKey,
  thumbnailKeyForContentId,
  thumbnailKeyForMediaId,
} from '../media-keys';
import { hasTokenHlsManifests } from '../hls-token-manifests';
import { MediaTokenService } from './media-token.service';

/**
 * Default TTL for issued signed-GET URLs. One hour balances two things:
 *
 *  - long enough that a dashboard list rendered once and left open for
 *    a while still works without re-fetching every card;
 *  - short enough that a leaked URL stops working before it can be
 *    meaningfully exfiltrated.
 *
 * The player path issues its own (longer) TTL because kiosks keep
 * playing the same asset for hours.
 */
export const DEFAULT_MEDIA_SIGN_TTL_SECONDS = 60 * 60;

/**
 * Re-exported from the canonical `media-keys` module so existing
 * importers of this symbol keep working. The thumbnail-key formula now
 * lives in exactly one place (`../media-keys`).
 */
export { thumbnailKeyForMediaId };

/**
 * URL-shaped fields of a `MediaAsset` after every persisted bucket key
 * has been resolved into a short-lived presigned GET URL. Drop-in
 * replacement for the corresponding `MediaAsset` DTO fields.
 */
export interface SignedMediaUrls {
  url: string;
  thumbnailUrl: string | null;
  hlsManifestUrl: string | null;
  renditions: Array<MediaRendition & { playlistUrl: string }>;
  optimizedVariants: OptimizedImageVariants | undefined;
  /** Unix-millis timestamp of the earliest expiry across all signed URLs. */
  expiresAt: number;
}

@Injectable()
export class MediaUrlSigner {
  private readonly logger = new Logger(MediaUrlSigner.name);

  constructor(
    @Inject(MEDIA_STORAGE) private readonly storage: MediaStorage,
    // The default disabled() instance is only used by hand-rolled unit tests
    // that `new MediaUrlSigner(storage)`; the app always injects the real,
    // config-backed MediaTokenService (registered in MediaModule and
    // CompositionsModule — Nest resolves it by type, ignoring this default).
    private readonly tokenService: MediaTokenService = MediaTokenService.disabled(),
  ) {}

  /**
   * Sign every URL-shaped field on an asset using the bucket-relative
   * keys persisted on the row. Per-field failures (typically: missing
   * variant on disk) downgrade to `null` for that field rather than
   * throwing — surfacing one broken thumbnail must not 500 a list query.
   * The primary `url` is the one exception: if its signature cannot
   * be produced the caller receives an empty string and a warning log,
   * which renders as a broken image in the dashboard but keeps the
   * surrounding row alive.
   *
   * HLS fields in `MEDIA_DELIVERY=token` mode: a `/m/` URL of a RAW
   * manifest is broken by design — its relative child URIs inherit the
   * manifest's own token at the gateway and 403 (see
   * `hls-token-manifests.ts`). So in token mode `hlsManifestUrl` is the
   * pre-authored `master-token.m3u8` TWIN's URL when the asset carries the
   * all-or-nothing `tokenPlaylistKey` markers, and `null` for legacy
   * (unmarked) assets — mirroring `CompositionsService.resolvePlacementContent`;
   * per-rendition `playlistUrl` likewise comes from the rendition's own
   * twin key. Presign mode is byte-identical to the pre-token behaviour.
   */
  async signAsset(
    asset: MediaAsset,
    ttlSeconds: number = DEFAULT_MEDIA_SIGN_TTL_SECONDS,
  ): Promise<SignedMediaUrls> {
    const now = Date.now();
    const tokenMode = this.tokenService.isEnabled();

    const url = await this.signKey(asset.storageKey, ttlSeconds).catch((err) => {
      this.logger.warn(
        'main sign failed for ' + asset.id + ' key=' + asset.storageKey + ': ' + describeError(err),
      );
      return '';
    });

    const thumbnailUrl = asset.thumbnailUrl
      ? await this.signKey(this.resolveThumbnailKey(asset), ttlSeconds).catch((err) => {
          this.logger.warn(
            'thumbnail sign failed for ' + asset.id + ': ' + describeError(err),
          );
          return null;
        })
      : null;

    const hlsManifestUrl = tokenMode
      ? asset.hlsManifestKey && hasTokenHlsManifests(asset.renditions)
        ? this.tokenService.tokenUrl(hlsTokenManifestKey(asset.hlsManifestKey))
        : null
      : asset.hlsManifestKey
        ? await this.signKey(asset.hlsManifestKey, ttlSeconds).catch((err) => {
            this.logger.warn(
              'manifest sign failed for ' + asset.id + ': ' + describeError(err),
            );
            return null;
          })
        : null;

    const renditions = Array.isArray(asset.renditions)
      ? await Promise.all(
          asset.renditions.map(async (r) => ({
            ...r,
            playlistUrl: tokenMode
              ? r.tokenPlaylistKey && r.tokenPlaylistKey.length > 0
                ? this.tokenService.tokenUrl(r.tokenPlaylistKey)
                : ''
              : await this.signKey(r.playlistKey, ttlSeconds).catch((err) => {
                  this.logger.warn(
                    'rendition sign failed (' + r.playlistKey + '): ' + describeError(err),
                  );
                  return '';
                }),
          })),
        )
      : [];

    const optimizedVariants = await this.signOptimizedVariants(
      asset.optimizedVariants ?? null,
      ttlSeconds,
    );

    return {
      url,
      thumbnailUrl,
      hlsManifestUrl,
      renditions,
      optimizedVariants,
      expiresAt: now + ttlSeconds * 1000,
    };
  }

  /**
   * Sign just the asset's main object URL. Used by adjacent modules
   * (player-api) that only need the playable bytes. Throws on failure —
   * the caller surfaces a 5xx.
   */
  async signMainUrl(
    asset: MediaAsset,
    ttlSeconds: number = DEFAULT_MEDIA_SIGN_TTL_SECONDS,
  ): Promise<{ url: string; expiresAt: number }> {
    const url = await this.signKey(asset.storageKey, ttlSeconds);
    return { url, expiresAt: Date.now() + ttlSeconds * 1000 };
  }

  /**
   * Sign the asset's main object URL plus its thumbnail (when one
   * exists) plus its optimized webp/avif variant manifest (when one
   * exists). Used by the explicit refresh endpoint so a dashboard view
   * that painted a thumbnail or a `<picture>` srcset can refresh every
   * preview-tier URL in a single round-trip — before variants rode here,
   * the 1h-TTL refresh silently downgraded a variant-rendering view to
   * the full-resolution original. Per-field failures downgrade
   * `thumbnailUrl` to `null` / drop the failing variant rung, but
   * propagate main-URL errors so the caller surfaces a 5xx.
   */
  async signMainAndThumbnail(
    asset: MediaAsset,
    ttlSeconds: number = DEFAULT_MEDIA_SIGN_TTL_SECONDS,
  ): Promise<{
    url: string;
    thumbnailUrl: string | null;
    optimizedVariants: OptimizedImageVariants | undefined;
    expiresAt: number;
  }> {
    const url = await this.signKey(asset.storageKey, ttlSeconds);
    const thumbnailUrl = asset.thumbnailUrl
      ? await this.signKey(this.resolveThumbnailKey(asset), ttlSeconds).catch(
          (err) => {
            this.logger.warn(
              'thumbnail sign failed for ' +
                asset.id +
                ': ' +
                describeError(err),
            );
            return null;
          },
        )
      : null;
    const optimizedVariants = await this.signOptimizedVariants(
      asset.optimizedVariants ?? null,
      ttlSeconds,
    );
    return {
      url,
      thumbnailUrl,
      optimizedVariants,
      expiresAt: Date.now() + ttlSeconds * 1000,
    };
  }

  /**
   * Resolve the bucket key of an asset's thumbnail object.
   *
   * Derived artifacts moved to a per-BLOB (content-id) key layout with the
   * content-addressed-storage migration, so a thumbnail authored after the
   * migration lives at `thumbnails/content/<contentId>.jpg`. The migration
   * MOVES NO OBJECTS, so a pre-migration asset's thumbnail is still at the
   * legacy `thumbnails/media/<entryId>.jpg` path.
   *
   * The TRUTH SOURCE is the stored `thumbnailUrl` — the exact URL the processor
   * actually wrote — NOT a re-derivation from this entry's id. That matters for
   * a DEDUPE-onto-a-backfilled-blob (finding #9): when a NEW upload's bytes
   * dedupe onto a blob that was backfilled (its thumbnail lives at the ORIGINAL
   * entry's `thumbnails/media/<originalEntryId>.jpg`), the new entry inherits
   * that legacy `thumbnailUrl` via the denormalized blob fields. Re-deriving
   * `thumbnailKeyForMediaId(thisEntry.id)` would sign a key that does not exist
   * (this entry never authored a thumbnail). So we recover the key straight from
   * the stored URL — handling BOTH the content scheme and the legacy media
   * scheme — exactly as the blob-GC sweep does.
   *
   * Fallbacks, in order:
   *   1. URL contains `thumbnails/content/` → the content-keyed key (prefer the
   *      canonical helper when we have the contentId, else parse the URL path).
   *   2. URL contains `thumbnails/media/` → the legacy entry-keyed key parsed
   *      from the URL (the ORIGINAL entry's id, not necessarily this one).
   *   3. Bare sentinel / unrecognized URL (hand-rolled tests) → the legacy
   *      `thumbnailKeyForMediaId(this entry.id)` contract.
   */
  private resolveThumbnailKey(asset: MediaAsset): string {
    const url = typeof asset.thumbnailUrl === 'string' ? asset.thumbnailUrl : '';

    if (url.includes('thumbnails/content/')) {
      // Prefer the canonical helper when the contentId is known; otherwise
      // recover the stored key from the URL path. `normalizeThumbnailKey`
      // strips any leading bucket segment a path-style URL carries, which
      // would otherwise double-bucket (→ 404) in MEDIA_DELIVERY=token mode.
      if (asset.contentId) return thumbnailKeyForContentId(asset.contentId);
      const fromUrl = extractKeyFromUrl(url);
      if (fromUrl) return normalizeThumbnailKey(fromUrl);
    }

    if (url.includes('thumbnails/media/')) {
      // Legacy entry-keyed thumbnail — recover the ORIGINAL entry's key from the
      // stored URL (a deduped entry must not re-derive from its own id), then
      // normalize to bucket-relative for the same token-mode reason as above.
      const fromUrl = extractKeyFromUrl(url);
      if (fromUrl) return normalizeThumbnailKey(fromUrl);
    }

    return thumbnailKeyForMediaId(asset.id);
  }

  /**
   * Rewrite an HLS *master* playlist so every variant-playlist URI
   * inside it is replaced by the URL the caller wants the player to
   * follow. Segments are not touched here — they live inside the
   * variant playlists, which are rewritten by `rewriteVariantPlaylist`.
   *
   * `variantUrlBuilder(variantKey)` is invoked once per non-comment
   * line in the master. Lines that already start with `http://` or
   * `https://` are passed through (e.g. a future external livestream
   * stitched into a master), as are comment / blank lines.
   */
  async rewriteMasterManifest(
    masterKey: string,
    variantUrlBuilder: (variantKey: string) => string,
  ): Promise<string> {
    const raw = (await this.storage.getObject(masterKey)).toString('utf-8');
    const baseDir = directoryOf(masterKey);
    return raw
      .split(/\r?\n/)
      .map((line) => {
        if (line.length === 0 || line.startsWith('#')) return line;
        if (/^https?:\/\//i.test(line)) return line;
        const variantKey = baseDir + line;
        return variantUrlBuilder(variantKey);
      })
      .join('\n');
  }

  /**
   * Rewrite an HLS *variant* playlist so every segment URI inside it
   * is replaced by a short-lived presigned URL to the bucket. The
   * variant's directory is used as the base when the URI is relative.
   * Lines that are already absolute pass through unchanged. Comments
   * and blanks are preserved verbatim — including `#EXT-X-MAP:URI=...`
   * and `#EXT-X-KEY:URI=...` tags which we recognise and sign in place.
   *
   * Throws on read failure.
   */
  async rewriteVariantPlaylist(
    variantKey: string,
    ttlSeconds: number = DEFAULT_MEDIA_SIGN_TTL_SECONDS,
  ): Promise<string> {
    const raw = (await this.storage.getObject(variantKey)).toString('utf-8');
    const baseDir = directoryOf(variantKey);
    const out: string[] = [];
    for (const line of raw.split(/\r?\n/)) {
      if (line.length === 0) {
        out.push(line);
        continue;
      }
      if (line.startsWith('#')) {
        // EXT-X-MAP and EXT-X-KEY embed a URI=... attribute; both need
        // signing so the player can fetch the init-segment / key blob.
        out.push(await this.signUriAttribute(line, baseDir, ttlSeconds));
        continue;
      }
      if (/^https?:\/\//i.test(line)) {
        out.push(line);
        continue;
      }
      out.push(await this.signKey(baseDir + line, ttlSeconds));
    }
    return out.join('\n');
  }

  /**
   * Sign a raw bucket key. Public so adjacent modules can produce
   * one-off signed URLs without needing the asset shape. `key` must be
   * the relative bucket path, never a full URL.
   */
  async signKey(
    key: string | null,
    ttlSeconds: number = DEFAULT_MEDIA_SIGN_TTL_SECONDS,
  ): Promise<string> {
    // EMBED assets have no bucket object — `storageKey` is NULL. There is
    // nothing to sign; an empty string lets `toMediaAssetResponse` fall back
    // to the external URL for the `url` field without a failed sign attempt.
    if (key === null || key.length === 0) return '';
    // MEDIA_DELIVERY=token: emit a stable, edge-cacheable gateway URL instead
    // of a rotating presigned GET. This is the single chokepoint every signing
    // path funnels through (signAsset / signMainUrl / variant + HLS rewrites /
    // the player payload walker), so flipping it here switches the whole app.
    // The TTL is irrelevant for token URLs — they don't expire (revocation is
    // via epoch bump + edge purge, see the cutover plan).
    if (this.tokenService.isEnabled()) {
      return this.tokenService.tokenUrl(key);
    }
    return this.storage.getPresignedUrl(key, ttlSeconds);
  }

  /** Widget runtimes require the dedicated gateway response policy; never fall back to a bucket presign. */
  signWidgetRuntimeKey(key: string): string | null {
    return this.tokenService.isEnabled() ? this.tokenService.tokenUrl(key) : null;
  }

  /**
   * Validate that a given key belongs to a given asset. The HLS variant
   * rewrite endpoint takes the variant key from the URL, which is
   * attacker-controllable — without this check a tenant could read any
   * bucket key through our API by crafting `?key=raw/<other-org>/...`.
   *
   * The rules:
   *
   *   1. The key must sit under the asset's master-manifest directory,
   *      or under the playlist directory of one of its renditions.
   *   2. The key must end with `.m3u8` (variant playlist), `.ts`
   *      (transport segment), `.mp4` (fMP4 segment), or `.key` (key blob).
   *
   * Returns true only when both conditions hold.
   */
  keyBelongsToAsset(key: string, asset: MediaAsset): boolean {
    if (typeof key !== 'string' || key.length === 0) return false;
    if (key.includes('..') || key.startsWith('/')) return false;
    const allowedExt = /\.(m3u8|ts|mp4|m4s|key)$/i;
    if (!allowedExt.test(key)) return false;
    const masterDir = asset.hlsManifestKey ? directoryOf(asset.hlsManifestKey) : '';
    if (masterDir.length > 0 && key.startsWith(masterDir)) return true;
    if (Array.isArray(asset.renditions)) {
      for (const r of asset.renditions) {
        const dir = directoryOf(r.playlistKey);
        if (dir.length > 0 && key.startsWith(dir)) return true;
      }
    }
    return false;
  }

  /**
   * Sign every key in an optimizer variant manifest. Public so adjacent
   * consumers (the admin cross-org content list) can sign a manifest they
   * loaded themselves without re-implementing the per-rung failure
   * isolation: a failing rung is dropped (warn-logged), never thrown.
   * Returns `undefined` for a null/absent manifest.
   */
  async signOptimizedVariants(
    variants: OptimizedImageVariants | null,
    ttlSeconds: number = DEFAULT_MEDIA_SIGN_TTL_SECONDS,
  ): Promise<OptimizedImageVariants | undefined> {
    if (!variants) {
      return undefined;
    }
    const out: OptimizedImageVariants = {};
    for (const fmt of ['webp', 'avif'] as const) {
      const src = variants[fmt];
      if (!src) continue;
      const dst: Partial<Record<OptimizedImageWidth, string>> = {};
      for (const [widthStr, key] of Object.entries(src)) {
        if (!key) continue;
        const width = Number(widthStr) as OptimizedImageWidth;
        try {
          dst[width] = await this.signKey(key, ttlSeconds);
        } catch (err) {
          this.logger.warn(
            'variant sign failed (' + fmt + '/' + widthStr + ' key=' + key + '): ' +
              describeError(err),
          );
        }
      }
      out[fmt] = dst;
    }
    return out;
  }

  private async signUriAttribute(
    line: string,
    baseDir: string,
    ttlSeconds: number,
  ): Promise<string> {
    // Match `URI="some/key.ext"` inside EXT-X-MAP / EXT-X-KEY tags. Keep
    // the rest of the line intact.
    const match = line.match(/URI="([^"]+)"/);
    if (!match) return line;
    const raw = match[1];
    const childKey = /^https?:\/\//i.test(raw) ? null : baseDir + raw;
    if (!childKey) return line;
    const signed = await this.signKey(childKey, ttlSeconds).catch(() => null);
    if (!signed) return line;
    return line.replace(match[0], 'URI="' + signed + '"');
  }
}

function directoryOf(key: string): string {
  return key.includes('/') ? key.slice(0, key.lastIndexOf('/') + 1) : '';
}

function describeError(err: unknown): string {
  if (err instanceof Error) return err.message;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}
