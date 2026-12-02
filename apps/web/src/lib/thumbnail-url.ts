import { env } from '@/lib/env';

/**
 * Resolve a stored thumbnail URL for display.
 *
 * Design/composition/video-wall thumbnails are served by the API as a relative
 * `/uploads/thumbnails/...` path (LocalThumbnailStorage). In production the web
 * app (e.g. app.vewport.com) and the API (api.vewport.com) are different
 * origins, so a relative `/uploads` URL would resolve against the WEB origin and
 * 404. Prefix it with the API origin (env.apiBaseUrl minus the trailing `/v1`)
 * so the image loads cross-origin. Absolute URLs (signed media, http(s)) and
 * data/blob URLs pass through unchanged. `null`/empty → `null`.
 *
 * Pass `version` (e.g. the entity's `updatedAt` or `currentVersion`) to append
 * a cache-busting `v=` query param. The server thumbnail URL is otherwise stable
 * across re-saves, so without this the browser keeps showing the cached image
 * after an edit. Only apply this to server thumbnails — never to client-rendered
 * object/data/blob URLs, which already change identity per render.
 *
 * The version is intentionally skipped for any URL that already carries a query
 * string. Signed media URLs (presigned S3/MinIO GETs) sign their query params,
 * so appending `&v=` invalidates the SigV4 signature and the object 403s — this
 * was the "PNGs don't show in composition previews" bug. Such URLs are already
 * unique per signing, so a cache-bust would be pointless regardless; only the
 * stable `/uploads/...` server thumbnails (no query) actually need it.
 */
export function resolveThumbnailUrl(
  url: string | null | undefined,
  version?: string | number | null,
): string | null {
  if (!url) return null;

  const withVersion = (resolved: string): string => {
    if (version === undefined || version === null) return resolved;
    if (resolved.includes('?')) return resolved;
    return resolved + '?v=' + encodeURIComponent(String(version));
  };

  if (/^(blob:|data:)/i.test(url)) return url;
  if (/^https?:/i.test(url)) return withVersion(url);
  if (url.startsWith('/uploads')) {
    const apiOrigin = env.apiBaseUrl.replace(/\/v1$/, '');
    return withVersion(apiOrigin + url);
  }
  return withVersion(url);
}
