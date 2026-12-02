'use client';

import { useQuery } from '@tanstack/react-query';
import type { OptimizedImageVariants } from '@vewport/shared-types';
import {
  fetchSignedMediaUrl,
  isMediaForbidden,
  isMediaMissing,
  SIGNED_MEDIA_URL_REFRESH_LEAD_MS,
  signedMediaUrlQueryKey,
  type SignedMediaUrl,
} from '@/lib/signed-media-url';

export interface UseSignedMediaUrlResult {
  /**
   * The most recent main URL for the asset. Renders the optional
   * `initialUrl` (the signed URL the surrounding API response already
   * carries) during the first fetch so the UI never blanks out while a
   * refresh is in flight.
   */
  url: string | null;
  /**
   * The most recent thumbnail URL for the asset. `null` when the asset
   * has no server-side thumbnail (videos that failed transcode, audio,
   * etc.). Initial value taken from `initialThumbnailUrl` until the
   * first fetch returns.
   */
  thumbnailUrl: string | null;
  /**
   * The most recent optimized-variant manifest for the asset (freshly
   * re-signed on each refresh), so a small-tier consumer like `MediaCard`
   * keeps serving the cheap WebP rung instead of falling back to a stale
   * (by then expired) variant URL once the 1h TTL rolls over. `undefined`
   * for non-image assets / sources below the optimizer's floor — same
   * convention as `MediaAsset['optimizedVariants']`. Initial value taken
   * from `initialOptimizedVariants` until the first fetch returns.
   */
  optimizedVariants: OptimizedImageVariants | undefined;
  /** True while the first fetch is in flight (no URL is available). */
  isLoading: boolean;
  /**
   * Error from the most recent fetch, if any. 403/404 are reported via
   * {@link forbidden} instead so callers can render the
   * "no-longer-accessible" placeholder without inspecting status codes.
   */
  error: Error | null;
  /**
   * True when the caller no longer has access to the asset (403) or the
   * asset has been deleted (404). Treat both the same way in the UI —
   * a localized "unavailable" placeholder, not a broken-image icon.
   */
  forbidden: boolean;
}

export interface UseSignedMediaUrlOptions {
  /**
   * Initial main URL — typically the signed URL that came back with
   * the parent list/findOne response. Rendered while the first refresh
   * is in flight so cards don't flash blank.
   */
  initialUrl?: string | null;
  /** Initial thumbnail URL. Same role as {@link initialUrl}. */
  initialThumbnailUrl?: string | null;
  /**
   * Initial optimized-variant manifest — typically `asset.optimizedVariants`
   * from the parent list/findOne response. Same role as {@link initialUrl}:
   * rendered until the first refresh returns its own (freshly re-signed) copy.
   */
  initialOptimizedVariants?: OptimizedImageVariants;
  /**
   * Skip the fetch entirely. Useful when the parent doesn't yet know
   * the mediaId (mediaId = null) but still wants a single hook call
   * site for consistency.
   */
  enabled?: boolean;
}

/**
 * Refresh the signed URLs for a single media asset.
 *
 * Phase 6 of the per-client-ownership overhaul: signed URLs expire 1h
 * after they're issued, which breaks any long-lived view (the designer
 * canvas, the media library left open in a tab, an asset-picker modal
 * still open after lunch). This hook fetches `/v1/media/:id/url`,
 * caches it via TanStack Query (keyed on mediaId so concurrent
 * consumers share one request), and re-fetches
 * {@link SIGNED_MEDIA_URL_REFRESH_LEAD_MS} ms before expiry so the URL
 * the surrounding component renders is always fresh.
 *
 * Pass `mediaId === null` to opt out — the hook returns the initial
 * URLs verbatim with `isLoading: false`. This is the right call site
 * for non-media-asset thumbnails (template render snapshots, design
 * previews) which need their own refresh story.
 */
export function useSignedMediaUrl(
  mediaId: string | null,
  options: UseSignedMediaUrlOptions = {},
): UseSignedMediaUrlResult {
  const {
    initialUrl = null,
    initialThumbnailUrl = null,
    initialOptimizedVariants = undefined,
    enabled = true,
  } = options;

  const query = useQuery<SignedMediaUrl, Error>({
    queryKey: mediaId ? signedMediaUrlQueryKey(mediaId) : ['signed-media-url', 'disabled'],
    queryFn: ({ signal }) => {
      if (!mediaId) {
        throw new Error('useSignedMediaUrl: queryFn called without a mediaId');
      }
      return fetchSignedMediaUrl(mediaId, signal);
    },
    enabled: enabled && Boolean(mediaId),
    // Drive the refresh-before-expiry schedule off the data itself.
    // TanStack treats stale queries as eligible for re-fetch, and we
    // mount with `refetchInterval` set to (expiresAt - now - lead).
    // The first run uses Infinity because we have no expiresAt yet;
    // once the first fetch settles, the function below recomputes the
    // interval from the freshly stored result.
    refetchInterval: (q) => {
      const data = q.state.data;
      if (!data) return false;
      const delta = data.expiresAt - Date.now() - SIGNED_MEDIA_URL_REFRESH_LEAD_MS;
      // Never schedule sooner than 5 seconds — protects against a
      // clock-skew scenario where the server stamps an `expiresAt` in
      // the near past and we'd otherwise hot-loop the endpoint.
      return Math.max(5_000, delta);
    },
    refetchIntervalInBackground: true,
    // 403/404 are terminal — retrying would just burn quota and the
    // user is going to see the "unavailable" placeholder either way.
    retry: (failureCount, err) => {
      if (isMediaForbidden(err) || isMediaMissing(err)) return false;
      return failureCount < 1;
    },
    staleTime: Infinity,
  });

  const data = query.data ?? null;
  const queryError = query.error ?? null;
  const forbidden = queryError
    ? isMediaForbidden(queryError) || isMediaMissing(queryError)
    : false;

  return {
    url: data?.url ?? initialUrl,
    thumbnailUrl: data?.thumbnailUrl ?? initialThumbnailUrl,
    optimizedVariants: data?.optimizedVariants ?? initialOptimizedVariants,
    // We only block UI on the FIRST fetch (no cached data yet). Later
    // refreshes happen in the background and the previous URL stays
    // rendered until the new one arrives.
    isLoading: !data && query.isPending && enabled && Boolean(mediaId),
    error: forbidden ? null : queryError,
    forbidden,
  };
}
