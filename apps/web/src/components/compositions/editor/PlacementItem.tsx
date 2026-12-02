'use client';

import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Globe, Image as ImageIcon, MonitorPlay, Puzzle, Radio, Shapes } from 'lucide-react';
import type {
  Design,
  MediaAsset,
  Placement,
  PlacementFitMode,
  PlacementTransform,
} from '@vewport/shared-types';
import { DesignPreview } from '@/components/designs/DesignPreview';
import { smallestOptimizedVariantUrl } from '@/components/media/format';
import { cn } from '@/lib/utils';
import {
  enforceMinSize,
  snapForMove,
  snapForResize,
  type CanvasBounds,
  type ResizeHandle,
  type SnapGuide,
  type SnapRect,
} from '@/components/shared/editor/canvas-snap';

/** Screen-pixel snap tolerance, converted to canvas px via the zoom scale. */
const SNAP_SCREEN_PX = 6;

const HANDLES: ReadonlyArray<{ h: ResizeHandle; pos: string; cursor: string }> = [
  { h: 'nw', pos: '-left-1 -top-1', cursor: 'nwse-resize' },
  { h: 'n', pos: 'left-1/2 -translate-x-1/2 -top-1', cursor: 'ns-resize' },
  { h: 'ne', pos: '-right-1 -top-1', cursor: 'nesw-resize' },
  { h: 'e', pos: '-right-1 top-1/2 -translate-y-1/2', cursor: 'ew-resize' },
  { h: 'se', pos: '-right-1 -bottom-1', cursor: 'nwse-resize' },
  { h: 's', pos: 'left-1/2 -translate-x-1/2 -bottom-1', cursor: 'ns-resize' },
  { h: 'sw', pos: '-left-1 -bottom-1', cursor: 'nesw-resize' },
  { h: 'w', pos: '-left-1 top-1/2 -translate-y-1/2', cursor: 'ew-resize' },
];

interface DragState {
  mode: 'move' | ResizeHandle;
  startClientX: number;
  startClientY: number;
  startRect: SnapRect;
  captureEl: Element;
}

interface PlacementItemProps {
  placement: Placement;
  /** Zoom scale (canvas px → screen px multiplier). */
  scale: number;
  selected: boolean;
  /** Other placements' rects, for snapping (already excludes this one). */
  siblings: SnapRect[];
  canvas: CanvasBounds;
  snapEnabled: boolean;
  onSelect: () => void;
  onChange: (transform: PlacementTransform) => void;
  onGuides: (guides: SnapGuide[]) => void;
  onDragStateChange?: (dragging: boolean) => void;
  /**
   * Read-only render: no resize handles, no selection / hover border, no
   * pointer interaction. Used by the full-render preview stage so the
   * placement composites exactly as a screen would show it. When set, the
   * `onSelect` / `onChange` / `onGuides` callbacks are never invoked.
   */
  readonly?: boolean;
  /**
   * Resolved visual content for this placement, when loaded. A `design`
   * renders a real {@link DesignPreview} (thumbnail → live canvas render);
   * a `media` renders its signed image. Absent (widget / livestream / not
   * yet fetched / deleted ref) → the typed-icon fallback.
   */
  preview?: { design?: Design; media?: MediaAsset };
  /**
   * Phase 6c — briefly true right after this placement's referenced content
   * was changed by someone else, so the border can pulse to draw the eye to
   * the freshly re-resolved preview.
   */
  pulsing?: boolean;
}

const KIND_META = {
  design: { Icon: Shapes, label: 'Design', tone: 'text-indigo-300' },
  media: { Icon: ImageIcon, label: 'Media', tone: 'text-emerald-300' },
  widget: { Icon: Puzzle, label: 'Widget', tone: 'text-amber-300' },
  livestream: { Icon: Radio, label: 'Livestream', tone: 'text-rose-300' },
  embed: { Icon: Globe, label: 'Embed', tone: 'text-sky-300' },
  stream: { Icon: MonitorPlay, label: 'Stream', tone: 'text-cyan-300' },
} as const;

/** Placement fit mode → CSS object-fit (canvas approximation of the player). */
const FIT_OBJECT: Record<PlacementFitMode, string> = {
  cover: 'object-cover',
  contain: 'object-contain',
  stretch: 'object-fill',
  tile: 'object-cover',
};

/**
 * Media preview image: prefers the smallest optimized WebP variant (image
 * assets only — a canvas placement thumbnail never needs more than a
 * ~768px source), then the signed JPEG thumbnail, but falls back to the
 * full-res signed `url` if that source is missing / fails to load — so a
 * stale or un-generated thumbnail/variant still shows the real asset
 * instead of a broken image.
 */
function MediaPreviewImg({
  media,
  fitClass,
}: {
  media: MediaAsset;
  fitClass: string;
}): JSX.Element {
  const [useOriginal, setUseOriginal] = useState(false);
  const preferredSrc =
    smallestOptimizedVariantUrl(media.optimizedVariants) ?? media.thumbnailUrl ?? media.url;
  const src = useOriginal ? media.url : preferredSrc;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      className={cn('h-full w-full', fitClass)}
      draggable={false}
      onError={() => {
        if (!useOriginal && preferredSrc !== media.url) setUseOriginal(true);
      }}
    />
  );
}

function contentLabel(placement: Placement): string {
  if (placement.name && placement.name.length > 0) return placement.name;
  const c = placement.content;
  switch (c.kind) {
    case 'design':
      return 'Design';
    case 'media':
      return 'Media';
    case 'widget':
      return c.widgetType;
    case 'livestream':
      return 'Livestream';
    case 'embed':
      return 'Embed';
    case 'stream':
      return 'Stream';
  }
}

/**
 * A single placement on the composition canvas: drag the body to move,
 * drag any of the 8 handles to resize, both snapping to siblings + the
 * canvas frame. Geometry is in canvas px scaled by `scale`; rotation +
 * zIndex pass through untouched (edited via the properties panel).
 */
export function PlacementItem({
  placement,
  scale,
  selected,
  siblings,
  canvas,
  snapEnabled,
  onSelect,
  onChange,
  onGuides,
  onDragStateChange,
  preview,
  pulsing,
  readonly = false,
}: PlacementItemProps): JSX.Element {
  const drag = useRef<DragState | null>(null);
  const { x, y, w, h, rotation = 0, zIndex } = placement.transform;
  const meta = KIND_META[placement.content.kind];
  const Icon = meta.Icon;
  const fitClass = FIT_OBJECT[placement.fitMode];
  const previewDesign = placement.content.kind === 'design' ? preview?.design : undefined;
  const previewMedia = placement.content.kind === 'media' ? preview?.media : undefined;
  const hasVisual = Boolean(previewDesign ?? previewMedia);

  const snapRect = (): SnapRect => ({ x, y, w, h });

  const begin = (e: ReactPointerEvent, mode: DragState['mode']): void => {
    e.preventDefault();
    e.stopPropagation();
    onSelect();
    const captureEl = e.currentTarget;
    captureEl.setPointerCapture(e.pointerId);
    drag.current = {
      mode,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startRect: snapRect(),
      captureEl,
    };
    onDragStateChange?.(true);
  };

  const handleMove = (e: ReactPointerEvent): void => {
    const d = drag.current;
    if (!d) return;
    const dx = (e.clientX - d.startClientX) / scale;
    const dy = (e.clientY - d.startClientY) / scale;
    const tol = SNAP_SCREEN_PX / scale;
    const sibs = snapEnabled ? siblings : [];

    if (d.mode === 'move') {
      const proposed: SnapRect = {
        x: d.startRect.x + dx,
        y: d.startRect.y + dy,
        w: d.startRect.w,
        h: d.startRect.h,
      };
      const snapped = snapEnabled
        ? snapForMove(proposed, sibs, canvas, tol)
        : { rect: proposed, guides: [] };
      onGuides(snapped.guides);
      onChange({ ...placement.transform, x: Math.round(snapped.rect.x), y: Math.round(snapped.rect.y) });
      return;
    }

    // Resize: derive the proposed rect from which edges the handle drags.
    const handle = d.mode;
    let next: SnapRect = { ...d.startRect };
    if (handle.includes('e')) next.w = d.startRect.w + dx;
    if (handle.includes('s')) next.h = d.startRect.h + dy;
    if (handle.includes('w')) {
      next.x = d.startRect.x + dx;
      next.w = d.startRect.w - dx;
    }
    if (handle.includes('n')) {
      next.y = d.startRect.y + dy;
      next.h = d.startRect.h - dy;
    }
    next = enforceMinSize(next);
    const snapped = snapEnabled
      ? snapForResize(next, handle, sibs, canvas, tol)
      : { rect: enforceMinSize(next), guides: [] };
    onGuides(snapped.guides);
    onChange({
      ...placement.transform,
      x: Math.round(snapped.rect.x),
      y: Math.round(snapped.rect.y),
      w: Math.round(snapped.rect.w),
      h: Math.round(snapped.rect.h),
    });
  };

  const end = (e: ReactPointerEvent): void => {
    const d = drag.current;
    if (!d) return;
    try {
      d.captureEl.releasePointerCapture(e.pointerId);
    } catch {
      /* pointer already released */
    }
    drag.current = null;
    onGuides([]);
    onDragStateChange?.(false);
  };

  return (
    <div
      data-testid="placement-item"
      data-placement-id={placement.id}
      className={cn(
        'absolute touch-none select-none rounded-sm',
        readonly
          ? 'border-0'
          : selected
            ? 'border border-accent-primary ring-2 ring-accent-primary-muted'
            : 'border border-border/70 hover:border-accent-primary/70',
        !readonly && pulsing && 'animate-pulse ring-2 ring-accent-primary',
      )}
      style={{
        left: x * scale,
        top: y * scale,
        width: w * scale,
        height: h * scale,
        transform: rotation ? `rotate(${rotation}deg)` : undefined,
        zIndex,
        opacity: placement.opacity ?? 1,
        cursor: readonly ? 'default' : 'move',
      }}
      onPointerDown={readonly ? undefined : (e) => begin(e, 'move')}
      onPointerMove={readonly ? undefined : handleMove}
      onPointerUp={readonly ? undefined : end}
      onPointerCancel={readonly ? undefined : end}
    >
      <div className="pointer-events-none absolute inset-0 overflow-hidden bg-bg-tertiary/80">
        {previewDesign ? (
          <DesignPreview design={previewDesign} imgClassName={fitClass} />
        ) : previewMedia ? (
          <MediaPreviewImg media={previewMedia} fitClass={fitClass} />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1 p-1 text-center">
            <Icon className={cn('h-5 w-5 shrink-0', meta.tone)} aria-hidden />
            <span className="max-w-full truncate text-2xs font-medium text-text-secondary">
              {contentLabel(placement)}
            </span>
          </div>
        )}
        {hasVisual && (
          <span className="absolute inset-x-0 bottom-0 truncate bg-black/55 px-1 py-0.5 text-2xs font-medium text-white/90">
            {contentLabel(placement)}
          </span>
        )}
      </div>

      {!readonly &&
        selected &&
        HANDLES.map(({ h: handle, pos, cursor }) => (
          <span
            key={handle}
            data-testid={`placement-handle-${handle}`}
            role="presentation"
            className={cn(
              'absolute z-10 h-2 w-2 rounded-[2px] border border-white bg-accent-primary',
              pos,
            )}
            style={{ cursor }}
            onPointerDown={(e) => begin(e, handle)}
            onPointerMove={handleMove}
            onPointerUp={end}
            onPointerCancel={end}
          />
        ))}
    </div>
  );
}
