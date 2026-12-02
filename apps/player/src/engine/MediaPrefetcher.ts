import type { ResolvedComposition } from '@vewport/shared-types';
import { logger } from '../utils/logger';

/**
 * NEXT-ITEM MEDIA PREFETCH (Stabilization 3.2).
 *
 * A playlist item's heavy media (a 40MB mp4, a 4K photo) historically hit
 * the network at the ADVANCE instant: the runner built item N+1's layer and
 * the browser only then fetched its media, so the first loop pass showed a
 * late decode (black video box / image pop-in) on every cut. The service
 * worker's runtime caches (see `vite.config.ts` → `workbox.runtimeCaching`:
 * CacheFirst for cross-origin images and mp4/webm, with `cacheKeyWillBeUsed`
 * plugins that strip the rotating `X-Amz-*` presign params from the cache
 * key) only warm through actual fetches — so the fix is simply to ISSUE
 * those fetches early: after item N commits, fetch item N+1's media URLs so
 * the responses land in the SW caches and the real playback request is a
 * disk hit.
 *
 * Design constraints, mirrored from the SW routes so no warm is ever wasted:
 *
 *  - Only URLs the SW would actually cache are fetched: cross-origin, with
 *    a pathname ending in one of the cached extensions (images:
 *    png/jpg/jpeg/svg/webp/gif/avif; media: mp4/webm) — plus OUR OWN HLS
 *    ladder (see below).
 *  - OUR OWN HLS ladder (the Sprint 3.1 capability / token-twin manifest
 *    shapes) IS warmed — at most ONE chain per batch: master manifest →
 *    LOWEST-bandwidth rung playlist → that rung's first
 *    {@link MAX_HLS_WARM_SEGMENTS} segments, every hop `mode: 'cors'`
 *    (the bodies must be readable to parse the next hop, and hls.js
 *    itself issues CORS requests — an opaque no-cors cache entry could
 *    never serve them). The Sprint 4.2 SW routes cache each hop
 *    (manifests NetworkFirst, segments CacheFirst) with no SW changes.
 *    EXTERNAL live HLS (livestream content) is still never warmed: a live
 *    playlist mutates every few seconds, so a stale copy buys a stall —
 *    the same reason the SW routes exclude it.
 *  - Fetches use `mode: 'no-cors'`, matching how the renderer's `<img>` /
 *    `<video>` elements request the same URLs (crossorigin is deliberately
 *    unset there — see `packages/renderer/src/elements/image.ts`). The SW
 *    caches the resulting opaque response (`cacheableResponse.statuses`
 *    includes 0), and the later element request matches it by the
 *    X-Amz-normalized cache key.
 *  - Videos are fetched WHOLE, not with a bounded Range request: workbox's
 *    `rangeRequests: true` adds a `cachedResponseWillBeUsed` plugin that
 *    only SERVES ranges by slicing an already-complete cached response. On
 *    the write path a ranged fetch returns a 206, which (a) the route's
 *    `cacheableResponse.statuses: [0, 200]` rejects and (b) `Cache.put()`
 *    itself refuses to store — so a partial warm would cache nothing.
 *    Contention with the playing item is bounded instead by the small
 *    concurrency cap, the one-item-ahead scope, and the abort-on-advance
 *    lifecycle the PlaylistRunner drives.
 *  - Dedupe and current-item exclusion compare X-Amz-normalized keys (the
 *    SW cache-key semantics), so two presigned variants of the same object
 *    count as one URL; the fetch itself always uses the ORIGINAL signed URL
 *    (the unsigned one would 403 at the bucket).
 */

/**
 * Pathname extensions the SW runtime caches accept — the union of the image
 * route and the media route in `vite.config.ts`. MUST stay in lockstep with
 * those two `urlPattern`s: warming anything else is pure wasted bandwidth
 * (the SW would fetch it and cache nothing).
 */
const CACHEABLE_MEDIA_PATH_RE =
  /\.(?:png|jpg|jpeg|svg|webp|gif|avif|mp4|webm)$/i;

/**
 * How many warm-up fetches run at once. Deliberately small: the prefetch
 * shares bandwidth with the CURRENTLY-PLAYING item's own streaming, and a
 * signage box is often on modest uplink. One item ahead × two lanes keeps
 * the pipe mostly free while still landing a typical item (video + poster +
 * a few images) well within its predecessor's dwell time.
 */
export const PREFETCH_CONCURRENCY = 2;

/**
 * How many leading segments of the chosen rung an HLS warm chain fetches.
 * Two 6s segments (`media.processor.ts` cuts `-hls_time 6`) give hls.js a
 * ~12s cushion at the advance instant on the CHEAPEST rung — enough for a
 * smooth first second while the live fetches take over, small enough
 * (single-digit MB) not to fight the playing item for the uplink.
 */
export const MAX_HLS_WARM_SEGMENTS = 2;

/** Guard rail for the recursive string walk over design/widget JSON. */
const MAX_WALK_DEPTH = 24;

/**
 * Fetch seam so specs can observe/abort warm-up requests without stubbing
 * the global. The default lazily resolves `globalThis.fetch` per call (a
 * worker try/catch absorbs environments without fetch).
 */
export type PrefetchFetch = (
  url: string,
  init: { mode: RequestMode; signal: AbortSignal },
) => Promise<unknown>;

export interface MediaPrefetcherOptions {
  /**
   * Live "the screen is offline" signal — the socket-lifecycle state the
   * owner already tracks (e.g. ContentRenderer's offline badge state). A
   * disconnected screen must not burn its (possibly metered / flapping)
   * link on warm-ups; `navigator.onLine === false` is additionally checked
   * internally. Defaults to "never offline".
   */
  isOffline?: () => boolean;
  /** Warm-up fetch concurrency cap. Defaults to {@link PREFETCH_CONCURRENCY}. */
  concurrency?: number;
  /** Test seam; defaults to `globalThis.fetch`. */
  fetchFn?: PrefetchFetch;
}

/**
 * The SW's `cacheKeyWillBeUsed` semantics: the same URL with the rotating
 * `X-Amz-*` presign params removed and — on `/media/player-hls/` capability
 * paths only — the rotating `org`/`exp`/`sig` capability params removed
 * (mirrors the SW manifest route's key plugin: they re-mint per resolve, so
 * leaving them in would make every rotation a distinct "URL" and defeat
 * both dedupe and current-item exclusion for HLS manifests; `key` survives
 * because it names WHICH rung playlist this is). Returns `null` for
 * anything that is not an absolute http(s) URL.
 *
 * Deliberately NOT `normalizeUrlForSignature` (content-signature.ts): the
 * signature truncates the WHOLE query on any X-Amz param, while the SW key
 * plugins delete only the rotating params and keep the rest — cache keys
 * must match the SW byte-for-byte, not the signature.
 */
function normalizedCacheKey(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  for (const key of [...parsed.searchParams.keys()]) {
    if (key.toLowerCase().startsWith('x-amz-')) parsed.searchParams.delete(key);
  }
  if (parsed.pathname.includes('/media/player-hls/')) {
    parsed.searchParams.delete('org');
    parsed.searchParams.delete('exp');
    parsed.searchParams.delete('sig');
  }
  return parsed.href;
}

/**
 * Whether `rawUrl` is one of OUR OWN HLS manifest shapes — the exact mirror
 * of the SW manifest route's `urlPattern` in `vite.config.ts` (capability
 * `/media/player-hls/` paths ending `.m3u8` or the extension-less
 * `/playlist` variant; token twins `/m/<token>/….m3u8`), constrained to
 * cross-origin absolute http(s) like every SW media route. External live
 * HLS (livestream content) deliberately does NOT match — warming a URL the
 * SW won't cache is pure wasted bandwidth, and a live playlist mutates
 * every few seconds anyway.
 */
function isOwnHlsManifestUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (
    typeof window !== 'undefined' &&
    parsed.origin === window.location.origin
  ) {
    return false;
  }
  const path = parsed.pathname;
  if (path.includes('/media/player-hls/')) {
    return /\.m3u8$/i.test(path) || path.endsWith('/playlist');
  }
  return /\.m3u8$/i.test(path) && path.startsWith('/m/');
}

/**
 * Whether an absolute URL resolved out of a rung playlist matches the SW
 * SEGMENT route (`vite.config.ts`): cross-origin `.ts`/`.m4s` with either a
 * `/m/` token path or a presigned `X-Amz-…` query. Pre-fetch guard for the
 * warm chain — a segment the SW won't store must not be fetched at all.
 */
function isWarmableHlsSegmentUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (
    typeof window !== 'undefined' &&
    parsed.origin === window.location.origin
  ) {
    return false;
  }
  if (!/\.(?:ts|m4s)$/i.test(parsed.pathname)) return false;
  if (parsed.pathname.startsWith('/m/')) return true; // token mode
  for (const key of [...parsed.searchParams.keys()]) {
    if (key.toLowerCase().startsWith('x-amz-')) return true; // presign mode
  }
  return false;
}

/**
 * The URI of the LOWEST-`BANDWIDTH` `#EXT-X-STREAM-INF` entry of a master
 * manifest, or `null` when none parses. The cheapest rung is deliberate:
 * the warm's job is a smooth FIRST second at the cut (hls.js starts low
 * and adapts up), and lowest-rung segments cost the least of the uplink
 * the playing item is streaming over right now.
 */
function lowestBandwidthRungUri(masterBody: string): string | null {
  const lines = masterBody.split(/\r?\n/);
  let best: { bandwidth: number; uri: string } | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!.trim();
    if (!line.startsWith('#EXT-X-STREAM-INF')) continue;
    const match = /BANDWIDTH=(\d+)/i.exec(line);
    const bandwidth = match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
    // Per RFC 8216 the variant URI is the next non-blank line; a tag there
    // means a malformed entry — skip it rather than guess.
    let uri: string | null = null;
    for (let j = i + 1; j < lines.length; j += 1) {
      const candidate = lines[j]!.trim();
      if (candidate.length === 0) continue;
      uri = candidate.startsWith('#') ? null : candidate;
      break;
    }
    if (uri === null) continue;
    if (best === null || bandwidth < best.bandwidth) {
      best = { bandwidth, uri };
    }
  }
  return best ? best.uri : null;
}

/** Every URI line (non-blank, non-tag) of a media playlist, in order. */
function playlistUriLines(playlistBody: string): string[] {
  return playlistBody
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
}

/** Whether the SW runtime caches would store a fetch of this URL at all. */
function isSwCacheable(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  // Both SW media routes are `!sameOrigin` — a same-origin URL would pass
  // through uncached, so warming it buys nothing.
  if (
    typeof window !== 'undefined' &&
    parsed.origin === window.location.origin
  ) {
    return false;
  }
  return CACHEABLE_MEDIA_PATH_RE.test(parsed.pathname);
}

/**
 * Depth-bounded recursive walk collecting every string in a JSON-shaped
 * value. Used for design canvases and widget configs, whose media URLs live
 * at arbitrary depths (fabric object `src`, variant sets, widget assets) —
 * the same shape-agnostic stance as the server's PlayerPayloadSigner, which
 * is exactly what signed these URLs on the way in.
 */
function walkStrings(
  node: unknown,
  visit: (value: string) => void,
  depth: number,
): void {
  if (depth > MAX_WALK_DEPTH || node === null || node === undefined) return;
  if (typeof node === 'string') {
    visit(node);
    return;
  }
  if (Array.isArray(node)) {
    for (const child of node) walkStrings(child, visit, depth + 1);
    return;
  }
  if (typeof node === 'object') {
    for (const value of Object.values(node as Record<string, unknown>)) {
      walkStrings(value, visit, depth + 1);
    }
  }
}

/**
 * The warm-eligible URL sets of one composition, each keyed by the
 * SW-normalized cache key (value = the original signed URL to fetch).
 */
export interface PrefetchableUrls {
  /** Progressive media — images + mp4/webm (the SW image/media routes). */
  progressive: Map<string, string>;
  /**
   * OUR OWN HLS master manifests (capability / token-twin shapes only —
   * external live HLS never appears here). Warmed via the manifest →
   * lowest-rung → first-segments chain, at most one per batch.
   */
  hlsManifests: Map<string, string>;
}

/**
 * Every SW-cacheable media URL in a resolved composition, keyed by the
 * SW-normalized cache key (value = the original signed URL to fetch).
 *
 * Content arms covered: `media` (url + video posterUrl into `progressive`;
 * the adaptive ladder's `hlsManifestUrl` into `hlsManifests` when it is one
 * of OUR delivery shapes), `design` (walked — fabric image src/variants),
 * `widget` (walked — config-carried assets) and the composition's
 * `audioTrack` url (only stored if its extension matches a cached route,
 * e.g. an .mp4 audio bed). `livestream`, `stream` and `embed` are exempt by
 * design: live/external content must never be warmed — a live playlist
 * mutates every few seconds, so a stale copy is a stall, not resilience
 * (mirrors the SW route exclusions).
 */
export function collectPrefetchableUrls(
  composition: ResolvedComposition,
): PrefetchableUrls {
  const progressive = new Map<string, string>();
  const hlsManifests = new Map<string, string>();
  const add = (raw: unknown): void => {
    if (typeof raw !== 'string' || raw.length === 0) return;
    if (!isSwCacheable(raw)) return;
    const key = normalizedCacheKey(raw);
    if (key === null || progressive.has(key)) return;
    progressive.set(key, raw);
  };
  const addHlsManifest = (raw: unknown): void => {
    if (typeof raw !== 'string' || raw.length === 0) return;
    if (!isOwnHlsManifestUrl(raw)) return;
    const key = normalizedCacheKey(raw);
    if (key === null || hlsManifests.has(key)) return;
    hlsManifests.set(key, raw);
  };

  for (const placement of composition.placements) {
    const content = placement.content;
    switch (content.kind) {
      case 'media': {
        add(content.url);
        add(content.posterUrl);
        // Adaptive ladder (Sprint 3.1): the master manifest is the entry
        // point of the whole HLS tree — warm-eligible only when it is one
        // of OUR delivery shapes (i.e. the SW manifest route would cache
        // it). An external URL that somehow lands here is dropped.
        addHlsManifest(content.hlsManifestUrl);
        break;
      }
      case 'design': {
        if (content.design) walkStrings(content.design, add, 0);
        break;
      }
      case 'widget': {
        walkStrings(content.config, add, 0);
        break;
      }
      case 'livestream':
      case 'embed':
      case 'stream': {
        // Live / external — never warmed: external live HLS mutates every
        // few seconds; replaying a stale copy is a stall, not resilience.
        break;
      }
      default: {
        // Exhaustiveness guard — a new content arm without a decision here
        // is a compile error rather than a silently un-warmed media kind.
        const exhaustive: never = content;
        void exhaustive;
      }
    }
  }
  if (composition.audioTrack) add(composition.audioTrack.url);
  return { progressive, hlsManifests };
}

/**
 * Warms ONE upcoming composition's media into the SW runtime caches. Owned
 * and driven by the PlaylistRunner: `prefetch()` at each item commit (which
 * implicitly aborts the previous batch), `abort()` at every play initiation
 * and on dispose. At most one batch is ever in flight.
 */
export class MediaPrefetcher {
  private readonly isOffline: () => boolean;
  private readonly concurrency: number;
  private readonly fetchFn: PrefetchFetch;
  private controller: AbortController | null = null;

  constructor(options: MediaPrefetcherOptions = {}) {
    this.isOffline = options.isOffline ?? ((): boolean => false);
    this.concurrency = Math.max(1, options.concurrency ?? PREFETCH_CONCURRENCY);
    this.fetchFn =
      options.fetchFn ??
      ((
        url: string,
        init: { mode: RequestMode; signal: AbortSignal },
      ): Promise<unknown> => globalThis.fetch(url, init));
  }

  /**
   * Start warming `next`'s media. URLs also present in `playing` (compared
   * by SW-normalized cache key, so a rotated presign/capability variant of
   * a shared asset is excluded too) are excluded — the on-screen item's own
   * media is being streamed RIGHT NOW and re-fetching it would compete with
   * that very playback. Any previous batch is aborted first, so the one-
   * item-ahead bound holds structurally. Skips entirely while offline
   * (socket signal or `navigator.onLine === false`).
   */
  prefetch(
    next: ResolvedComposition,
    playing: ResolvedComposition | null,
  ): void {
    this.abort();
    const browserOffline =
      typeof navigator !== 'undefined' && navigator.onLine === false;
    if (browserOffline || this.isOffline()) {
      logger.debug(
        '[sc-player] MediaPrefetcher: skipped (offline) for composition ' +
          next.id,
      );
      return;
    }

    const candidates = collectPrefetchableUrls(next);
    if (playing) {
      const playingUrls = collectPrefetchableUrls(playing);
      for (const key of playingUrls.progressive.keys()) {
        candidates.progressive.delete(key);
      }
      for (const key of playingUrls.hlsManifests.keys()) {
        candidates.hlsManifests.delete(key);
      }
    }
    // At most ONE HLS chain per batch: a chain alone is ~4 fetches (master
    // + rung playlist + MAX_HLS_WARM_SEGMENTS segments) on the shared
    // 2-lane pool, and the warm competes with the PLAYING item's own
    // streaming on modest uplinks — a second manifest would double that
    // for the rarest case (two distinct HLS videos in one composition).
    const hlsManifest: string | null =
      candidates.hlsManifests.size > 0
        ? [...candidates.hlsManifests.values()][0]!
        : null;
    if (candidates.progressive.size === 0 && hlsManifest === null) return;

    const urls = [...candidates.progressive.values()];
    const controller = new AbortController();
    this.controller = controller;
    logger.debug(
      '[sc-player] MediaPrefetcher: warming ' +
        urls.length +
        ' url(s)' +
        (hlsManifest !== null ? ' + 1 HLS manifest chain' : '') +
        ' for composition ' +
        next.id,
    );
    void this.run(urls, hlsManifest, controller);
  }

  /** Abort the in-flight batch, if any. Idempotent. */
  abort(): void {
    const controller = this.controller;
    if (controller === null) return;
    this.controller = null;
    controller.abort();
    logger.debug('[sc-player] MediaPrefetcher: aborted in-flight warm-up');
  }

  /** Test-only: whether a warm-up batch is currently in flight. */
  isActive(): boolean {
    return this.controller !== null;
  }

  private async run(
    urls: readonly string[],
    hlsManifest: string | null,
    controller: AbortController,
  ): Promise<void> {
    // One task per progressive URL, plus (optionally) ONE HLS warm chain —
    // all drawn from the SAME lane pool so the concurrency cap bounds every
    // warm fetch, HLS included.
    const tasks: Array<() => Promise<void>> = urls.map(
      (url) => async (): Promise<void> => {
        // no-cors: matches the renderer's element requests (crossorigin
        // unset), so the SW stores the same opaque response the real
        // playback fetch will match. The response body is never read —
        // the side effect (SW cache.put) is the whole point.
        await this.fetchFn(url, {
          mode: 'no-cors',
          signal: controller.signal,
        });
      },
    );
    if (hlsManifest !== null) {
      tasks.push(() => this.warmHlsChain(hlsManifest, controller.signal));
    }

    let cursor = 0;
    let succeeded = 0;
    let failed = 0;
    const worker = async (): Promise<void> => {
      while (!controller.signal.aborted) {
        const index = cursor;
        cursor += 1;
        if (index >= tasks.length) return;
        try {
          await tasks[index]!();
          succeeded += 1;
        } catch {
          // Abort or network error — warming is strictly best-effort; the
          // real playback fetch remains the source of truth.
          failed += 1;
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(this.concurrency, tasks.length) }, () =>
        worker(),
      ),
    );
    if (controller.signal.aborted) return; // abort() already logged
    if (this.controller === controller) this.controller = null;
    logger.debug(
      '[sc-player] MediaPrefetcher: done (' +
        succeeded +
        ' warmed, ' +
        failed +
        ' failed)',
    );
  }

  /**
   * Warm ONE adaptive ladder end-to-end, exactly as far as a cold advance
   * needs: master manifest → LOWEST-bandwidth rung playlist → that rung's
   * first {@link MAX_HLS_WARM_SEGMENTS} segments.
   *
   * Every hop uses `mode: 'cors'` — REQUIRED, not stylistic: the manifest
   * bodies must be readable to parse the next hop, and hls.js itself issues
   * CORS requests (an opaque no-cors cached response could never serve
   * them). The `/m/` gateway ships `ACAO *` (Sprint 3.3 hardening) and the
   * capability routes already serve hls.js today, so the CORS playback
   * needs is the CORS the warm uses; a deployment missing it fails the warm
   * silently and playback is unaffected (it could not have played HLS
   * anyway). URI resolution goes through `new URL(uri, base)` because
   * capability masters emit RELATIVE `playlist?…` URIs while token masters
   * carry absolute `/m/` URLs. Strictly best-effort: any failed / aborted /
   * unparseable step ends the chain silently.
   */
  private async warmHlsChain(
    masterUrl: string,
    signal: AbortSignal,
  ): Promise<void> {
    const masterBody = await this.fetchTextCors(masterUrl, signal);
    if (masterBody === null || signal.aborted) return;

    const rungUri = lowestBandwidthRungUri(masterBody);
    if (rungUri === null) return;
    let rungUrl: string;
    try {
      rungUrl = new URL(rungUri, masterUrl).href;
    } catch {
      return;
    }
    const rungBody = await this.fetchTextCors(rungUrl, signal);
    if (rungBody === null || signal.aborted) return;

    let warmed = 0;
    for (const line of playlistUriLines(rungBody)) {
      if (warmed >= MAX_HLS_WARM_SEGMENTS) break;
      if (signal.aborted) return;
      let segmentUrl: string;
      try {
        segmentUrl = new URL(line, rungUrl).href;
      } catch {
        continue;
      }
      // Pre-fetch guard: only segments the SW segment route would store —
      // anything else is wasted bandwidth the SW would not cache.
      if (!isWarmableHlsSegmentUrl(segmentUrl)) continue;
      try {
        await this.fetchFn(segmentUrl, { mode: 'cors', signal });
        warmed += 1;
      } catch {
        // Abort or network error mid-chain — stop; best-effort only.
        return;
      }
    }
  }

  /**
   * CORS fetch + body read; `null` on ANY failure (network, abort, opaque /
   * body-less response) so the chain degrades silently.
   */
  private async fetchTextCors(
    url: string,
    signal: AbortSignal,
  ): Promise<string | null> {
    try {
      const res = await this.fetchFn(url, { mode: 'cors', signal });
      if (
        res !== null &&
        typeof res === 'object' &&
        typeof (res as { text?: unknown }).text === 'function'
      ) {
        const body: unknown = await (
          res as { text: () => Promise<unknown> }
        ).text();
        return typeof body === 'string' ? body : null;
      }
      return null;
    } catch {
      return null;
    }
  }
}
