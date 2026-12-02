'use client';

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { SquareStack } from 'lucide-react';
import type { Composition, Placement } from '@vewport/shared-types';
import { getComposition } from '@/lib/compositions-api';
import { getDesign } from '@/lib/designs-api';
import { getMedia } from '@/lib/media-api';
import { getDesignPreviewUrl } from '@/lib/design-preview';
import {
  createTtlPromiseCache,
  observeOnceVisible,
  withPreviewGate,
} from '@/lib/lazy-preview';
import { resolveThumbnailUrl } from '@/lib/thumbnail-url';
import { smallestOptimizedVariantUrl } from '@/components/media/format';
import { cn } from '@/lib/utils';

/**
 * A live, always-in-sync composite mini-preview of a Composition, rendered
 * for the list cards / rows. Each design / media placement becomes a single
 * positioned <img>, scaled down to the card's aspect box — no Fabric, no
 * player renderer, so a long list stays cheap. It reads the *current*
 * `placements` + the *current* referenced design / media thumbnails, so it
 * never goes stale relative to the underlying content.
 *
 * Cheapness / sync guarantees:
 *  - A module-level promise cache dedupes id → thumbnail lookups across every
 *    card on the page (the same design used in 10 compositions is fetched once).
 *  - A small concurrency gate caps simultaneous in-flight fetches so a big
 *    grid does not open dozens of requests at once.
 *  - Resolution is lazy: it only fires once the card scrolls near the viewport
 *    (IntersectionObserver), and disconnects after the first intersection.
 *  - Falls back to the typed placeholder when the composition is empty or no
 *    placement resolves to an image.
 *
 * Placement sourcing: the list endpoint strips `placements` (sends `[]`) to
 * keep payloads small, so when the passed-in composition carries none this
 * component lazily fetches the *full* composition (`getComposition`) — once,
 * cached + concurrency-gated like the thumbnails — to recover the real
 * placement geometry. Always in sync because both the placements and their
 * referenced thumbnails are read fresh.
 */

/**
 * Referenced design / media thumbnails are cached so the same design used
 * across many compositions is fetched once and a scroll never re-fetches.
 * Entries self-expire (TTL from `@/lib/lazy-preview`) so an EDIT to a
 * referenced design/media propagates to every composition preview within one
 * window instead of being pinned (stale) for the whole session — the
 * "previews don't update" gap. Composition-own edits are handled separately
 * by keying the placements cache on the composition's `updatedAt`.
 *
 * The cache / concurrency-gate / IntersectionObserver primitives themselves
 * live in `@/lib/lazy-preview` (promoted there when `PlaylistCard` became
 * the second consumer).
 */

/** design:id → resolved (possibly null) absolute image URL (TTL-bounded). */
const thumbCache = createTtlPromiseCache<string | null>();

/** A media placement's resolved image source plus an optional fallback. */
interface MediaSrc {
  /** Preferred src — the (smaller) signed thumbnail, else the full asset url. */
  primary: string;
  /** Full asset url to retry with if `primary` (a stale thumbnail) fails to load. */
  fallback: string | null;
}

/** media:id → resolved (possibly null) {primary,fallback} pair (TTL-bounded). */
const mediaCache = createTtlPromiseCache<MediaSrc | null>();

/**
 * `${compositionId}@${updatedAt}` → its placements, fetched once when the
 * list omits them. Keying on `updatedAt` means a re-saved composition (new
 * `updatedAt`) misses the cache and re-fetches its real, current placements
 * — so moving/adding/removing a placement is reflected in the card preview.
 */
const placementsCache = new Map<string, Promise<Placement[]>>();

function resolvePlacements(id: string, updatedAt: string): Promise<Placement[]> {
  const key = id + '@' + updatedAt;
  const cached = placementsCache.get(key);
  if (cached) return cached;
  const p = withPreviewGate(() => getComposition(id))
    .then((composition) => composition.placements ?? [])
    .catch(() => {
      // Allow a later retry if the fetch failed (e.g. transient network).
      placementsCache.delete(key);
      return [] as Placement[];
    });
  placementsCache.set(key, p);
  return p;
}

function resolveDesignThumb(id: string): Promise<string | null> {
  const key = 'design:' + id;
  const cached = thumbCache.get(key);
  if (cached) return cached;
  const p = withPreviewGate(() => getDesign(id))
    .then((design) => {
      // A freshly-created design has no server thumbnail yet (the on-save
      // capture pipeline only mints one ~5s after the first editor save),
      // so a brand-new design would paint nothing here while a ready-made
      // one (with a thumbnail) shows. Fall back to the same client-side
      // canvas renderer the designs list uses so a thumbnail-less design
      // still paints from its `canvasData`. `getDesignPreviewUrl` is keyed
      // on id + updatedAt, so it also self-heals the brief "not up to date
      // after save" window once the design re-saves.
      // Cache-bust on updatedAt — the server thumbnail URL is stable across
      // re-saves, so without the version the browser keeps the stale image
      // after an edit ("previews not always up to date after saving").
      const thumb = resolveThumbnailUrl(design.thumbnailUrl, design.updatedAt);
      if (thumb) return thumb;
      return getDesignPreviewUrl(design, () =>
        Promise.resolve(design.canvasData),
      );
    })
    .catch(() => null);
  thumbCache.set(key, p);
  return p;
}

function resolveMediaThumb(id: string): Promise<MediaSrc | null> {
  const cached = mediaCache.get(id);
  if (cached) return cached;
  const p = withPreviewGate(() => getMedia(id))
    .then((media): MediaSrc | null => {
      // Media `url`/`thumbnailUrl` are short-lived *presigned* S3 GETs (or
      // stable token URLs) — they are self-versioning, so we must NOT append a
      // `?v=` cache-bust: doing so invalidates the SigV4 signature and the
      // image 403s. That was the "PNGs don't show in composition previews" bug
      // (the editor's MediaPreviewImg uses the signed url as-is, which is why
      // media showed there but not in the list). Pass no version, and keep the
      // full url as an onError fallback for a stale/missing thumbnail — parity
      // with the editor.
      //
      // Preview-tier program: a mini-preview tile is small (well under the
      // 480px optimizer rung), so prefer the smallest optimized WebP variant
      // over the full 640px JPEG thumbnail when the asset carries a manifest
      // (image assets only — `undefined` for everything else, so this is a
      // no-op fallthrough for video/embed/stream). The full url remains the
      // final onError escalation regardless of which tier `primary` used.
      const variant = smallestOptimizedVariantUrl(media.optimizedVariants);
      const thumb = resolveThumbnailUrl(media.thumbnailUrl);
      const full = resolveThumbnailUrl(media.url);
      const primary = variant ?? thumb ?? full;
      if (!primary) return null;
      return {
        primary,
        fallback: full && full !== primary ? full : null,
      };
    })
    .catch(() => null);
  mediaCache.set(id, p);
  return p;
}

/** Placement + the resolved image src(es) to paint for it. */
interface ResolvedPlacement {
  placement: Placement;
  /** The src to paint (a design thumbnail or a media thumbnail/url). */
  src: string;
  /** Media-only: full asset url to retry if `src` (a stale thumbnail) fails. */
  fallback: string | null;
}

interface CompositionMiniPreviewProps {
  composition: Pick<
    Composition,
    'id' | 'canvasW' | 'canvasH' | 'backgroundColor' | 'placements' | 'updatedAt'
  >;
  className?: string;
}

const FIT_OBJECT: Record<string, string> = {
  cover: 'object-cover',
  contain: 'object-contain',
  stretch: 'object-fill',
  tile: 'object-cover',
};

/**
 * A single composited placement image with a two-stage fallback: it paints
 * `primary` (the signed thumbnail), retries once with `fallback` (the full
 * asset url) if that errors, and only then reports failure so the parent drops
 * it from the composite. Mirrors the editor's MediaPreviewImg so a stale or
 * missing thumbnail still shows the real asset instead of a broken image.
 */
function CompositeImg({
  primary,
  fallback,
  fitClass,
  onFail,
}: {
  primary: string;
  fallback: string | null;
  fitClass: string;
  onFail: () => void;
}): JSX.Element {
  const [src, setSrc] = useState(primary);
  const triedFallback = useRef(false);
  // Re-arm when the resolved primary changes (content edited / re-resolved).
  useEffect(() => {
    setSrc(primary);
    triedFallback.current = false;
  }, [primary]);
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      loading="lazy"
      draggable={false}
      className={cn('h-full w-full', fitClass)}
      onError={() => {
        if (!triedFallback.current && fallback && fallback !== src) {
          triedFallback.current = true;
          setSrc(fallback);
          return;
        }
        onFail();
      }}
    />
  );
}

export function CompositionMiniPreview({
  composition,
  className,
}: CompositionMiniPreviewProps): JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [resolved, setResolved] = useState<ResolvedPlacement[]>([]);
  // Placement ids whose image failed to load (404 / blocked) — dropped from
  // the composite so a broken-image glyph never shows; the card degrades to
  // the placeholder if every image fails.
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());

  const { id, canvasW, canvasH, updatedAt } = composition;
  // Memoized so `refKey` below is not recomputed on every render — a bare
  // `?? []` produces a new array identity each time.
  const inlinePlacements = useMemo(
    () => composition.placements ?? [],
    [composition.placements],
  );
  // The list endpoint strips placements; an inline non-empty array is the
  // composer's own up-to-date copy, so prefer it and skip the extra fetch.
  const hasInline = inlinePlacements.length > 0;

  // Stable signature of the inline placements' referenced ids so the resolve
  // effect re-runs only when those change (placements array identity is not
  // stable). Empty when the list omitted them — keyed on id instead.
  const refKey = useMemo(
    () =>
      inlinePlacements
        .map((p) =>
          p.content.kind === 'design'
            ? 'd:' + p.content.designId
            : p.content.kind === 'media'
              ? 'm:' + p.content.mediaAssetId
              : 'x',
        )
        .join('|'),
    [inlinePlacements],
  );

  useEffect(() => {
    const node = hostRef.current;
    if (!node) return undefined;

    let activeFlag = true;

    const run = async (): Promise<void> => {
      // Recover placements: inline copy if present, else fetch the full
      // composition (cached + gated) since the list strips them.
      const placements = hasInline
        ? inlinePlacements
        : await resolvePlacements(id, updatedAt);
      if (!activeFlag) return;

      // Only design / media placements can resolve to an image.
      const imageBearing = placements.filter(
        (p) => p.content.kind === 'design' || p.content.kind === 'media',
      );
      if (imageBearing.length === 0) {
        if (activeFlag) {
          setResolved([]);
          setFailed(new Set());
        }
        return;
      }

      const items = await Promise.all(
        imageBearing.map(async (placement): Promise<ResolvedPlacement | null> => {
          const c = placement.content;
          if (c.kind === 'design') {
            const src = await resolveDesignThumb(c.designId);
            return src ? { placement, src, fallback: null } : null;
          }
          if (c.kind === 'media') {
            const media = await resolveMediaThumb(c.mediaAssetId);
            return media
              ? { placement, src: media.primary, fallback: media.fallback }
              : null;
          }
          return null;
        }),
      );
      if (activeFlag) {
        setResolved(items.filter((i): i is ResolvedPlacement => i !== null));
        setFailed(new Set());
      }
    };

    const stopObserving = observeOnceVisible(node, () => void run());

    return (): void => {
      activeFlag = false;
      stopObserving();
    };
    // id + refKey capture both the composition and its inline referenced-id
    // set; the placements array identity itself is unstable. `updatedAt`
    // re-resolves when the composition itself is re-saved (placements moved /
    // added / removed) even though the list strips the placement array.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, hasInline, refKey, updatedAt]);

  const ordered = useMemo(
    () =>
      [...resolved]
        .filter((r) => !failed.has(r.placement.id))
        .sort(
          (a, b) =>
            a.placement.transform.zIndex - b.placement.transform.zIndex,
        ),
    [resolved, failed],
  );

  const hasVisual = ordered.length > 0;

  // Lock the composite to the composition's own aspect ratio, centred in the
  // (typically 16:9) frame — so the preview shows ONLY the canvas, never
  // stretched and never bleeding the background into the card. A 16:9
  // composition fills a 16:9 frame exactly; an off-ratio one letterboxes
  // against the card surface instead of distorting.
  const FRAME_ASPECT = 16 / 9;
  const canvasAspect = canvasH > 0 ? canvasW / canvasH : FRAME_ASPECT;
  const fitStyle: CSSProperties =
    canvasAspect >= FRAME_ASPECT
      ? { width: '100%', height: 'auto' }
      : { height: '100%', width: 'auto' };

  return (
    <div
      ref={hostRef}
      className={cn(
        'relative flex h-full w-full items-center justify-center overflow-hidden',
        className,
      )}
    >
      {hasVisual ? (
        <div
          className="relative overflow-hidden"
          style={{
            aspectRatio: canvasW + ' / ' + canvasH,
            ...fitStyle,
            backgroundColor: composition.backgroundColor ?? undefined,
          }}
        >
          {/* Percentage-based positioning makes the composite scale to the
              aspect-locked box with zero JS measurement. */}
          {ordered.map(({ placement, src, fallback }) => {
          const { x, y, w, h, rotation = 0, zIndex } =
            placement.transform;
          const fitClass = FIT_OBJECT[placement.fitMode] ?? 'object-cover';
          return (
            <div
              key={placement.id}
              className="absolute overflow-hidden"
              style={{
                left: (x / canvasW) * 100 + '%',
                top: (y / canvasH) * 100 + '%',
                width: (w / canvasW) * 100 + '%',
                height: (h / canvasH) * 100 + '%',
                transform: rotation ? `rotate(${rotation}deg)` : undefined,
                zIndex,
                opacity: placement.opacity ?? 1,
              }}
            >
              <CompositeImg
                primary={src}
                fallback={fallback}
                fitClass={fitClass}
                onFail={() =>
                  setFailed((prev) => {
                    if (prev.has(placement.id)) return prev;
                    const next = new Set(prev);
                    next.add(placement.id);
                    return next;
                  })
                }
              />
            </div>
          );
          })}
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center gap-1 text-text-tertiary">
          <SquareStack className="h-7 w-7" aria-hidden />
          <span className="font-mono text-2xs">
            {canvasW}&times;{canvasH}
          </span>
        </div>
      )}
    </div>
  );
}
