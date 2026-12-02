'use client';

import { useEffect, useRef, useState } from 'react';
import { Palette } from 'lucide-react';
import type { Design } from '@vewport/shared-types';
import { getDesignPreviewUrl } from '@/lib/design-preview';
import { designToRenderData } from '@/lib/design-animation-preview';
import { getDesign } from '@/lib/designs-api';
import { DesignAnimatedLayer } from '@/components/shared/DesignAnimatedLayer';
import { observeOnceVisible } from '@/lib/lazy-preview';
import { resolveThumbnailUrl } from '@/lib/thumbnail-url';
import { cn } from '@/lib/utils';

interface DesignPreviewProps {
  design: Pick<
    Design,
    'id' | 'name' | 'updatedAt' | 'canvasData' | 'thumbnailUrl' | 'width' | 'height'
  >;
  imgClassName?: string;
  /**
   * When true, an animated overlay plays the design's authored entrance
   * + emphasis presets while the card is on screen (the static image
   * below stays as the instant-paint poster and reduced-motion
   * fallback). The gallery card opts in; other hosts stay static.
   */
  animated?: boolean;
}

/**
 * Design preview that always shows real content. Order of preference:
 *   1. the server-generated thumbnail (fast, from the on-save pipeline)
 *   2. a client-side canvas render of `canvasData` (covers seeded /
 *      never-edited designs and 404'd thumbnails)
 *   3. a Palette glyph + dimensions (no canvas data at all)
 *
 * The client render is lazy — it only fires when the card scrolls near
 * the viewport — so a long library doesn't spin up dozens of Fabric
 * canvases at once. Fills the full size of its parent (the parent owns
 * aspect ratio / background).
 *
 * With `animated`, a {@link DesignAnimatedLayer} is layered on top: once
 * the card is on screen it plays the design's authored animations live,
 * using the same renderer the player ships with. The static image below
 * remains the instant-paint poster and the reduced-motion fallback.
 */
export function DesignPreview({
  design,
  imgClassName,
  animated = false,
}: DesignPreviewProps): JSX.Element {
  const [thumbFailed, setThumbFailed] = useState(false);
  const [rendered, setRendered] = useState<string | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);

  const hasThumb = Boolean(design.thumbnailUrl) && !thumbFailed;

  // Deps are stable primitives only (design.id + hasThumb). Using the
  // `design` object or render-state in deps would re-run this effect on
  // every parent render and the cleanup would cancel the in-flight
  // render it just kicked off — so the preview would never resolve.
  useEffect(() => {
    if (hasThumb) return;
    const node = hostRef.current;
    if (!node) return;
    let active = true;
    const stopObserving = observeOnceVisible(node, () => {
      getDesignPreviewUrl(design, async () => {
        const full = await getDesign(design.id);
        return full.canvasData;
      }).then((url) => {
        if (active) setRendered(url);
      });
    });
    return (): void => {
      active = false;
      stopObserving();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [design.id, hasThumb]);

  // The server thumbnail is stored as a relative `/uploads/thumbnails/...`
  // path that 404s in production (web + api are different origins). Resolve
  // it against the API origin so it loads cross-origin; the client render +
  // glyph fallback tiers below stay unchanged.
  //
  // The server thumbnail URL is stable across re-saves, so the browser would
  // keep the cached (stale) image after an edit. Cache-bust on `updatedAt`
  // (changes every save) so the list preview refreshes in sync. The version
  // is only appended to the server thumbnail — the client render / glyph
  // fallback below already change identity per render.
  const src = hasThumb
    ? resolveThumbnailUrl(design.thumbnailUrl, design.updatedAt)
    : rendered;

  return (
    <div
      ref={hostRef}
      className="relative flex h-full w-full items-center justify-center"
    >
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt={design.name}
          className={cn('h-full w-full object-cover', imgClassName)}
          onError={() => {
            // Only the server thumbnail can 404; fall through to the
            // client render. A failed object URL just shows the glyph.
            if (hasThumb) setThumbFailed(true);
          }}
        />
      ) : (
        <div className="flex flex-col items-center gap-1 text-text-tertiary">
          <Palette className="h-5 w-5" aria-hidden />
          <span className="font-mono text-3xs">
            {design.width}×{design.height}
          </span>
        </div>
      )}

      {animated && (
        <DesignAnimatedLayer
          cacheKey={`design:${design.id}@${design.updatedAt}`}
          load={async () => designToRenderData(await getDesign(design.id))}
        />
      )}
    </div>
  );
}
