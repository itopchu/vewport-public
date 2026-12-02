'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { useTranslations } from 'next-intl';
import type {
  EditorEntityKind,
  Placement,
  PlacementContent,
} from '@vewport/shared-types';
import {
  MAX_ZOOM,
  MIN_ZOOM,
  useCompositionEditorStore,
} from '@/stores/compositionEditorStore';
import { useCanvasWheelZoom } from '@/hooks/useCanvasWheelZoom';
import { useEditorPanZoom } from '@/hooks/useEditorPanZoom';
import { useEntityBinding } from '@/hooks/useEntityBinding';
import { cn } from '@/lib/utils';
import { PlacementItem } from './PlacementItem';
import { usePlacementContent } from './usePlacementContent';
import { LIBRARY_DND_MIME } from './library-dnd';
import type { SnapGuide, SnapRect } from '@/components/shared/editor/canvas-snap';

/** How long a placement border pulses after an external content update. */
const PULSE_MS = 1600;

/**
 * Headless per-placement subscription to external content updates (Phase 6c).
 * One mounted per design/media placement so it can call the `useEntityBinding`
 * hook unconditionally. On a foreign update it re-resolves the referenced id
 * and pulses the placement border. Renders nothing.
 */
function PlacementBinding({
  kind,
  entityId,
  entityName,
  onRefresh,
  onPulse,
}: {
  kind: EditorEntityKind;
  entityId: string;
  entityName?: string;
  onRefresh: (kind: EditorEntityKind, id: string) => void;
  onPulse: () => void;
}): null {
  useEntityBinding(kind, entityId, {
    entityName,
    onExternalUpdate: () => {
      onRefresh(kind, entityId);
      onPulse();
    },
  });
  return null;
}

/** The (design|media) entity a placement resolves to, or null for others. */
function placementEntity(
  placement: Placement,
): { kind: EditorEntityKind; id: string } | null {
  const c = placement.content;
  if (c.kind === 'design') return { kind: 'design', id: c.designId };
  if (c.kind === 'media') return { kind: 'media', id: c.mediaAssetId };
  return null;
}

/**
 * The composition canvas surface. Unlike the layout canvas (unbounded
 * world), a composition has a fixed `canvasW × canvasH` frame, so this
 * is simpler: a scrollable, zoomable viewport holding one frame; each
 * Placement is positioned absolutely in canvas px scaled by `zoom`.
 *
 * It is also a drop target for the library panel (HTML5 drag) and
 * deselects on empty-canvas click.
 */
export function CompositionCanvas(): JSX.Element {
  const composition = useCompositionEditorStore((s) => s.composition);
  const placements = useCompositionEditorStore((s) => s.placements);
  const zoom = useCompositionEditorStore((s) => s.zoom);
  const snapEnabled = useCompositionEditorStore((s) => s.snapEnabled);
  const selectedId = useCompositionEditorStore((s) => s.selectedId);
  const select = useCompositionEditorStore((s) => s.select);
  const setTransform = useCompositionEditorStore((s) => s.setTransform);
  const removePlacement = useCompositionEditorStore((s) => s.removePlacement);
  const setZoom = useCompositionEditorStore((s) => s.setZoom);
  const addPlacement = useCompositionEditorStore((s) => s.addPlacement);
  const t = useTranslations('compositions.editor.canvas');

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  const [dragOver, setDragOver] = useState<boolean>(false);
  // Placement ids currently pulsing after an external content update.
  const [pulsing, setPulsing] = useState<ReadonlySet<string>>(new Set());
  const pulseTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map(),
  );

  // Resolve each placement's referenced design / media so the canvas shows
  // a real preview instead of a typed icon.
  const { designsById, mediaById, refresh } = usePlacementContent(placements);

  // Phase 6c — when an open placement's content is edited elsewhere, the
  // binding re-fetches the id (via `refresh`) and pulses that placement.
  const pulsePlacement = useCallback((placementId: string): void => {
    setPulsing((prev) => {
      if (prev.has(placementId)) return prev;
      const next = new Set(prev);
      next.add(placementId);
      return next;
    });
    const timers = pulseTimers.current;
    const existing = timers.get(placementId);
    if (existing) clearTimeout(existing);
    timers.set(
      placementId,
      setTimeout(() => {
        timers.delete(placementId);
        setPulsing((prev) => {
          if (!prev.has(placementId)) return prev;
          const next = new Set(prev);
          next.delete(placementId);
          return next;
        });
      }, PULSE_MS),
    );
  }, []);

  // Subscribe the composition being edited to external updates: toast only
  // (no canvas mutation — the composer keeps the user's in-progress edits).
  useEntityBinding('composition', composition?.id ?? null, {
    entityName: composition?.name,
  });

  // Clear any outstanding pulse timers on unmount.
  useEffect(() => {
    const timers = pulseTimers.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  // Cursor-anchored Ctrl/Cmd/Alt+wheel zoom (shared with the video-wall
  // editor) — a native capture-phase listener so the browser's page zoom
  // never fires. The frame is the world origin (0,0) of the fixed canvas.
  useCanvasWheelZoom({
    scrollRef: viewportRef,
    innerRef: frameRef,
    zoom,
    setZoom,
    min: MIN_ZOOM,
    max: MAX_ZOOM,
  });

  // Space-hold + middle-mouse drag panning (shared with the video-wall
  // editor; parity with the designer's canvas navigation). The hook owns
  // the grab/grabbing cursor and intercepts pan presses in the capture
  // phase so placement selection never fires mid-pan.
  useEditorPanZoom({ scrollRef: viewportRef });

  if (!composition) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-text-tertiary">
        …
      </div>
    );
  }

  const canvas = { w: composition.canvasW, h: composition.canvasH };
  const ordered = [...placements].sort(
    (a, b) => a.transform.zIndex - b.transform.zIndex,
  );

  /** Convert a drop/click client point to canvas coordinates. */
  const toCanvasPoint = (
    clientX: number,
    clientY: number,
  ): { x: number; y: number } | null => {
    const frame = frameRef.current;
    if (!frame) return null;
    const rect = frame.getBoundingClientRect();
    return {
      x: (clientX - rect.left) / zoom,
      y: (clientY - rect.top) / zoom,
    };
  };

  const onDrop = (e: ReactDragEvent): void => {
    e.preventDefault();
    setDragOver(false);
    const raw = e.dataTransfer.getData(LIBRARY_DND_MIME);
    if (!raw) return;
    let content: PlacementContent;
    try {
      content = JSON.parse(raw) as PlacementContent;
    } catch {
      return;
    }
    const id = addPlacement(content);
    // Re-centre the default-sized placement on the drop point.
    const point = toCanvasPoint(e.clientX, e.clientY);
    if (point && id) {
      const created = useCompositionEditorStore
        .getState()
        .placements.find((p) => p.id === id);
      if (created) {
        setTransform(id, {
          ...created.transform,
          x: Math.round(point.x - created.transform.w / 2),
          y: Math.round(point.y - created.transform.h / 2),
        });
      }
    }
  };

  /**
   * Keyboard operation of the selected placement when the canvas has focus:
   * arrow keys nudge it (1 px, or 10 px with Shift), Delete/Backspace removes
   * it. A no-op when nothing is selected. The handler lives on the focusable
   * canvas container so it never competes with text entry in the properties
   * panel (a separate subtree).
   */
  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (!selectedId) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      removePlacement(selectedId);
      return;
    }
    const placement = placements.find((p) => p.id === selectedId);
    if (!placement) return;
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
    setTransform(selectedId, {
      ...placement.transform,
      x: placement.transform.x + dx,
      y: placement.transform.y + dy,
    });
  };

  return (
    <div
      ref={viewportRef}
      data-testid="composition-canvas-viewport"
      data-tour-id="composition-canvas"
      className="relative h-full w-full overflow-auto bg-pasteboard focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[color:var(--accent-ring)]"
      tabIndex={0}
      // `application` role tells screen readers to pass arrow/Delete keys to
      // our handler instead of their virtual cursor; the label announces the
      // current selection and the available key operations.
      role="application"
      aria-label={selectedId ? t('ariaSelected') : t('ariaEmpty')}
      aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Delete"
      onKeyDown={handleKeyDown}
      onPointerDown={(e) => {
        // Empty-canvas click clears selection (children stopPropagation).
        if (e.target === e.currentTarget) select(null);
      }}
    >
      {/* Phase 6c — headless per-placement external-update subscriptions.
          One per unique (kind,id) so each can call `useEntityBinding`
          unconditionally; foreign updates re-resolve the preview + pulse. */}
      {Array.from(
        new Map(
          ordered.flatMap((placement) => {
            const entity = placementEntity(placement);
            return entity
              ? ([
                  [
                    entity.kind + ':' + entity.id,
                    { placement, entity },
                  ],
                ] as const)
              : [];
          }),
        ).values(),
      ).map(({ placement, entity }) => (
        <PlacementBinding
          key={'bind:' + entity.kind + ':' + entity.id}
          kind={entity.kind}
          entityId={entity.id}
          entityName={placement.name ?? undefined}
          onRefresh={refresh}
          onPulse={() => {
            // Pulse every placement that references this changed entity.
            for (const p of placements) {
              const e = placementEntity(p);
              if (e && e.kind === entity.kind && e.id === entity.id) {
                pulsePlacement(p.id);
              }
            }
          }}
        />
      ))}
      <div className="flex min-h-full min-w-full items-center justify-center p-4 sm:p-6">
        <div
          ref={frameRef}
          data-testid="composition-canvas-frame"
          className={cn(
            // `isolate` makes the frame its own stacking context. Without
            // it every placement's user-set `transform.zIndex` (and the snap
            // guides below) competes at the ROOT — which is why the guides
            // were hand-set to 1001, one above --z-dropdown. Contained here,
            // canvas stacking can never reach app chrome again.
            'relative isolate shrink-0 shadow-2xl ring-1 ring-border',
            dragOver && 'ring-2 ring-accent-primary',
          )}
          style={{
            width: canvas.w * zoom,
            height: canvas.h * zoom,
            backgroundColor: composition.backgroundColor ?? '#0a0a0a',
          }}
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) select(null);
          }}
          onDragOver={(e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            if (!dragOver) setDragOver(true);
          }}
          onDragLeave={(e) => {
            if (e.target === e.currentTarget) setDragOver(false);
          }}
          onDrop={onDrop}
        >
          {ordered.map((placement) => {
            const siblings: SnapRect[] = placements
              .filter((p) => p.id !== placement.id)
              .map((p) => ({
                x: p.transform.x,
                y: p.transform.y,
                w: p.transform.w,
                h: p.transform.h,
              }));
            const content = placement.content;
            const preview =
              content.kind === 'design'
                ? { design: designsById[content.designId] }
                : content.kind === 'media'
                  ? { media: mediaById[content.mediaAssetId] }
                  : undefined;
            return (
              <PlacementItem
                key={placement.id}
                placement={placement}
                scale={zoom}
                selected={placement.id === selectedId}
                siblings={siblings}
                canvas={canvas}
                snapEnabled={snapEnabled}
                onSelect={() => select(placement.id)}
                onChange={(transform) => setTransform(placement.id, transform)}
                onGuides={setGuides}
                preview={preview}
                pulsing={pulsing.has(placement.id)}
              />
            );
          })}

          {/* Snap guide overlay (canvas-px → screen-px via zoom). */}
          {guides.map((g, i) =>
            g.axis === 'x' ? (
              <span
                key={`gx-${i}`}
                className="pointer-events-none absolute top-0 z-canvas-guide h-full w-px bg-accent-primary"
                style={{ left: g.pos * zoom }}
              />
            ) : (
              <span
                key={`gy-${i}`}
                className="pointer-events-none absolute left-0 z-canvas-guide h-px w-full bg-accent-primary"
                style={{ top: g.pos * zoom }}
              />
            ),
          )}
        </div>
      </div>
    </div>
  );
}
