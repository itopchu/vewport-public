'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useTranslations } from 'next-intl';
import type { VideoWallRect } from '@vewport/shared-types';
import {
  sortedTiles,
  useVideoWallEditorStore,
  type SelectionKind,
} from '@/stores/videoWallEditorStore';
import { useCanvasWheelZoom } from '@/hooks/useCanvasWheelZoom';
import { useEditorPanZoom } from '@/hooks/useEditorPanZoom';
import { CanvasItem } from './CanvasItem';
import type { SnapGuide } from './snap';

/** Does a logical-px point lie inside an axis-aligned rect? */
function containsPoint(rect: VideoWallRect, x: number, y: number): boolean {
  return x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
}

/** Logical-px padding around the playground's stable world bounds. */
const WORLD_PAD = 1500;
/**
 * Hysteresis (logical px) before the world grows. Items can wander up
 * to this far past the existing world before bounds expand, so small
 * drags inside the world produce no reflow — the camera stays fixed
 * while moving items.
 */
const WORLD_GROW_HYSTERESIS = 300;
/** Distance from a viewport edge (screen px) where auto-pan starts during a drag. */
const EDGE_PAN_THRESHOLD = 64;
/** Max scroll-per-frame at the very edge (screen px). Ramps linearly from 0 to this. */
const EDGE_PAN_MAX = 22;

interface VideoWallCanvasProps {
  /** Map of playlistId → playlist name for zone sublabels. */
  playlistNames: Record<string, string>;
}

interface IdRect {
  id: string;
  rect: VideoWallRect;
}

/**
 * The unbounded layout playground. Renders every tile, zone and direct
 * element as a draggable `CanvasItem`, draws alignment guides during a
 * drag, and deselects on an empty-canvas click.
 *
 * World bounds are stable: initialised from the loaded layout's
 * extent (with `WORLD_PAD` padding), they only ever expand, and only
 * when an item pushes past them by more than `WORLD_GROW_HYSTERESIS`.
 * That stability is what keeps the camera fixed while items are
 * dragged — small movements inside the existing world cause no reflow.
 * An inner wrapper is offset by `view.originX/Y` so `CanvasItem`'s
 * natural `rect.x * scale` math still places it correctly on screen.
 *
 * When the cursor approaches a viewport edge during a drag, the
 * container scrolls itself so the operator can continue dragging into
 * what would otherwise be off-screen territory (see the rAF loop
 * gated by `dragging`).
 *
 * Render order is tile → zone → element so the physical-panel frames
 * sit behind the content regions, which sit behind direct elements; a
 * selected item is lifted above all of them.
 */
export function VideoWallCanvas({ playlistNames }: VideoWallCanvasProps): JSX.Element {
  const layout = useVideoWallEditorStore((s) => s.layout);
  const tiles = useVideoWallEditorStore((s) => s.tiles);
  const zoom = useVideoWallEditorStore((s) => s.zoom);
  const snapEnabled = useVideoWallEditorStore((s) => s.snapEnabled);
  const selection = useVideoWallEditorStore((s) => s.selection);
  const select = useVideoWallEditorStore((s) => s.select);
  const clearSelection = useVideoWallEditorStore((s) => s.clearSelection);
  const setZoom = useVideoWallEditorStore((s) => s.setZoom);
  const setRect = useVideoWallEditorStore((s) => s.setRect);
  const removeSelected = useVideoWallEditorStore((s) => s.removeSelected);
  const t = useTranslations('videoWalls.editor.canvas');
  const tTileStatus = useTranslations('videoWalls.editor.tiles.statuses');

  const [guides, setGuides] = useState<SnapGuide[]>([]);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);

  // Wall tiles in stable stack order.
  const tileList = useMemo(() => sortedTiles(tiles), [tiles]);

  /** All item rects keyed by id — the snap-target pool. */
  const allRects = useMemo<IdRect[]>(() => {
    if (!layout) return [];
    return [
      ...tileList.map((tile) => ({ id: tile.id, rect: tile.viewport })),
      ...layout.zones.map((z) => ({ id: z.id, rect: z.rect })),
      ...layout.elements.map((e) => ({ id: e.id, rect: e.rect })),
    ];
  }, [layout, tileList]);

  /**
   * Bounding box of everything currently on the playground. Used only
   * as the *desired* world extent — the actual world below applies
   * hysteresis on top of this so live drags don't reflow the canvas.
   */
  const itemBounds = useMemo(() => {
    if (allRects.length === 0) {
      return { minX: 0, minY: 0, maxX: 1920, maxY: 1080 };
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const { rect } of allRects) {
      if (rect.x < minX) minX = rect.x;
      if (rect.y < minY) minY = rect.y;
      if (rect.x + rect.w > maxX) maxX = rect.x + rect.w;
      if (rect.y + rect.h > maxY) maxY = rect.y + rect.h;
    }
    return { minX, minY, maxX, maxY };
  }, [allRects]);

  /**
   * Stable world bounds. Initialised from the layout the first time
   * it's available, then only ever expanded — never contracted — and
   * only when an item pushes past the current bounds by more than
   * `WORLD_GROW_HYSTERESIS`. This is what keeps the camera fixed while
   * the operator drags items around inside the existing world.
   */
  const [view, setView] = useState<{
    originX: number;
    originY: number;
    worldW: number;
    worldH: number;
  }>(() => ({
    originX: itemBounds.minX - WORLD_PAD,
    originY: itemBounds.minY - WORLD_PAD,
    worldW: itemBounds.maxX - itemBounds.minX + WORLD_PAD * 2,
    worldH: itemBounds.maxY - itemBounds.minY + WORLD_PAD * 2,
  }));

  /**
   * Grow the world when items reach near its edges. Re-runs on every
   * geometry change; falls through with no state update when current
   * bounds already cover the items, which is the common case during a
   * drag and the entire reason this whole approach exists.
   */
  useEffect(() => {
    setView((prev) => {
      const needMinX = itemBounds.minX - WORLD_GROW_HYSTERESIS;
      const needMinY = itemBounds.minY - WORLD_GROW_HYSTERESIS;
      const needMaxX = itemBounds.maxX + WORLD_GROW_HYSTERESIS;
      const needMaxY = itemBounds.maxY + WORLD_GROW_HYSTERESIS;
      const curMaxX = prev.originX + prev.worldW;
      const curMaxY = prev.originY + prev.worldH;
      if (
        needMinX >= prev.originX &&
        needMinY >= prev.originY &&
        needMaxX <= curMaxX &&
        needMaxY <= curMaxY
      ) {
        return prev;
      }
      const newMinX = Math.min(prev.originX, needMinX - WORLD_PAD);
      const newMinY = Math.min(prev.originY, needMinY - WORLD_PAD);
      const newMaxX = Math.max(curMaxX, needMaxX + WORLD_PAD);
      const newMaxY = Math.max(curMaxY, needMaxY + WORLD_PAD);
      return {
        originX: newMinX,
        originY: newMinY,
        worldW: newMaxX - newMinX,
        worldH: newMaxY - newMinY,
      };
    });
  }, [itemBounds]);

  // Cursor-anchored Ctrl/Cmd/Alt+wheel zoom (shared with the composition
  // composer). The inner layer is offset by the world origin, so the hook
  // anchors against `view.originX/Y`.
  useCanvasWheelZoom({
    scrollRef,
    innerRef,
    zoom,
    setZoom,
    origin: { x: view.originX, y: view.originY },
  });

  // Space-hold + middle-mouse drag panning (shared with the composition
  // composer; parity with the designer's canvas navigation). The hook
  // owns the grab/grabbing cursor and intercepts pan presses in the
  // capture phase so item selection never fires mid-pan.
  useEditorPanZoom({ scrollRef });

  /**
   * Edge auto-pan during a drag. CanvasItem signals `dragging` up
   * through `onDragStateChange`; while that's true, a rAF loop reads
   * the last pointer position and scrolls the container whenever the
   * cursor enters the threshold around any edge. Scroll speed ramps
   * linearly from 0 at the threshold to `EDGE_PAN_MAX` right at the
   * edge so the operator gets fine control near the boundary.
   *
   * Crucially, the world above never shrinks, so the room the canvas
   * scrolls into is always there waiting — no jitter from reflow.
   */
  const [dragging, setDragging] = useState<boolean>(false);
  const pointerPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  useEffect(() => {
    function onPointerMove(e: PointerEvent): void {
      pointerPosRef.current = { x: e.clientX, y: e.clientY };
    }
    window.addEventListener('pointermove', onPointerMove);
    return () => window.removeEventListener('pointermove', onPointerMove);
  }, []);

  useEffect(() => {
    if (!dragging) return;
    const container = scrollRef.current;
    if (!container) return;
    let rafId = 0;

    function tick(): void {
      if (!container) return;
      const { x, y } = pointerPosRef.current;
      const rect = container.getBoundingClientRect();
      let dx = 0;
      let dy = 0;
      const leftGap = x - rect.left;
      const rightGap = rect.right - x;
      const topGap = y - rect.top;
      const bottomGap = rect.bottom - y;
      if (leftGap < EDGE_PAN_THRESHOLD) {
        dx = -((EDGE_PAN_THRESHOLD - Math.max(0, leftGap)) / EDGE_PAN_THRESHOLD) * EDGE_PAN_MAX;
      } else if (rightGap < EDGE_PAN_THRESHOLD) {
        dx = ((EDGE_PAN_THRESHOLD - Math.max(0, rightGap)) / EDGE_PAN_THRESHOLD) * EDGE_PAN_MAX;
      }
      if (topGap < EDGE_PAN_THRESHOLD) {
        dy = -((EDGE_PAN_THRESHOLD - Math.max(0, topGap)) / EDGE_PAN_THRESHOLD) * EDGE_PAN_MAX;
      } else if (bottomGap < EDGE_PAN_THRESHOLD) {
        dy = ((EDGE_PAN_THRESHOLD - Math.max(0, bottomGap)) / EDGE_PAN_THRESHOLD) * EDGE_PAN_MAX;
      }
      if (dx !== 0 || dy !== 0) {
        container.scrollBy(dx, dy);
      }
      rafId = requestAnimationFrame(tick);
    }
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [dragging]);

  const handleDragStateChange = useCallback((v: boolean): void => {
    setDragging(v);
  }, []);

  /**
   * Alt+pointerdown anywhere on the canvas cycles through items
   * stacked under the cursor — the escape hatch when overlapping makes
   * the topmost item the only thing a plain click can grab. We capture
   * the event before any `CanvasItem` sees it so a buried zone or
   * tile can be selected without first moving whatever sits on top.
   */
  function handleCanvasPointerDownCapture(e: ReactPointerEvent<HTMLDivElement>): void {
    if (!e.altKey || e.button !== 0) return;
    const current = layout;
    if (!current) return;
    const inner = innerRef.current;
    if (!inner) return;
    const rect = inner.getBoundingClientRect();
    const worldX = (e.clientX - rect.left) / zoom + view.originX;
    const worldY = (e.clientY - rect.top) / zoom + view.originY;
    const candidates: { kind: SelectionKind; id: string }[] = [];
    for (const tile of tileList) {
      if (containsPoint(tile.viewport, worldX, worldY))
        candidates.push({ kind: 'tile', id: tile.id });
    }
    for (const z of current.zones) {
      if (containsPoint(z.rect, worldX, worldY)) candidates.push({ kind: 'zone', id: z.id });
    }
    for (const el of current.elements) {
      if (containsPoint(el.rect, worldX, worldY)) candidates.push({ kind: 'element', id: el.id });
    }
    if (candidates.length === 0) return;
    // Topmost first matches click expectations.
    candidates.reverse();
    e.preventDefault();
    e.stopPropagation();
    const here = selection
      ? candidates.findIndex((c) => c.kind === selection.kind && c.id === selection.id)
      : -1;
    const next = candidates[(here + 1) % candidates.length];
    if (!next) return;
    select(next.kind, next.id);
  }

  if (!layout) return <div />;

  const displayW = view.worldW * zoom;
  const displayH = view.worldH * zoom;
  const originX = view.originX;
  const originY = view.originY;
  // The bounded virtual-canvas frame (camera area). Walls predating the
  // field default to 1920×1080, matching the api default.
  const virtualW = layout.virtualW || 1920;
  const virtualH = layout.virtualH || 1080;

  // Snap-target pool for one dragged item: every OTHER item's rect PLUS
  // the bounded virtual-canvas frame (0,0 → virtualW,virtualH). Feeding
  // the frame through the same pool gives its edges, centre lines and —
  // via the per-axis edge anchors combining — its corners as snap
  // targets, so items align to the camera area, not only to siblings.
  const siblingsExcept = (id: string): VideoWallRect[] =>
    snapEnabled
      ? [
          ...allRects.filter((r) => r.id !== id).map((r) => r.rect),
          { x: 0, y: 0, w: virtualW, h: virtualH },
        ]
      : [];

  /** The geometry of the currently selected item, dispatched by kind. */
  const selectedRect = (): VideoWallRect | null => {
    if (!selection) return null;
    if (selection.kind === 'zone')
      return layout.zones.find((z) => z.id === selection.id)?.rect ?? null;
    if (selection.kind === 'element')
      return layout.elements.find((el) => el.id === selection.id)?.rect ?? null;
    return tiles[selection.id]?.viewport ?? null;
  };

  /**
   * Keyboard operation of the selected item when the canvas has focus: arrow
   * keys nudge it (1 px, or 10 px with Shift), Delete/Backspace removes it. A
   * no-op when nothing is selected. Lives on the focusable canvas container so
   * it never competes with text entry in the properties panel.
   */
  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (!selection) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      // A native tile is a SERVER ROW — removing it requires the inspector's
      // confirmed Remove-tile (DELETE + store removal), so the bare Delete
      // key never silently desyncs the working copy from the server.
      if (selection.kind !== 'tile') removeSelected();
      return;
    }
    const rect = selectedRect();
    if (!rect) return;
    const step = e.shiftKey ? 10 : 1;
    let dx = 0;
    let dy = 0;
    switch (e.key) {
      case 'ArrowLeft':
        dx = -step;
        break;
      case 'ArrowRight':
        dx = step;
        break;
      case 'ArrowUp':
        dy = -step;
        break;
      case 'ArrowDown':
        dy = step;
        break;
      default:
        return;
    }
    e.preventDefault();
    setRect(selection.kind, selection.id, {
      ...rect,
      x: rect.x + dx,
      y: rect.y + dy,
    });
  };

  return (
    <div
      ref={scrollRef}
      data-tour-id="videowall-canvas"
      onPointerDownCapture={handleCanvasPointerDownCapture}
      onKeyDown={handleKeyDown}
      tabIndex={0}
      // `application` role passes arrow/Delete keys to our handler instead of
      // the screen-reader virtual cursor; the label announces the current
      // selection and the available key operations.
      role="application"
      aria-label={selection ? t('ariaSelected') : t('ariaEmpty')}
      aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Delete"
      className="relative h-full w-full overflow-auto bg-pasteboard focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[color:var(--accent-ring)]"
    >
      {/*
       * Centering wrapper (mirrors the composition composer). At LEAST the
       * viewport size (min-h/w-full) so a small canvas sits centred, but it
       * grows with the zoomed canvas so the scroll container pans over it from
       * its true origin. Centering MUST live here, not on the overflow-auto
       * scroll container: flexbox `justify-center` directly on an overflow box
       * pushes the start (left/top) edge into unscrollable negative space when
       * the content grows past the viewport — which pinned the zoomed canvas to
       * the far left and broke cursor-anchored zoom.
       */}
      <div className="flex min-h-full min-w-full items-center justify-center p-8">
        <div
          ref={innerRef}
          className="relative shrink-0 bg-bg-secondary"
          style={{ width: displayW, height: displayH }}
          // Deselect only when the pointer lands on the empty pasteboard itself,
          // never when it bubbles up from an item. A tile frame renders its body
          // pointer-events-none so a click on its interior would otherwise
          // fall through to here and clear the selection (QA-7) — guarding on
          // `target === currentTarget` keeps that interior click as a select.
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) clearSelection();
          }}
        >
          {/* Faint reference grid spans the whole scrollable world. */}
          <div
            className="pointer-events-none absolute inset-0 opacity-[0.35]"
            style={{
              backgroundSize: `${80 * zoom}px ${80 * zoom}px`,
              backgroundImage:
                'linear-gradient(to right, var(--border-1) 1px, transparent 1px),' +
                'linear-gradient(to bottom, var(--border-1) 1px, transparent 1px)',
            }}
          />

          {/*
           * Inner wrapper offset by the bounding-box origin. Items live
           * inside it in natural logical-px coordinates (CanvasItem does
           * its own `rect.x * scale` math) and end up at the right place
           * on screen because of this single transform.
           */}
          <div
            className="absolute left-0 top-0"
            style={{
              transform: `translate(${-originX * zoom}px, ${-originY * zoom}px)`,
            }}
          >
            {/* Origin crosshair so the operator has a reference point. */}
            <div
              className="pointer-events-none absolute z-10"
              style={{ left: 0, top: 0, width: 1, height: 1 }}
            >
              <div className="absolute -top-3 -left-px h-6 w-px bg-text-tertiary opacity-60" />
              <div className="absolute -left-3 -top-px h-px w-6 bg-text-tertiary opacity-60" />
            </div>

            {/*
             * The bounded virtual-canvas frame: the camera area at
             * 0,0 → virtualW,virtualH in canvas coords. Screens and zones
             * placed inside it are what the player renders; the dashed
             * accent border + faint fill make the bounded region legible
             * against the unbounded playground around it. Drawn behind all
             * items so it never intercepts pointer events.
             */}
            <div
              className="pointer-events-none absolute rounded-sm border border-dashed border-accent-primary/70 bg-accent-primary/[0.04]"
              style={{
                left: 0,
                top: 0,
                width: virtualW * zoom,
                height: virtualH * zoom,
              }}
              data-testid="layout-editor-virtual-frame"
            >
              <span className="absolute left-0 top-0 -translate-y-full rounded-t-sm bg-accent-primary/70 px-1.5 py-0.5 font-mono text-[0.625rem] leading-none text-[color:var(--accent-on)]">
                {virtualW}×{virtualH}
              </span>
            </div>

            {/* Wall tiles — physical-panel frames, aspect-locked from the
                tile's own reduced ratio. Painted behind zones/elements. */}
            {tileList.map((tile) => (
              <CanvasItem
                key={`tile-${tile.id}`}
                kind="tile"
                id={tile.id}
                rect={tile.viewport}
                label={tile.name}
                sublabel={tTileStatus(tile.status)}
                scale={zoom}
                selected={selection?.kind === 'tile' && selection.id === tile.id}
                siblings={siblingsExcept(tile.id)}
                aspectRatio={
                  tile.aspectH > 0 ? tile.aspectW / tile.aspectH : undefined
                }
                onSelect={() => select('tile', tile.id)}
                onChange={(rect) => setRect('tile', tile.id, rect)}
                onGuides={setGuides}
                onDragStateChange={handleDragStateChange}
              />
            ))}

            {layout.zones.map((z) => (
              <CanvasItem
                key={`zone-${z.id}`}
                kind="zone"
                id={z.id}
                rect={z.rect}
                label={z.name}
                sublabel={z.playlistId ? (playlistNames[z.playlistId] ?? 'playlist') : undefined}
                scale={zoom}
                selected={selection?.kind === 'zone' && selection.id === z.id}
                siblings={siblingsExcept(z.id)}
                onSelect={() => select('zone', z.id)}
                onChange={(rect) => setRect('zone', z.id, rect)}
                onGuides={setGuides}
                onDragStateChange={handleDragStateChange}
              />
            ))}

            {layout.elements.map((e) => (
              <CanvasItem
                key={`element-${e.id}`}
                kind="element"
                id={e.id}
                rect={e.rect}
                label={e.kind}
                scale={zoom}
                selected={selection?.kind === 'element' && selection.id === e.id}
                siblings={siblingsExcept(e.id)}
                onSelect={() => select('element', e.id)}
                onChange={(rect) => setRect('element', e.id, rect)}
                onGuides={setGuides}
                onDragStateChange={handleDragStateChange}
              />
            ))}

            {/* Alignment guides drawn over everything during a drag. */}
            {guides.map((g, i) =>
              g.axis === 'x' ? (
                <div
                  key={`g-x-${i}`}
                  className="pointer-events-none absolute top-0 z-40 w-px bg-sky-400"
                  style={{ left: g.pos * zoom, height: displayH }}
                />
              ) : (
                <div
                  key={`g-y-${i}`}
                  className="pointer-events-none absolute left-0 z-40 h-px bg-sky-400"
                  style={{ top: g.pos * zoom, width: displayW }}
                />
              ),
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
