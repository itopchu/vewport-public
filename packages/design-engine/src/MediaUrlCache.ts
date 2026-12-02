import type { OptimizedImageVariants } from '@vewport/shared-types';

/**
 * Result of fetching a fresh signed URL pair from the API. `expiresAt`
 * is a unix-millis timestamp. `thumbnailUrl` is `null` when no
 * server-side thumbnail exists. `optimizedVariants` mirrors the
 * freshly-signed webp/avif manifest (`undefined` for non-image assets or
 * sources below the optimizer's floor) — Preview-tier program W3 threads
 * it through so a long-lived designer session's periodic refresh
 * (`DesignEngine.applyMediaUrlRefresh`) can keep re-picking a display
 * variant instead of reverting the canvas pixel buffer to the full
 * original on every TTL rotation.
 */
export interface SignedMediaUrlResult {
  url: string;
  thumbnailUrl: string | null;
  optimizedVariants?: OptimizedImageVariants;
  expiresAt: number;
}

export interface SignedMediaUrlFetcher {
  (mediaId: string): Promise<SignedMediaUrlResult>;
}

export interface MediaUrlCacheOptions {
  /**
   * Calls `GET /v1/media/:id/url` (or any equivalent backend). The
   * design-engine package is React-free, so the host application
   * injects this — see `createSignedMediaUrlFetcher` in apps/web.
   */
  fetcher: SignedMediaUrlFetcher;
  /**
   * Milliseconds before `expiresAt` to schedule the next refresh.
   * Default 60 s. Lower values give a tighter safety margin at the
   * cost of more refresh requests.
   */
  refreshLeadMs?: number;
  /**
   * Delay before retrying a failed refresh. Default 30 s. The cache
   * never gives up on a refresh — it just keeps trying so a transient
   * network blip during the middle of the night recovers on its own.
   */
  retryDelayMs?: number;
  /**
   * Called whenever a refresh produces a new URL pair. The host wires
   * this into a fabric-walk that rebinds any element with a matching
   * `data.mediaId`.
   */
  onRefresh?: (mediaId: string, result: SignedMediaUrlResult) => void;
  /**
   * Called whenever a fetch or refresh fails. The cache does NOT clear
   * the prior URL on error — surrounding UI keeps rendering the most
   * recent value while the cache retries in the background.
   */
  onError?: (mediaId: string, error: Error) => void;
}

interface CacheEntry {
  url: string;
  thumbnailUrl: string | null;
  optimizedVariants?: OptimizedImageVariants;
  expiresAt: number;
  refCount: number;
  refreshTimer: ReturnType<typeof setTimeout> | null;
}

/**
 * Non-React companion to {@link useSignedMediaUrl}. Used by the
 * design-engine to keep canvas-bound media URLs fresh across long
 * editor sessions that outlive the 1 h signed-URL TTL.
 *
 * Surface:
 *
 *  - `acquire(mediaId)` — fetch (or reuse) the URL and bump the
 *    refcount. Every `acquire()` must be matched by exactly one
 *    `release()`.
 *  - `seed(mediaId, …)` — pre-populate the cache with a URL the host
 *    already has, so the next refresh fires when *that* URL would
 *    expire, not 60 s sooner.
 *  - `peek(mediaId)` — synchronous read of the current URL, no fetch.
 *
 * Refresh schedule: `setTimeout(refresh, expiresAt - now - refreshLeadMs)`.
 * On success, `onRefresh` fires and the next timer is scheduled. On
 * failure, `onError` fires and a retry is scheduled `retryDelayMs`
 * later — the prior URL stays in the cache so callers don't see a
 * flash of broken state.
 *
 * Concurrency: the cache deduplicates in-flight `acquire()` calls by
 * mediaId so a designer canvas with five copies of the same image
 * triggers a single network request. The deduplication is also
 * exposed to TanStack-Query-backed fetchers via the shared queryKey
 * on the host side.
 */
export class MediaUrlCache {
  private readonly fetcher: SignedMediaUrlFetcher;
  private readonly refreshLeadMs: number;
  private readonly retryDelayMs: number;
  private readonly onRefresh?: (mediaId: string, result: SignedMediaUrlResult) => void;
  private readonly onError?: (mediaId: string, error: Error) => void;

  private readonly entries = new Map<string, CacheEntry>();
  private readonly pending = new Map<string, Promise<SignedMediaUrlResult>>();
  private disposed = false;

  constructor(options: MediaUrlCacheOptions) {
    this.fetcher = options.fetcher;
    this.refreshLeadMs = options.refreshLeadMs ?? 60_000;
    this.retryDelayMs = options.retryDelayMs ?? 30_000;
    this.onRefresh = options.onRefresh;
    this.onError = options.onError;
  }

  /**
   * Fetch (or reuse) the signed URLs for `mediaId` and bump the
   * refcount. The caller MUST pair this with exactly one `release()`
   * when the binding goes away (element deleted, design unloaded,
   * canvas disposed) or the cache will keep refreshing forever.
   */
  async acquire(mediaId: string): Promise<SignedMediaUrlResult> {
    if (this.disposed) {
      throw new Error('MediaUrlCache: acquire() called after dispose()');
    }
    const existing = this.entries.get(mediaId);
    if (existing) {
      existing.refCount += 1;
      return {
        url: existing.url,
        thumbnailUrl: existing.thumbnailUrl,
        optimizedVariants: existing.optimizedVariants,
        expiresAt: existing.expiresAt,
      };
    }
    const result = await this.fetchDeduped(mediaId);
    if (this.disposed) return result;
    this.storeEntry(mediaId, result, /* refCountDelta */ 1);
    return result;
  }

  /**
   * Drop one refcount. The cache discards the entry (and its refresh
   * timer) the moment the count hits zero, which is the right thing to
   * do because no surrounding view is still rendering the URL.
   */
  release(mediaId: string): void {
    const entry = this.entries.get(mediaId);
    if (!entry) return;
    entry.refCount -= 1;
    if (entry.refCount <= 0) {
      if (entry.refreshTimer) clearTimeout(entry.refreshTimer);
      this.entries.delete(mediaId);
    }
  }

  /**
   * Seed the cache with a URL pair the host already has (typically the
   * one in the asset DTO). Bumps the refcount by one so callers can
   * pair it with `release(mediaId)` exactly like `acquire()`.
   */
  seed(
    mediaId: string,
    url: string,
    thumbnailUrl: string | null,
    expiresAt: number,
    optimizedVariants?: OptimizedImageVariants,
  ): void {
    if (this.disposed) return;
    const existing = this.entries.get(mediaId);
    if (existing) {
      existing.refCount += 1;
      // Only widen the freshness window — never let a seed shorten it.
      if (expiresAt > existing.expiresAt) {
        existing.url = url;
        existing.thumbnailUrl = thumbnailUrl;
        existing.optimizedVariants = optimizedVariants;
        existing.expiresAt = expiresAt;
        if (existing.refreshTimer) clearTimeout(existing.refreshTimer);
        this.scheduleRefresh(mediaId);
      }
      return;
    }
    this.storeEntry(
      mediaId,
      { url, thumbnailUrl, optimizedVariants, expiresAt },
      /* refCountDelta */ 1,
    );
  }

  /**
   * Synchronous read of the current URL pair. Returns `null` when the
   * cache has never fetched the asset — callers should fall back to
   * the URL in the asset DTO.
   */
  peek(mediaId: string): SignedMediaUrlResult | null {
    const entry = this.entries.get(mediaId);
    if (!entry) return null;
    return {
      url: entry.url,
      thumbnailUrl: entry.thumbnailUrl,
      optimizedVariants: entry.optimizedVariants,
      expiresAt: entry.expiresAt,
    };
  }

  /**
   * Force a refresh now and return the result. Used by tests and by
   * the engine's "design just loaded, repaint everything" path.
   */
  async refreshNow(mediaId: string): Promise<SignedMediaUrlResult | null> {
    const entry = this.entries.get(mediaId);
    if (!entry) return null;
    if (entry.refreshTimer) {
      clearTimeout(entry.refreshTimer);
      entry.refreshTimer = null;
    }
    return this.refresh(mediaId);
  }

  /** Stop every refresh timer and clear the cache. Idempotent. */
  dispose(): void {
    this.disposed = true;
    for (const entry of this.entries.values()) {
      if (entry.refreshTimer) clearTimeout(entry.refreshTimer);
    }
    this.entries.clear();
    this.pending.clear();
  }

  // ---- Internals --------------------------------------------------

  private async fetchDeduped(mediaId: string): Promise<SignedMediaUrlResult> {
    const inflight = this.pending.get(mediaId);
    if (inflight) return inflight;
    const promise = this.fetcher(mediaId)
      .catch((err: unknown) => {
        const error = err instanceof Error ? err : new Error(String(err));
        this.onError?.(mediaId, error);
        throw error;
      })
      .finally(() => {
        this.pending.delete(mediaId);
      });
    this.pending.set(mediaId, promise);
    return promise;
  }

  private storeEntry(
    mediaId: string,
    result: SignedMediaUrlResult,
    refCountDelta: number,
  ): void {
    const existing = this.entries.get(mediaId);
    const refCount = (existing?.refCount ?? 0) + refCountDelta;
    if (existing?.refreshTimer) clearTimeout(existing.refreshTimer);
    this.entries.set(mediaId, {
      url: result.url,
      thumbnailUrl: result.thumbnailUrl,
      optimizedVariants: result.optimizedVariants,
      expiresAt: result.expiresAt,
      refCount,
      refreshTimer: null,
    });
    this.scheduleRefresh(mediaId);
  }

  private scheduleRefresh(mediaId: string): void {
    if (this.disposed) return;
    const entry = this.entries.get(mediaId);
    if (!entry) return;
    const delay = Math.max(
      // Clock skew protection — never schedule sooner than 5 s.
      5_000,
      entry.expiresAt - Date.now() - this.refreshLeadMs,
    );
    entry.refreshTimer = setTimeout(() => {
      void this.refresh(mediaId);
    }, delay);
  }

  private async refresh(mediaId: string): Promise<SignedMediaUrlResult | null> {
    if (this.disposed) return null;
    const entry = this.entries.get(mediaId);
    if (!entry || entry.refCount <= 0) return null;
    try {
      const result = await this.fetchDeduped(mediaId);
      if (this.disposed) return result;
      const current = this.entries.get(mediaId);
      if (!current) return result;
      current.url = result.url;
      current.thumbnailUrl = result.thumbnailUrl;
      current.optimizedVariants = result.optimizedVariants;
      current.expiresAt = result.expiresAt;
      this.scheduleRefresh(mediaId);
      this.onRefresh?.(mediaId, result);
      return result;
    } catch {
      // onError already fired inside fetchDeduped — schedule a retry
      // and keep the prior URL in place so the canvas doesn't flicker.
      const current = this.entries.get(mediaId);
      if (current) {
        current.refreshTimer = setTimeout(() => {
          void this.refresh(mediaId);
        }, this.retryDelayMs);
      }
      return null;
    }
  }
}
