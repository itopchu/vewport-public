'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ImageOff } from 'lucide-react';
import type {
  PlacementFitMode,
  ResolvedComposition,
  ResolvedPlacement,
} from '@vewport/shared-types';
import { renderDesignDataToBlob } from '@/lib/design-preview';
import { cn } from '@/lib/utils';

/**
 * Read-only renderer for an admin-fetched {@link ResolvedComposition}.
 *
 * Unlike the tenant {@link CompositionPreviewStage} (which resolves
 * design / media references through the TENANT api), this stage paints the
 * already-resolved tree the admin api returns: every placement's content is
 * embedded (a design's `DesignData`, a media asset's freshly-signed `url`),
 * so the platform console never needs a tenant token. Each placement is
 * positioned by percentage of the canvas, so the whole frame scales to its
 * aspect box with zero JS measurement (mirrors {@link CompositionMiniPreview}).
 *
 *  - `design`  → its `DesignData` is rendered off-screen via
 *    {@link renderDesignDataToBlob} to an object URL (the one true "render
 *    the canvas" path the dashboard uses) and painted as an `<img>`.
 *  - `media`   → the signed `url` painted directly (image) / as a `<video>`
 *    poster-less element (video) — admin preview is a still composite, so
 *    video placements paint their first frame via the same `<video>` tag
 *    with `preload="metadata"` (no autoplay).
 *  - everything else (widget / livestream / embed / stream / unresolved)
 *    → a typed "non-visual / unresolved" tile so the layout still reads.
 */

const FIT_OBJECT: Record<PlacementFitMode, string> = {
  cover: 'object-cover',
  contain: 'object-contain',
  stretch: 'object-fill',
  tile: 'object-cover',
};

interface AdminResolvedCompositionStageProps {
  resolved: ResolvedComposition;
  className?: string;
}

/**
 * Renders a single resolved `design` placement: kicks off an off-screen
 * canvas render of its `DesignData` and paints the resulting object URL.
 * Revokes the URL on unmount / data change so blobs aren't leaked.
 */
function DesignTile({
  data,
  fitClass,
}: {
  data: NonNullable<
    Extract<ResolvedPlacement['content'], { kind: 'design' }>['design']
  >;
  fitClass: string;
}): JSX.Element {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    renderDesignDataToBlob(data)
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return (): void => {
      active = false;
      if (objectUrl) {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          // best-effort revoke
        }
      }
    };
  }, [data]);

  if (failed) return <UnresolvedTile label="design" />;
  if (!url) {
    return <div className="h-full w-full animate-pulse bg-bg-tertiary" />;
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={url} alt="" className={cn('h-full w-full', fitClass)} />
  );
}

/** A non-visual / unresolved placement tile (widget, livestream, missing). */
function UnresolvedTile({ label }: { label: string }): JSX.Element {
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-1 bg-bg-tertiary text-text-tertiary">
      <ImageOff className="h-5 w-5" aria-hidden />
      <span className="font-mono text-3xs uppercase tracking-wide">{label}</span>
    </div>
  );
}

function PlacementTile({
  placement,
}: {
  placement: ResolvedPlacement;
}): JSX.Element {
  const fitClass = FIT_OBJECT[placement.fitMode] ?? 'object-cover';
  const c = placement.content;

  if (c.kind === 'design') {
    if (c.design === null) return <UnresolvedTile label="design" />;
    return <DesignTile data={c.design} fitClass={fitClass} />;
  }
  if (c.kind === 'media') {
    if (c.url === null) return <UnresolvedTile label="media" />;
    if (c.mediaType === 'video') {
      return (
        <video
          src={c.url}
          muted
          playsInline
          preload="metadata"
          controls
          className={cn('h-full w-full bg-black', fitClass)}
        />
      );
    }
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={c.url} alt="" className={cn('h-full w-full', fitClass)} />
    );
  }
  // widget / livestream / embed / stream — non-image content.
  return <UnresolvedTile label={c.kind} />;
}

export function AdminResolvedCompositionStage({
  resolved,
  className,
}: AdminResolvedCompositionStageProps): JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null);

  const { canvasW, canvasH } = resolved;
  const ordered = [...resolved.placements].sort(
    (a, b) => a.transform.zIndex - b.transform.zIndex,
  );

  // Letterbox the canvas frame inside the (typically 16:9) host: a 16:9
  // composition fills exactly, an off-ratio one is centred — never stretched.
  const FRAME_ASPECT = 16 / 9;
  const canvasAspect = canvasH > 0 ? canvasW / canvasH : FRAME_ASPECT;
  const fitStyle: CSSProperties =
    canvasAspect >= FRAME_ASPECT
      ? { width: '100%', height: 'auto' }
      : { height: '100%', width: 'auto' };

  return (
    <div
      ref={hostRef}
      data-testid="admin-composition-stage"
      className={cn(
        'relative flex h-full w-full items-center justify-center overflow-hidden',
        className,
      )}
    >
      <div
        className="relative overflow-hidden"
        style={{
          aspectRatio: `${canvasW} / ${canvasH}`,
          ...fitStyle,
          // The authored canvas background is content data (a runtime value,
          // not a source hex literal); the fallback is a theme surface token.
          backgroundColor: resolved.backgroundColor ?? 'var(--surface-base)',
        }}
      >
        {ordered.map((placement) => {
          const { x, y, w, h, rotation = 0, zIndex } = placement.transform;
          return (
            <div
              key={placement.id}
              className="absolute overflow-hidden"
              style={{
                left: `${(x / canvasW) * 100}%`,
                top: `${(y / canvasH) * 100}%`,
                width: `${(w / canvasW) * 100}%`,
                height: `${(h / canvasH) * 100}%`,
                transform: rotation ? `rotate(${rotation}deg)` : undefined,
                zIndex,
                opacity: placement.opacity ?? 1,
              }}
            >
              <PlacementTile placement={placement} />
            </div>
          );
        })}
      </div>
    </div>
  );
}
