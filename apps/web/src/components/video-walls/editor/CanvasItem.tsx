'use client';

import { useRef, type PointerEvent as ReactPointerEvent } from 'react';
import type { VideoWallRect } from '@vewport/shared-types';
import { cn } from '@/lib/utils';
import type { SelectionKind } from '@/stores/videoWallEditorStore';
import {
  enforceMinSize,
  snapForMove,
  snapForResize,
  type ResizeHandle,
  type SnapGuide,
} from './snap';

/** Screen-pixel snap tolerance; converted to logical px per zoom level. */
const SNAP_SCREEN_PX = 8;

interface CanvasItemProps {
  kind: SelectionKind;
  id: string;
  /** Geometry in logical px. */
  rect: VideoWallRect;
  label: string;
  /** Optional secondary line (playlist name, element kind). */
  sublabel?: string;
  /** Logical-px → screen-px display multiplier. */
  scale: number;
  selected: boolean;
  /** Sibling rects of every kind, for edge snapping. */
  siblings: VideoWallRect[];
  /**
   * Optional `w / h` lock. When provided, edge handles are hidden and
   * corner resize re-derives the opposite axis so the rect always keeps
   * this ratio. Used for tiles so a 16:9 panel can't be stretched to 4:3
   * by accident — the operator changes the ratio itself from the
   * inspector, and dragging just scales the existing shape.
   */
  aspectRatio?: number;
  onSelect: () => void;
  /** Live geometry commit during drag/resize. */
  onChange: (rect: VideoWallRect) => void;
  /** Report active alignment guides ([] clears them). */
  onGuides: (guides: SnapGuide[]) => void;
  /**
   * Fired with `true` when a move/resize starts and `false` when it
   * ends or is cancelled. The canvas uses this to drive edge auto-pan
   * — scrolling the viewport when the operator's pointer nears an edge
   * while a drag is active.
   */
  onDragStateChange?: (dragging: boolean) => void;
}

interface DragState {
  mode: 'move' | ResizeHandle;
  startClientX: number;
  startClientY: number;
  startRect: VideoWallRect;
  captureEl: Element;
}

const HANDLES: ReadonlyArray<{ h: ResizeHandle; pos: string; cursor: string }> =
  [
    { h: 'nw', pos: '-left-[0.3125rem] -top-[0.3125rem]', cursor: 'nwse-resize' },
    { h: 'n', pos: 'left-1/2 -translate-x-1/2 -top-[0.3125rem]', cursor: 'ns-resize' },
    { h: 'ne', pos: '-right-[0.3125rem] -top-[0.3125rem]', cursor: 'nesw-resize' },
    { h: 'e', pos: '-right-[0.3125rem] top-1/2 -translate-y-1/2', cursor: 'ew-resize' },
    { h: 'se', pos: '-right-[0.3125rem] -bottom-[0.3125rem]', cursor: 'nwse-resize' },
    { h: 's', pos: 'left-1/2 -translate-x-1/2 -bottom-[0.3125rem]', cursor: 'ns-resize' },
    { h: 'sw', pos: '-left-[0.3125rem] -bottom-[0.3125rem]', cursor: 'nesw-resize' },
    { h: 'w', pos: '-left-[0.3125rem] top-1/2 -translate-y-1/2', cursor: 'ew-resize' },
  ];

/** Edge grab strips for frame-mode (tile) items. */
const EDGE_STRIPS: ReadonlyArray<string> = [
  'left-0 right-0 top-0 h-[0.625rem]',
  'left-0 right-0 bottom-0 h-[0.625rem]',
  'top-0 bottom-0 left-0 w-[0.625rem]',
  'top-0 bottom-0 right-0 w-[0.625rem]',
];

const KIND_STYLES: Record<
  SelectionKind,
  { base: string; selected: string; fill: string; label: string }
> = {
  zone: {
    base: 'border-accent-primary/70',
    selected: 'border-accent-primary ring-2 ring-accent-primary/40',
    fill: 'bg-accent-primary/10',
    label: 'bg-accent-primary text-[color:var(--accent-on)]',
  },
  element: {
    base: 'border-amber-500/70',
    selected: 'border-amber-400 ring-2 ring-amber-400/40',
    fill: 'bg-amber-500/10',
    label: 'bg-amber-500/85 text-black',
  },
  // Wall tile — the physical-panel frame (dashed, faint fill) so the
  // camera slice reads as hardware, not content.
  tile: {
    base: 'border-cyan-500/70 border-dashed',
    selected: 'border-cyan-400 ring-2 ring-cyan-400/40',
    fill: 'bg-cyan-500/[0.07]',
    label: 'bg-cyan-500/90 text-black',
  },
};

/**
 * One draggable, resizable rectangle on the layout canvas — a zone, a
 * direct element, or a wall tile.
 *
 * A tile is rendered in *frame mode*: its outer div is click-through
 * (pointer-events-none) so the zones and elements positioned inside it
 * — which are later siblings, painted on top — stay selectable. A
 * dedicated inset-0 body hit layer (beneath the label, edge strips and
 * handles, and beneath those overlapping child siblings) makes a plain
 * click anywhere on the body select the tile and lets a body drag move
 * the whole frame; the edge strips, label tab and resize handles remain
 * grab targets too. Zones and elements are grabbed anywhere on their
 * body.
 *
 * All geometry is kept in logical px and scaled only for rendering;
 * pointer deltas are divided back by `scale` so a drag tracks the cursor
 * at any zoom.
 */
export function CanvasItem({
  kind,
  rect,
  label,
  sublabel,
  scale,
  selected,
  siblings,
  aspectRatio,
  onSelect,
  onChange,
  onGuides,
  onDragStateChange,
}: CanvasItemProps): JSX.Element {
  const dragRef = useRef<DragState | null>(null);
  const styles = KIND_STYLES[kind];
  // Tiles are frame-mode: the physical-panel frame stays click-through so
  // the zones/elements inside remain selectable, while the body hit layer /
  // edge strips / label tab keep the frame itself grabbable.
  const frameMode = kind === 'tile';
  /**
   * Resize handles available for this item. Aspect-locked items expose
   * only corner handles — edge handles would force ratio recovery in
   * one direction, which looks wrong; corners scale naturally.
   */
  const activeHandles = aspectRatio
    ? HANDLES.filter((h) => h.h.length === 2)
    : HANDLES;

  function begin(
    e: ReactPointerEvent<HTMLElement>,
    mode: 'move' | ResizeHandle,
  ): void {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      mode,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startRect: rect,
      captureEl: e.currentTarget,
    };
    onDragStateChange?.(true);
  }

  function handlePointerMove(e: ReactPointerEvent<HTMLElement>): void {
    const st = dragRef.current;
    if (!st) return;
    const dx = (e.clientX - st.startClientX) / scale;
    const dy = (e.clientY - st.startClientY) / scale;
    const tol = SNAP_SCREEN_PX / scale;

    if (st.mode === 'move') {
      const snapped = snapForMove(
        { ...st.startRect, x: st.startRect.x + dx, y: st.startRect.y + dy },
        siblings,
        tol,
      );
      onChange(snapped.rect);
      onGuides(snapped.guides);
      return;
    }

    const handle = st.mode;
    let { x, y, w, h } = st.startRect;
    if (handle.includes('w')) {
      x = st.startRect.x + dx;
      w = st.startRect.w - dx;
    }
    if (handle.includes('e')) w = st.startRect.w + dx;
    if (handle.includes('n')) {
      y = st.startRect.y + dy;
      h = st.startRect.h - dy;
    }
    if (handle.includes('s')) h = st.startRect.h + dy;

    // Aspect-lock: re-derive the dependent axis from the dominant one
    // and re-anchor the opposite corner so the rect grows from where
    // the operator expects. Edge handles are filtered out above, so
    // we only have to think about the four corner handles here.
    if (aspectRatio && handle.length === 2) {
      const scaleW = Math.abs(w / st.startRect.w);
      const scaleH = Math.abs(h / st.startRect.h);
      const factor = Math.max(scaleW, scaleH);
      w = Math.max(1, Math.sign(w) * st.startRect.w * factor);
      h = w / aspectRatio;
      const anchorRight = !handle.includes('w');
      const anchorBottom = !handle.includes('n');
      x = anchorRight
        ? st.startRect.x
        : st.startRect.x + st.startRect.w - w;
      y = anchorBottom
        ? st.startRect.y
        : st.startRect.y + st.startRect.h - h;
    }

    const snapped = snapForResize(
      { x, y, w, h },
      handle,
      siblings,
      tol,
    );
    onChange(enforceMinSize(snapped.rect));
    onGuides(snapped.guides);
  }

  function endDrag(e: ReactPointerEvent<HTMLElement>): void {
    const st = dragRef.current;
    if (!st) return;
    dragRef.current = null;
    onGuides([]);
    onDragStateChange?.(false);
    if (st.captureEl.hasPointerCapture(e.pointerId)) {
      st.captureEl.releasePointerCapture(e.pointerId);
    }
  }

  const dragHandlers = {
    onPointerMove: handlePointerMove,
    onPointerUp: endDrag,
    onPointerCancel: endDrag,
  };

  /** Select then start moving — shared by the body and frame grab targets. */
  function grab(e: ReactPointerEvent<HTMLElement>): void {
    onSelect();
    begin(e, 'move');
  }

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={label}
      aria-pressed={selected}
      onFocus={onSelect}
      onPointerDown={frameMode ? undefined : grab}
      {...(frameMode ? {} : dragHandlers)}
      className={cn(
        'absolute box-border border-2 outline-none select-none touch-none',
        styles.fill,
        selected ? styles.selected : styles.base,
        frameMode
          ? 'pointer-events-none'
          : dragRef.current
            ? 'cursor-grabbing'
            : 'cursor-grab',
      )}
      style={{
        left: rect.x * scale,
        top: rect.y * scale,
        width: rect.w * scale,
        height: rect.h * scale,
        zIndex: selected ? 30 : undefined,
      }}
    >
      {/*
       * Frame-mode body hit layer (QA-7). The tile's outer div is
       * pointer-events-none so zones/elements positioned inside it stay
       * selectable; without this, a plain click on the frame interior fell
       * through to the canvas pasteboard and cleared the selection instead of
       * selecting the tile. This inset-0 layer re-enables a select-and-move
       * grab on the whole body. It is the FIRST child so it sits beneath the
       * label (z-10), the edge strips, and the resize handles (z-20) within
       * the tile, and — crucially — beneath the zone/element siblings that are
       * rendered after this tile in the canvas (later DOM siblings paint on
       * top), so a click on an overlapping child still selects that child. The
       * preserved child pass-through documented above stays intact.
       */}
      {frameMode ? (
        <span
          onPointerDown={grab}
          {...dragHandlers}
          aria-hidden
          className="pointer-events-auto absolute inset-0 cursor-grab"
        />
      ) : null}

      <span
        onPointerDown={frameMode ? grab : undefined}
        {...(frameMode ? dragHandlers : {})}
        className={cn(
          'absolute left-0 top-0 z-10 max-w-full truncate',
          'px-1.5 py-0.5 text-[0.6875rem] font-medium leading-tight',
          styles.label,
          frameMode
            ? 'pointer-events-auto cursor-grab'
            : 'pointer-events-none',
        )}
      >
        {label}
        {sublabel ? (
          <span className="ml-1 font-normal opacity-80">· {sublabel}</span>
        ) : null}
      </span>

      {/* Frame-mode edge strips — the tile's draggable border. */}
      {frameMode
        ? EDGE_STRIPS.map((pos) => (
            <span
              key={pos}
              onPointerDown={grab}
              {...dragHandlers}
              className={cn('pointer-events-auto absolute cursor-grab', pos)}
            />
          ))
        : null}

      {selected
        ? activeHandles.map((handle) => (
            <span
              key={handle.h}
              onPointerDown={(e) => begin(e, handle.h)}
              {...dragHandlers}
              className={cn(
                'pointer-events-auto absolute z-20 h-[0.625rem] w-[0.625rem]',
                'rounded-[0.125rem] border border-white bg-accent-primary shadow',
                handle.pos,
              )}
              style={{ cursor: handle.cursor }}
            />
          ))
        : null}
    </div>
  );
}
