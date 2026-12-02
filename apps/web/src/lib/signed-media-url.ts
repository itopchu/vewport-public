import type { QueryClient } from '@tanstack/react-query';
import type { OptimizedImageVariants } from '@vewport/shared-types';
import { apiGet, ApiError } from './api-client';

/**
 * Shape returned by `GET /v1/media/:id/url`. `expiresAt` is a unix-ms
 * timestamp of when the URLs stop being valid. `thumbnailUrl` is `null`
 * for assets that never had a server-side thumbnail (e.g. videos that
 * failed the first transcode pass, or non-image types). `optimizedVariants`
 * mirrors the list/detail endpoints' manifest, freshly re-signed —
 * `undefined` for non-image assets or sources below the optimizer's floor,
 * matching `MediaAsset['optimizedVariants']`.
 */
export interface SignedMediaUrl {
  url: string;
  thumbnailUrl: string | null;
  optimizedVariants?: OptimizedImageVariants;
  expiresAt: number;
}

/**
 * TanStack Query key for a per-asset signed-URL fetch. Kept here so the
 * React hook and the non-React `MediaUrlCache` use the same identity
 * and benefit from a single in-flight request per (mediaId).
 */
export function signedMediaUrlQueryKey(mediaId: string): readonly unknown[] {
  return ['signed-media-url', mediaId] as const;
}

/**
 * Refresh window: how many ms before `expiresAt` we re-fetch. 60s
 * gives the network enough room on a slow connection without burning a
 * meaningful chunk of the 1h TTL on a no-op refresh.
 */
export const SIGNED_MEDIA_URL_REFRESH_LEAD_MS = 60_000;

/**
 * Plain fetcher for adjacent modules that don't want a queryClient. The
 * hook layer goes through {@link signedMediaUrlQueryKey} so concurrent
 * components share a request; this function is for the rare caller
 * that just needs the URL once (e.g. paste-as-link flows).
 */
export async function fetchSignedMediaUrl(
  mediaId: string,
  signal?: AbortSignal,
): Promise<SignedMediaUrl> {
  return apiGet<SignedMediaUrl>(`/media/${mediaId}/url`, { signal });
}

/**
 * Build a queryClient-backed fetcher used by the non-React
 * {@link MediaUrlCache} living in the design-engine. Routing the fetch
 * through {@link QueryClient.fetchQuery} keeps the cache deduplicated
 * with the React {@link useSignedMediaUrl} hook so that a designer
 * canvas and a media-library card looking at the same asset share a
 * single in-flight request.
 */
export function createSignedMediaUrlFetcher(
  queryClient: QueryClient,
): (mediaId: string) => Promise<SignedMediaUrl> {
  return (mediaId: string): Promise<SignedMediaUrl> =>
    queryClient.fetchQuery({
      queryKey: signedMediaUrlQueryKey(mediaId),
      queryFn: ({ signal }) => fetchSignedMediaUrl(mediaId, signal),
      // staleTime: 0 — the cache manages its own refresh schedule. We
      // ask the queryClient to give us a value but never to consider
      // it stale on its own; refreshes are driven by setTimeout in
      // MediaUrlCache, not by query-level staleness checks.
      staleTime: 0,
    });
}

/**
 * Narrow guard for the 403 the API returns when the caller doesn't own
 * the asset (post-Phase-4a). Surfaces in the UI as a localized
 * "unavailable" placeholder rather than a broken-image icon.
 */
export function isMediaForbidden(err: unknown): boolean {
  return err instanceof ApiError && err.status === 403;
}

/**
 * Narrow guard for the 404 the API returns when the asset has been
 * deleted (or never existed). Treated by the UI the same way as 403 —
 * the caller no longer has access — to avoid leaking "exists but
 * forbidden" vs "does not exist" through error messaging.
 */
export function isMediaMissing(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404;
}
