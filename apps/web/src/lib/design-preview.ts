import type {
  Design,
  DesignData,
  OptimizedImageVariants,
} from '@vewport/shared-types';
import { getMedia } from '@/lib/media-api';
import {
  collectMediaRefs,
  type MediaRef,
} from '@/components/designer/canvas-media-refresh';

/**
 * Client-side preview rendering for designs that have no stored
 * thumbnail (e.g. seeded demo designs, or designs never opened in the
 * editor since the on-save capture shipped). The real on-save pipeline
 * (`useThumbnailCapture`) still produces server thumbnails for edited
 * designs; this is the gap-filler so EVERY card shows real content
 * instead of a placeholder icon, and it powers the Icons view mode.
 *
 * Renders `canvasData` off-screen via the DesignEngine (the only
 * sanctioned way to touch Fabric from the app) and hands back an
 * object URL. The engine bundle is heavy, so it is dynamically
 * imported on first use and never weighs down the list page's initial
 * payload.
 */

type CacheEntry = { url: string; promise?: never } | { promise: Promise<string | null>; url?: never };

/**
 * Hard cap on retained rendered previews. Each resolved entry pins a
 * JPEG blob in memory via its object URL; an uncapped cache on a
 * long-lived dashboard session (scroll a big library, edit designs so
 * `updatedAt` mints new keys) accumulates those blobs indefinitely and
 * is a real "gets heavy after a while" leak. 64 covers any realistic
 * on-screen + recently-scrolled set with room to spare. When the cap is
 * exceeded the oldest *resolved* entry is evicted and its object URL is
 * revoked so the underlying blob is freed.
 */
const MAX_CACHE_ENTRIES = 64;

// Keyed by design id + updatedAt so an edited design re-renders, but
// scrolling a long list never re-renders the same unchanged design.
// Map iteration order is insertion order, which gives us a cheap LRU-ish
// eviction (oldest-inserted first) without a separate structure.
const cache = new Map<string, CacheEntry>();

function cacheKey(design: Pick<Design, 'id' | 'updatedAt'>): string {
  return `${design.id}@${design.updatedAt}`;
}

/** Design id portion of a `${id}@${updatedAt}` cache key. */
function designIdOf(key: string): string {
  const at = key.lastIndexOf('@');
  return at >= 0 ? key.slice(0, at) : key;
}

/**
 * Revoke the object URL a resolved entry holds, if any. Safe on
 * promise-only (still-rendering) entries — they have no URL yet.
 */
function revokeEntry(entry: CacheEntry | undefined): void {
  if (entry?.url) {
    try {
      URL.revokeObjectURL(entry.url);
    } catch {
      // revoke is best-effort — a double-revoke / unsupported env is harmless.
    }
  }
}

/**
 * Drop and revoke any *resolved* cached previews for `designId` whose
 * key differs from `keepKey`. Called when a design re-renders under a
 * new `updatedAt` so the prior render's blob is freed instead of being
 * orphaned in the Map forever. In-flight (promise-only) entries are left
 * alone — their own `.then` will store/replace as usual.
 */
function evictStaleVersions(designId: string, keepKey: string): void {
  for (const [key, entry] of cache) {
    if (key === keepKey) continue;
    if (designIdOf(key) !== designId) continue;
    if (entry.url) {
      revokeEntry(entry);
      cache.delete(key);
    }
  }
}

/**
 * Enforce {@link MAX_CACHE_ENTRIES} by evicting the oldest *resolved*
 * entries (revoking their object URLs). Promise-only entries are skipped
 * — evicting an in-flight render would orphan its pending object URL.
 */
function enforceCacheCap(): void {
  if (cache.size <= MAX_CACHE_ENTRIES) return;
  for (const [key, entry] of cache) {
    if (cache.size <= MAX_CACHE_ENTRIES) break;
    if (!entry.url) continue; // never evict a render in flight
    revokeEntry(entry);
    cache.delete(key);
  }
}

// Serialize renders. Spinning up many Fabric canvases at once janks the
// main thread; one at a time keeps the list responsive and is plenty
// for realistic libraries (< ~100 designs).
let chain: Promise<unknown> = Promise.resolve();
function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = chain.then(task, task);
  chain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/**
 * Standard max long-edge (px) for every generated design preview /
 * thumbnail. Caps memory + payload and — crucially — standardises the
 * resolution across the on-save capture and the list client-render, so a
 * card never differs in pixel density depending on which path produced
 * it. 640 is ~2× the on-screen card width (retina-crisp) at a fraction of
 * a full 1920×1080 frame.
 */
export const PREVIEW_MAX_EDGE = 640;

export interface RenderDesignOptions {
  format?: 'png' | 'jpeg';
  quality?: number;
  /**
   * Cap the longest output edge to this many pixels (aspect preserved).
   * Pass `null` for a full-resolution export (e.g. File ▸ Export PNG).
   */
  maxLongEdge?: number | null;
  /**
   * Preview-tier program W3, list-fallback ONLY. When true, every bound
   * image element (`data.mediaId` present) has its `src`/`data.src`
   * swapped to a sufficient optimized variant (looked up via the media
   * API, best-effort) BEFORE the off-screen engine deserializes — so this
   * gap-filler render downloads small webp/avif renditions instead of N
   * full-resolution originals. The swap happens on a CLONE of `data`;
   * the caller's object (and, critically, whatever `data` came from —
   * often the live `engine.serialize()` output) is never mutated. Default
   * `false` so every other caller (the on-save capture in
   * `useThumbnailCapture`, the editor's File ▸ Export PNG) is BYTE-FOR-BYTE
   * unchanged — both of those must keep rendering from the exact
   * `canvasJSON` they were given.
   */
  substituteVariants?: boolean;
}

/**
 * Render a {@link DesignData} to a raster Blob off-screen — a fresh
 * engine sized to the design, so the FULL artboard is captured at native
 * geometry regardless of any live editor viewport / zoom / pan. This is
 * the one true "render exactly the canvas" path; the on-save thumbnail
 * capture and the list preview both go through it so they always agree.
 * The engine bundle is dynamically imported on first use.
 */
export async function renderDesignDataToBlob(
  data: DesignData,
  {
    format = 'jpeg',
    quality = 0.8,
    maxLongEdge = PREVIEW_MAX_EDGE,
    substituteVariants = false,
  }: RenderDesignOptions = {},
): Promise<Blob> {
  const { DesignEngine } = await import('@vewport/design-engine');
  const longEdge = Math.max(data.width, data.height);
  const multiplier =
    maxLongEdge && longEdge > maxLongEdge ? maxLongEdge / longEdge : 1;
  const toRender = substituteVariants
    ? await substituteImageVariants(data, multiplier)
    : data;
  const el = document.createElement('canvas');
  const engine = new DesignEngine(el, {
    width: toRender.width,
    height: toRender.height,
    backgroundColor: toRender.backgroundColor,
  });
  try {
    await engine.deserialize(toRender);
    return await engine.exportAsImage(format, quality, multiplier);
  } finally {
    engine.dispose();
  }
}

/**
 * Preview-tier program W3 — swaps each bound image element's `src`/
 * `data.src` to a sufficient optimized variant for a `multiplier`-scaled
 * render, falling back to the original `src` per-element when the asset
 * has no manifest, the lookup fails, or no rung is sized appropriately
 * (`pickDisplayVariantUrl` still returns the LARGEST available rung
 * rather than nothing, so this only truly falls back to `null` when the
 * asset carries no manifest at all). Never mutates `data` — walks a
 * `structuredClone` and returns that, mirroring
 * `canvas-media-refresh.ts`'s `refreshCanvasMediaUrls` clone contract.
 *
 * `getMedia` calls are ONE per unique `mediaId` referenced in the canvas
 * (not per element), run concurrently, and are individually best-effort:
 * a single 403/404/network failure degrades just that element back to
 * its original `src`, never the whole render.
 */
async function substituteImageVariants(
  data: DesignData,
  multiplier: number,
): Promise<DesignData> {
  const canvasJSON = data.canvasJSON as Record<string, unknown> | undefined;
  if (!canvasJSON || !Array.isArray(canvasJSON.objects)) return data;

  const probe: MediaRef[] = [];
  collectMediaRefs(canvasJSON.objects, probe);
  if (probe.length === 0) return data;

  const { pickDisplayVariantUrl } = await import('@vewport/design-engine');

  const uniqueIds = Array.from(new Set(probe.map((ref) => ref.mediaId)));
  const variantsById = new Map<string, OptimizedImageVariants | undefined>();
  await Promise.all(
    uniqueIds.map(async (mediaId) => {
      try {
        const asset = await getMedia(mediaId);
        variantsById.set(mediaId, asset.optimizedVariants);
      } catch {
        // Best-effort — that element keeps its original src below.
      }
    }),
  );

  const cloned = structuredClone(data);
  const refs: MediaRef[] = [];
  collectMediaRefs(
    (cloned.canvasJSON as Record<string, unknown>).objects,
    refs,
  );

  for (const ref of refs) {
    const variants = variantsById.get(ref.mediaId);
    if (!variants) continue;
    const boxWidth = readFiniteNumber(ref.obj.width);
    if (boxWidth === undefined) continue;
    const boxScaleX = readFiniteNumber(ref.obj.scaleX) ?? 1;
    const targetWidthPx = boxWidth * boxScaleX * multiplier;
    const picked = pickDisplayVariantUrl(variants, targetWidthPx);
    if (!picked) continue;
    ref.obj.src = picked;
    if (typeof ref.data.src === 'string') {
      ref.data.src = picked;
    }
  }
  return cloned;
}

function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

async function render(data: DesignData): Promise<string> {
  const blob = await renderDesignDataToBlob(data, { substituteVariants: true });
  return URL.createObjectURL(blob);
}

/**
 * Resolve a preview image URL for a design, or `null` when there is
 * nothing renderable — callers fall back to an icon. Safe to call
 * repeatedly: the result is cached and de-duplicated by id+updatedAt.
 *
 * The list endpoint strips `canvasData` to keep payloads small, so a
 * `loadCanvasData` loader is accepted: it is invoked (lazily, once,
 * only when there is no usable thumbnail) to fetch the full design.
 */
export function getDesignPreviewUrl(
  design: Pick<Design, 'id' | 'updatedAt' | 'canvasData'>,
  loadCanvasData?: () => Promise<DesignData | null>,
): Promise<string | null> {
  const key = cacheKey(design);
  const hit = cache.get(key);
  if (hit?.url) return Promise.resolve(hit.url);
  if (hit?.promise) return hit.promise;

  const promise = enqueue(async () => {
    const data = design.canvasData ?? (loadCanvasData ? await loadCanvasData() : null);
    if (!data) return null;
    return render(data);
  })
    .then((url) => {
      if (url) {
        // The just-finished render for `key` is now the canonical preview
        // for this design — revoke + drop any older-version blobs first so
        // they don't sit in the Map forever, then store and enforce the cap.
        evictStaleVersions(design.id, key);
        cache.set(key, { url });
        enforceCacheCap();
      } else {
        cache.delete(key);
      }
      return url;
    })
    .catch(() => {
      // A malformed/legacy canvas (or a failed fetch) should degrade to
      // the icon, not crash the list. Drop the entry so a retry is
      // possible later.
      cache.delete(key);
      return null;
    });

  cache.set(key, { promise });
  return promise;
}
