/**
 * Canonical bucket-key conventions for media-derived objects.
 *
 * This is the single source of truth for how derived object keys are
 * laid out in the storage bucket. Previously the thumbnail-key formula
 * was duplicated across the URL signer, the media processor (which
 * writes the object), and the media service (which deletes it on row
 * removal); a drift in any one of them silently broke thumbnail signing,
 * thumbnail upload, or orphan cleanup. Keep every derived-key formula
 * here so the write side and read side can never disagree.
 *
 * ── Media folders + content-addressed storage (RFC §5.3 / §11) ──
 * Derived artifacts (thumbnail / HLS ladder / optimized variants) are
 * authored ONCE PER BLOB and are therefore keyed by the CONTENT id, not the
 * file-entry id, going forward. The legacy entry-id formulae are RETAINED
 * (and still used by the signer's fallback) so the thousands of existing
 * objects already written at `thumbnails/media/<entryId>.jpg` keep resolving
 * after the additive migration — which moves NO objects. New blobs use the
 * `…ForContentId` helpers below.
 */

/** File extension used for every generated thumbnail (JPEG). */
export const THUMBNAIL_EXTENSION = 'jpg';

/**
 * LEGACY (entry-keyed) thumbnail key. Existing assets' thumbnails live here
 * (`thumbnails/media/<entryId>.jpg`) and the migration moves no objects, so
 * the signer must keep resolving this path for any pre-migration entry whose
 * `thumbnailUrl` was authored under it. New blobs use
 * {@link thumbnailKeyForContentId}.
 */
export function thumbnailKeyForMediaId(mediaId: string): string {
  return 'thumbnails/media/' + mediaId + '.' + THUMBNAIL_EXTENSION;
}

/**
 * Content-keyed thumbnail key — the canonical layout for blobs minted after
 * the content-addressed-storage migration. Authored once per blob; every
 * file-entry that soft-links the blob serves the same thumbnail object.
 */
export function thumbnailKeyForContentId(contentId: string): string {
  return 'thumbnails/content/' + contentId + '.' + THUMBNAIL_EXTENSION;
}

/** Content-keyed optimized-variant key (webp/avif at a fixed width). */
export function optimizedKeyForContentId(
  contentId: string,
  width: number,
  format: 'webp' | 'avif',
): string {
  return 'optimized/content/' + contentId + '/' + String(width) + 'w.' + format;
}

/** Content-keyed HLS master-manifest key. */
export function hlsMasterKeyForContentId(contentId: string): string {
  return 'transcoded/content/' + contentId + '/master.m3u8';
}

/** Content-keyed HLS rung key prefix (segments + child playlist live here). */
export function hlsRungPrefixForContentId(
  contentId: string,
  heightPx: number,
): string {
  return 'transcoded/content/' + contentId + '/' + String(heightPx) + 'p/';
}

/**
 * Stabilization 3.3 — key of the TOKEN-mode twin of an HLS manifest,
 * derived DETERMINISTICALLY from the raw manifest's key (no migration,
 * no per-request S3 probe):
 *
 *   `…/master.m3u8`   → `…/master-token.m3u8`
 *   `…/playlist.m3u8` → `…/playlist-token.m3u8`
 *
 * The twin is the same manifest with every child URI already rewritten to a
 * stable `/m/<token>/<key>` media-gateway URL, authored by the media worker
 * at transcode time when `MEDIA_DELIVERY=token` (see
 * `workers/media.processor.ts` + `hls-token-manifests.ts`).
 *
 * Collision safety: user uploads live under `raw/<orgId>/<mediaId>/…`
 * (`MediaService`), derived artifacts under `thumbnails/`, `optimized/`,
 * and `transcoded/` — only the media worker writes under `transcoded/`,
 * and its only basenames are `master.m3u8`, `playlist.m3u8`, and
 * `segment-*.ts`, so the `-token.m3u8` twin can never collide with an
 * existing object. Defensive: a key that somehow lacks the `.m3u8` suffix
 * gets the suffix appended, keeping the result unambiguous.
 */
export function hlsTokenManifestKey(manifestKey: string): string {
  return manifestKey.endsWith('.m3u8')
    ? manifestKey.slice(0, -'.m3u8'.length) + '-token.m3u8'
    : manifestKey + '-token.m3u8';
}

/**
 * Best-effort bucket-relative key from a stored object URL: drop scheme+host
 * and any query string, returning the path. Recovers a stored thumbnail's
 * object key from its `thumbnailUrl` — used by BOTH the blob-GC sweep (to
 * delete a backfilled blob's legacy entry-keyed thumbnail) and the URL signer
 * (to sign the ORIGINAL key when a new entry deduped onto a backfilled blob and
 * inherited its legacy thumbnail URL). Returns null when the input isn't
 * URL-shaped. Single source so both call sites recover keys identically.
 */
export function extractKeyFromUrl(url: string): string | null {
  if (url.length === 0) return null;
  try {
    const u = new URL(url);
    // Strip the leading '/'; the bucket may be the first path segment for
    // path-style endpoints, but deleting / signing a non-existent key is a
    // harmless no-op, so we keep the full path rather than guessing the bucket.
    const path = u.pathname.replace(/^\/+/, '');
    return path.length > 0 ? decodeURIComponent(path) : null;
  } catch {
    // Not a full URL — it may already be a bare key (older rows). Strip a query
    // if present and return as-is when it looks like a relative path.
    const q = url.indexOf('?');
    const bare = q === -1 ? url : url.slice(0, q);
    return bare.length > 0 && !bare.startsWith('http') ? bare : null;
  }
}

/**
 * Normalize a thumbnail object key recovered from a stored URL back to its
 * canonical bucket-RELATIVE form.
 *
 * {@link extractKeyFromUrl} returns the full URL path, which for a path-style
 * storage endpoint (MinIO serves `http://host/<bucket>/<key>`) includes the
 * bucket name as the LEADING segment — e.g. `signagecraft/thumbnails/media/
 * <id>.jpg`. That was harmless in presign mode (the bucket-prefixed path is
 * exactly what a path-style presigned GET expects), but in
 * MEDIA_DELIVERY=token mode the media-gateway prepends the bucket AGAIN when
 * it proxies to MinIO, so a key that already carries the bucket resolves to
 * `<bucket>/<bucket>/thumbnails/…` → 404 (every legacy thumbnail breaks).
 *
 * Every canonical thumbnail key begins at `thumbnails/` (see
 * {@link thumbnailKeyForMediaId} / {@link thumbnailKeyForContentId}), so
 * slicing from that marker drops any leading bucket/host segment while
 * leaving an already-relative key untouched. Idempotent.
 */
export function normalizeThumbnailKey(key: string): string {
  const i = key.indexOf('thumbnails/');
  return i > 0 ? key.slice(i) : key;
}

/**
 * Flatten the sparse `OptimizedImageVariants` manifest into a list of
 * S3 storage keys. Used by the blob-GC sweep to clean every variant the
 * optimizer wrote alongside a reclaimed blob's original object.
 *
 * Tolerates `null`/`undefined` (blobs pre-dating the optimizer or non-image
 * rows) and either sub-record being missing or empty.
 */
export function collectOptimizedVariantKeys(
  variants:
    | { webp?: Partial<Record<number, string>>; avif?: Partial<Record<number, string>> }
    | null
    | undefined,
): string[] {
  if (!variants) return [];
  const keys: string[] = [];
  const formatMaps: Array<Partial<Record<number, string>> | undefined> = [
    variants.webp,
    variants.avif,
  ];
  for (const widthMap of formatMaps) {
    if (!widthMap) continue;
    for (const value of Object.values(widthMap)) {
      if (typeof value === 'string' && value.length > 0) {
        keys.push(value);
      }
    }
  }
  return keys;
}
