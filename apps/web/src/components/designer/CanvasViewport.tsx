'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DragEvent, MouseEvent as ReactMouseEvent } from 'react';
import { useTranslations } from 'next-intl';
import type { DesignData } from '@vewport/shared-types';
import { ElementType } from '@vewport/shared-types';
import { MousePointer2 } from 'lucide-react';
import { CanvasMount } from './CanvasMount';
import { CanvasContextMenu, type CanvasContextMenuState } from './CanvasContextMenu';
import { CanvasRulers } from './CanvasRulers';
import { useDesignEngine } from './DesignerEngineContext';
import { useDesignerStore } from '@/stores/designerStore';
import { useUIStore } from '@/stores/uiStore';
import { useEditorPanZoom } from '@/hooks/useEditorPanZoom';
import { useCanvasWheelZoom } from '@/hooks/useCanvasWheelZoom';
import { cn } from '@/lib/utils';
import {
  DRAG_MIME,
  MIN_ZOOM,
  MAX_ZOOM,
  clampZoom,
  computeCanvasDropCoords,
  computeSpacerGeometry,
  panToScroll as panToScrollGeom,
  scrollToPan as scrollToPanGeom,
  spawnElement,
  spawnShapeAtRect,
  spawnWidgetPlugin,
  type DragPayload,
} from './designer-utils';
import type { ShapeKind } from '@vewport/shared-types';

// Stable no-op for useCanvasWheelZoom's `setZoom` — the designer applies
// zoom through `applyZoomAtCursor` (Fabric viewportTransform), so the hook's
// default DOM-scale setter is never used. Module-level so the hook's
// listener effect never re-binds.
const NOOP_SET_ZOOM = (): void => {};

interface CanvasViewportProps {
  width: number;
  height: number;
  backgroundColor?: string;
  initialCanvasData?: DesignData | null;
}

// Live state for a shape drag-to-draw gesture. `startX/Y` are the
// design-space coords of the press point; `kind` is the shape being
// drawn. Instead of adding a throwaway Fabric object (which would churn
// the layer tree + history every frame), the in-progress rect is painted
// as a cheap absolutely-positioned DOM marquee inside the canvas pane,
// then committed ONCE on release via `spawnShapeAtRect` so the real
// element goes through the normal add → history → select path.
interface DrawState {
  kind: ShapeKind;
  startX: number;
  startY: number;
}

// Screen-space (canvas-local) rect for the live drag marquee. Null when
// no draw gesture is in flight.
interface DrawMarquee {
  left: number;
  top: number;
  width: number;
  height: number;
}

// Pasteboard color comes from the engine in the old model. Now it's
// just a host-level CSS background. Sourced from the shared
// --bg-canvas-pasteboard token so the designer, composer and
// video-wall editors all sit on the exact same opaque grey.
const PASTEBOARD_BG = 'var(--bg-canvas-pasteboard)';

// Re-entrancy guard for the two-way scroll ↔ pan binding. Scroll
// events that we ourselves caused (by writing viewport.scrollLeft)
// must NOT trigger another engine.setPan, which would create a fight
// between the scrollbar position and the tween.
let suppressNextScrollSync = false;

export function CanvasViewport({
  width,
  height,
  backgroundColor = '#ffffff',
  initialCanvasData = null,
}: CanvasViewportProps): JSX.Element {
  const t = useTranslations('designer.canvas');
  const engine = useDesignEngine();
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const spacerRef = useRef<HTMLDivElement | null>(null);
  const canvasPaneRef = useRef<HTMLDivElement | null>(null);
  // Active zoom tween (rAF id); a new tween cancels the previous one
  // so the user can change direction mid-animation without ghosting.
  const zoomTweenRef = useRef<number | null>(null);
  // Live shape drag-to-draw state (design-space anchor + kind). Held in a
  // ref — not React state — so the document-level mousemove listener reads
  // the latest start point without re-subscribing every frame.
  const drawStateRef = useRef<DrawState | null>(null);
  // Guards the once-on-load auto-center so resize-driven re-fits never
  // fire before the initial framing has run.
  const didCenterRef = useRef(false);
  // Space-hold + middle-drag panning is owned by the SHARED editor hook
  // (same one the Composition + video-wall canvases use); it intercepts pan
  // presses in the capture phase and owns the grab/grabbing cursor. We only
  // read `spaceHeld` to gate shape-draw.
  const { spaceHeld } = useEditorPanZoom({ scrollRef: viewportRef });
  const [isDrawing, setIsDrawing] = useState(false);
  const [drawMarquee, setDrawMarquee] = useState<DrawMarquee | null>(null);
  const [contextMenu, setContextMenu] = useState<CanvasContextMenuState>({
    open: false,
    x: 0,
    y: 0,
    targetId: null,
  });

  const zoom = useDesignerStore((s) => s.zoom);
  const selectedIds = useDesignerStore((s) => s.selectedIds);
  const activeTool = useDesignerStore((s) => s.activeTool);
  const activeShapeKind = useDesignerStore((s) => s.activeShapeKind);
  const setActiveTool = useDesignerStore((s) => s.setActiveTool);
  const setRenamingLayerId = useDesignerStore((s) => s.setRenamingLayerId);
  const rulersVisible = useUIStore((s) => s.rulersVisible);
  // Hydration gate: avoid SSR/CSR mismatch when the persisted
  // `rulersVisible: false` paints over the in-memory default `true`.
  const uiHydrated = useUIStore((s) => s.hydrated);
  const showRulers = uiHydrated ? rulersVisible : true;
  // Re-render whenever any element is added/moved so the ghost-spacer
  // size catches up with the new world bounds.
  useDesignerStore((s) => s.layerTreeVersion);
  useDesignerStore((s) => s.canvasVersion);
  const isCanvasEmpty = engine ? engine.getLayerTree().length === 0 : false;

  // ───────────────────── Ghost spacer ─────────────────────
  // The spacer is the scrollable content of the viewport — its size
  // determines what range of design space the user can pan to. It is
  // pointer-events:none so the visible canvas (a sibling absolute
  // layer) receives clicks. Recomputed whenever zoom or world bounds
  // change. The spacer is always at least viewport-sized so the scroll
  // container doesn't visually flicker between scrollable / not.
  //
  // Pannable margin (Figma-style): the design world × zoom can be SMALLER
  // than the viewport at fit zoom, which would make scrollWidth ===
  // clientWidth → the browser clamps scroll to 0 → middle/Space drag pans
  // nothing. We grow the spacer by a generous SCREEN-PIXEL margin on every
  // side AND shift the spacer's design-space origin (minX/minY) by the same
  // margin (in design units) so the two-way scroll ↔ pan binding stays
  // exactly consistent — the operator can always drag the artboard into the
  // surrounding pasteboard, even fully framed at fit zoom.
  const spacer = engine
    ? (() => {
        const v = viewportRef.current;
        // computeSpacerGeometry grows the spacer by one viewport (or the
        // PAN_MARGIN_MIN_PX floor before the DOM is measured) on every side
        // and shifts minX/minY in lockstep — see the scrollToPan/panToScroll
        // conversions and the geometry helper for the invariant.
        return computeSpacerGeometry(
          engine.getDesignWorldBounds(),
          engine.getZoom(),
          v ? v.clientWidth : 0,
          v ? v.clientHeight : 0,
        );
      })()
    : { width: width * zoom, height: height * zoom, minX: 0, minY: 0 };

  // Translate spacer's "left edge in design coords" + the scroll
  // offset into the engine's panX/panY. See math in DesignEngine
  // comments. The host always writes pan via setPan; the engine never
  // reads scrollLeft directly.
  const scrollToPan = useCallback(
    (scrollLeft: number, scrollTop: number, z: number): { x: number; y: number } =>
      scrollToPanGeom(scrollLeft, scrollTop, z, spacer.minX, spacer.minY),
    [spacer.minX, spacer.minY],
  );
  // Inverse: given a desired pan, what scrollLeft/scrollTop produces it?
  const panToScroll = useCallback(
    (panX: number, panY: number, z: number): { left: number; top: number } =>
      panToScrollGeom(panX, panY, z, spacer.minX, spacer.minY),
    [spacer.minX, spacer.minY],
  );
  // Live ref so the once-subscribed scroll handler always reads the
  // latest spacer→pan conversion WITHOUT re-subscribing the effect when
  // the spacer changes. Re-subscribing was the root of the bugs below:
  // a zoom (or an element dragged past the artboard edge) shifts the
  // spacer origin → `scrollToPan` identity changes → the effect re-ran
  // and its initial `onScroll()` re-derived the pan from the scrollbar,
  // OVERRIDING `zoomAt`'s cursor anchoring (focus drift) and lurching
  // the view mid-drag ("screen goes wild" / vibration).
  const scrollToPanRef = useRef(scrollToPan);
  scrollToPanRef.current = scrollToPan;

  // ───────────────────── Two-way scroll ↔ pan ─────────────────────
  // The visible canvas pane is `position: absolute` inside the scroll
  // container, so it would naturally scroll away. Counter-translate it
  // each frame to keep it pinned to the viewport's visible top-left;
  // simultaneously update the engine's pan so the fabric drawing
  // shifts to match. One scroll event = one DOM transform + one
  // engine.setPan. Re-entrancy guarded with the module-level flag.
  //
  // ENGINE PAN IS THE SOURCE OF TRUTH. This handler is the ONLY place a
  // *scroll* drives the pan, and it reacts ONLY to genuine user scroll
  // events — it is subscribed ONCE (deps `[engine]`) and never re-derives
  // pan when the spacer changes (the scrollbar is instead re-synced FROM
  // the engine pan by the layout-effect below). That one-way discipline
  // is what stops zoom/drag from yanking the view.
  useEffect(() => {
    if (!engine) return undefined;
    const v = viewportRef.current;
    const pane = canvasPaneRef.current;
    if (!v || !pane) return undefined;

    const onScroll = (): void => {
      if (suppressNextScrollSync) {
        suppressNextScrollSync = false;
        return;
      }
      const sx = v.scrollLeft;
      const sy = v.scrollTop;
      pane.style.transform = `translate(${sx}px, ${sy}px)`;
      const p = scrollToPanRef.current(sx, sy, engine.getZoom());
      engine.setPan(p.x, p.y);
    };

    v.addEventListener('scroll', onScroll, { passive: true });
    // Initial sync (once) — paints the pane at scroll 0 and lets the
    // engine know its starting pan corresponds to "design world minX at
    // the viewport left edge". Runs only on mount, never on a spacer
    // change, so it can't override a live zoom/pan.
    onScroll();
    return () => {
      v.removeEventListener('scroll', onScroll);
    };
  }, [engine]);

  // ─────────── Scrollbar re-sync (engine pan → scrollbar) ───────────
  // Whenever the spacer geometry changes — a zoom (screen-px pan margin
  // ÷ zoom) or the world bounds growing because an element was dragged
  // toward/past the artboard edge — the SAME scrollLeft now maps to a
  // DIFFERENT pan. Rather than re-derive pan from the (now stale)
  // scrollbar (which would move the view), we hold the engine pan FIXED
  // and reposition the scrollbar thumb to match it. The view stays put;
  // only the scrollable range / thumb updates. Runs in a layout-effect
  // so it reads the freshly re-rendered spacer DOM (`scrollWidth`),
  // never the pre-render stale one that caused the focus drift.
  useLayoutEffect(() => {
    if (!engine) return;
    // The zoom tween owns the scrollbar frame-by-frame; don't fight it.
    if (zoomTweenRef.current !== null) return;
    const v = viewportRef.current;
    const pane = canvasPaneRef.current;
    if (!v || !pane) return;
    const z = engine.getZoom();
    const p = engine.getPan();
    const target = panToScroll(p.x, p.y, z);
    const maxL = Math.max(0, v.scrollWidth - v.clientWidth);
    const maxT = Math.max(0, v.scrollHeight - v.clientHeight);
    const sx = Math.max(0, Math.min(maxL, target.left));
    const sy = Math.max(0, Math.min(maxT, target.top));
    // Only write (and suppress the resulting scroll event) when the
    // scrollbar actually needs to move — setting an unchanged scrollLeft
    // fires no scroll event, which would leave `suppressNextScrollSync`
    // armed and swallow the user's NEXT real scroll.
    if (Math.abs(v.scrollLeft - sx) > 0.5 || Math.abs(v.scrollTop - sy) > 0.5) {
      suppressNextScrollSync = true;
      v.scrollLeft = sx;
      v.scrollTop = sy;
    }
    pane.style.transform = `translate(${sx}px, ${sy}px)`;
  }, [engine, panToScroll, spacer.width, spacer.height, zoom]);

  // Programmatic pan (used by the focus tween and "center on load").
  // Writes the corresponding scrollLeft/scrollTop while suppressing
  // the scroll handler so we don't double-pan. The browser clamps
  // scroll to [0, spacer - viewport] which is exactly the world's
  // pannable range.
  const setPanProgrammatic = useCallback(
    (panX: number, panY: number): void => {
      if (!engine) return;
      const v = viewportRef.current;
      if (!v) return;
      const z = engine.getZoom();
      const target = panToScroll(panX, panY, z);
      const maxL = Math.max(0, v.scrollWidth - v.clientWidth);
      const maxT = Math.max(0, v.scrollHeight - v.clientHeight);
      const sx = Math.max(0, Math.min(maxL, target.left));
      const sy = Math.max(0, Math.min(maxT, target.top));
      suppressNextScrollSync = true;
      v.scrollLeft = sx;
      v.scrollTop = sy;
      // Update fabric directly (the scroll handler is suppressed). If
      // the browser clamped scroll, recompute pan from the clamped
      // value so the engine matches what's actually scrolled.
      const clampedPan = scrollToPan(sx, sy, z);
      engine.setPan(clampedPan.x, clampedPan.y);
      // Counter-translate the canvas pane to stay visually pinned.
      const pane = canvasPaneRef.current;
      if (pane) pane.style.transform = `translate(${sx}px, ${sy}px)`;
    },
    [engine, panToScroll, scrollToPan],
  );

  // Keep the fabric canvas sized to the visible viewport so deep zoom never
  // hits the browser's per-side canvas limit (the DOM canvas never grows
  // with zoom). This is SIZING ONLY — it does NOT auto-fit. Framing is done
  // by the once-on-load + design-size tween below; auto-fitting on every
  // resize here is what used to reset a Ctrl+wheel zoom (the scrollbar
  // toggle a zoom induces fires this observer, and the re-fit yanked the
  // view back to "fit" — the "ctrl+scroll does nothing" bug).
  useEffect(() => {
    if (!engine) return undefined;
    const v = viewportRef.current;
    if (!v) return undefined;
    const sync = (): void =>
      engine.setViewportSize(v.clientWidth, v.clientHeight);
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(v);
    return () => ro.disconnect();
  }, [engine]);

  // ───────────────────── Zoom tween ─────────────────────
  // Animated zoom: eases zoom AND pan from current state to a target
  // where (designX, designY) lands at (anchorScreenX, anchorScreenY)
  // at the target zoom. Each frame recomputes the pan needed for the
  // current intermediate zoom — no precomputed end-scroll trap.
  // Anchor screen coords are CANVAS-LOCAL (i.e. relative to the
  // fabric <canvas> element's top-left, which equals the viewport's
  // visible top-left in this layout).
  const runZoomTween = useCallback(
    (
      targetZoom: number,
      designX: number,
      designY: number,
      anchorScreenX: number,
      anchorScreenY: number,
      duration = 220,
    ): void => {
      if (!engine) return;
      if (zoomTweenRef.current !== null) {
        cancelAnimationFrame(zoomTweenRef.current);
        zoomTweenRef.current = null;
      }
      const startZoom = engine.getZoom();
      const endZoom = clampZoom(targetZoom);
      // Compute the end-state pan once for the cheap nothing-to-do
      // check; the tween itself recomputes per frame.
      const endPanX = anchorScreenX - designX * endZoom;
      const endPanY = anchorScreenY - designY * endZoom;
      const startPan = engine.getPan();
      if (
        Math.abs(endZoom - startZoom) < 0.0005 &&
        Math.abs(endPanX - startPan.x) < 0.5 &&
        Math.abs(endPanY - startPan.y) < 0.5
      ) {
        return;
      }

      const startTime =
        typeof performance !== 'undefined' ? performance.now() : Date.now();
      const step = (now: number): void => {
        if (!engine) return;
        const t = Math.min(1, (now - startTime) / duration);
        // easeOutCubic — fast start, gentle landing.
        const eased = 1 - Math.pow(1 - t, 3);
        const z = startZoom + (endZoom - startZoom) * eased;
        // Per-frame anchor pinning: at intermediate zoom z, pan such
        // that (designX, designY) → (anchorScreenX, anchorScreenY).
        const panX = anchorScreenX - designX * z;
        const panY = anchorScreenY - designY * z;
        engine.setZoom(z);
        setPanProgrammatic(panX, panY);
        if (t < 1) {
          zoomTweenRef.current = requestAnimationFrame(step);
        } else {
          zoomTweenRef.current = null;
        }
      };
      zoomTweenRef.current = requestAnimationFrame(step);
    },
    [engine, setPanProgrammatic],
  );

  // Cancel any in-flight tween on unmount.
  useEffect(
    () => () => {
      if (zoomTweenRef.current !== null) {
        cancelAnimationFrame(zoomTweenRef.current);
        zoomTweenRef.current = null;
      }
    },
    [],
  );

  // Fit the whole artboard into the viewport, centred. Goes through the
  // eased zoom TWEEN (the exact same path as the toolbar/Ctrl+0 'fit', which
  // frames correctly), NOT a one-shot setPanProgrammatic — the one-shot
  // mis-clamps the pan→scroll round-trip against a not-yet-re-rendered
  // ghost-spacer and lands off-centre, whereas the tween walks the scroll
  // over a few frames and converges exactly. Used for the once-on-load
  // centring and the design-size re-fit. Held in a ref so those effects
  // don't take the zoom-churning callback as a dependency.
  const fitToView = useCallback((): void => {
    if (!engine) return;
    const v = viewportRef.current;
    if (!v) return;
    const vw = v.clientWidth;
    const vh = v.clientHeight;
    if (vw <= 0 || vh <= 0) return;
    const fit = clampZoom(Math.min(vw / width, vh / height) * 0.85);
    runZoomTween(fit, width / 2, height / 2, vw / 2, vh / 2);
  }, [engine, width, height, runZoomTween]);
  const fitToViewRef = useRef(fitToView);
  fitToViewRef.current = fitToView;

  // ───────────────────── Focus / F key ─────────────────────
  // Fit the selection (or the whole artboard when nothing selected)
  // inside the visible viewport with 15% padding. Anchor: viewport
  // center. Tween: per-frame anchor pinning so zoom + pan converge in
  // a single smooth motion — fixes the "snap to bottom-right then
  // ease" regression of the precomputed-endScroll approach.
  const focusSelectionSeq = useDesignerStore((s) => s.focusSelectionSeq);
  useEffect(() => {
    if (focusSelectionSeq === 0) return;
    const v = viewportRef.current;
    if (!engine || !v) return;

    const ids = useDesignerStore.getState().selectedIds;
    let bx = 0;
    let by = 0;
    let bw = width;
    let bh = height;
    if (ids.length > 0) {
      let lminX = Infinity;
      let lminY = Infinity;
      let lmaxX = -Infinity;
      let lmaxY = -Infinity;
      let found = false;
      for (const id of ids) {
        const b = engine.getElementPreviewBounds(id);
        if (!b) continue;
        found = true;
        lminX = Math.min(lminX, b.left);
        lminY = Math.min(lminY, b.top);
        lmaxX = Math.max(lmaxX, b.left + b.width);
        lmaxY = Math.max(lmaxY, b.top + b.height);
      }
      if (found) {
        bx = lminX;
        by = lminY;
        bw = Math.max(1, lmaxX - lminX);
        bh = Math.max(1, lmaxY - lminY);
      }
    }

    // Zero-area selection (a single-point caret, a 1px line): inflate
    // to a 100-design-unit neighbourhood so the fit math doesn't
    // saturate at MAX_ZOOM around the point.
    if (bw < 2 && bh < 2) {
      bx -= 50;
      by -= 50;
      bw = 100;
      bh = 100;
    }

    const vw = v.clientWidth;
    const vh = v.clientHeight;
    const fit = Math.min(vw / bw, vh / bh) * 0.85;
    const targetZoom = clampZoom(fit);

    const designX = bx + bw / 2;
    const designY = by + bh / 2;
    // Canvas-local anchor — the canvas pane fills the viewport, so
    // viewport center == canvas-local center.
    const anchorX = vw / 2;
    const anchorY = vh / 2;
    runZoomTween(targetZoom, designX, designY, anchorX, anchorY);
    // Only the focus request should trigger this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusSelectionSeq, engine]);

  // Toolbar zoom buttons (+, −, 100%, Zoom to fit) and Ctrl+0 go
  // through `requestZoom` so they share the same eased tween and
  // viewport-center anchoring.
  const zoomRequestSeq = useDesignerStore((s) => s.zoomRequestSeq);
  useEffect(() => {
    if (zoomRequestSeq === 0) return;
    const v = viewportRef.current;
    const req = useDesignerStore.getState().zoomRequest;
    if (!engine || !v || !req) return;

    const vw = v.clientWidth;
    const vh = v.clientHeight;
    const anchorX = vw / 2;
    const anchorY = vh / 2;

    // Anchor on the design point currently at the viewport center so
    // in/out/100% zoom toward what the user is already looking at.
    const centerDesign = engine.screenToDesign(anchorX, anchorY);
    let designX = centerDesign.x;
    let designY = centerDesign.y;
    let target: number;

    if (req.kind === 'in') {
      target = clampZoom(engine.getZoom() * 1.25);
    } else if (req.kind === 'out') {
      target = clampZoom(engine.getZoom() / 1.25);
    } else if (req.kind === 'absolute') {
      target = clampZoom(req.level);
    } else {
      // 'fit' — fit the artboard inside the viewport with the same
      // 15% padding as Focus on an empty selection.
      const fit = Math.min(vw / width, vh / height) * 0.85;
      target = clampZoom(fit);
      designX = width / 2;
      designY = height / 2;
    }

    runZoomTween(target, designX, designY, anchorX, anchorY);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoomRequestSeq, engine]);

  // Fit the whole artboard into view once on load (after the viewport
  // has been sized and the engine is ready), rather than opening at
  // 100% with the top-left corner pinned — which clips the canvas on
  // smaller viewports. Uses the eased `fitToView` tween so it lands
  // centred (see fitToView).
  useEffect(() => {
    if (didCenterRef.current || !engine) return undefined;
    const timers: number[] = [];
    timers.push(
      window.setTimeout(() => {
        if (!viewportRef.current || !engine) return;
        // First fit tweens the ZOOM to fit; while the zoom is animating the
        // ghost-spacer is in flux frame-to-frame, so the pan lands close but
        // not exactly centred.
        fitToViewRef.current();
        didCenterRef.current = true;
        // Once the zoom tween + spacer re-render have settled, fit AGAIN.
        // Now the zoom is already at fit, so this is a PAN-ONLY tween (same
        // path Ctrl+0 takes) against a STABLE spacer — it lands the artboard
        // exactly centred. (This is the only reliable way to centre; a
        // one-shot pan mis-clamps against the not-yet-settled spacer.)
        timers.push(window.setTimeout(() => fitToViewRef.current(), 500));
      }, 150),
    );
    return () => timers.forEach((tid) => window.clearTimeout(tid));
    // Ref-called fitter (see fitToViewRef) so a zoom-induced identity change
    // can't re-arm these timers during initial load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine]);

  // Re-fit + re-center when the DESIGN SIZE changes (operator edits the
  // artboard dimensions). A pure width/height change doesn't resize the
  // viewport DOM, so the ResizeObserver wouldn't catch it — handle it
  // explicitly. Skipped until the once-on-load center has run so it never
  // races the initial framing. Ref-called so this isn't a dep of the
  // zoom-churning `fitToView`.
  useEffect(() => {
    if (!engine || !didCenterRef.current) return;
    fitToViewRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, width, height]);

  // Document-level listeners while drag-drawing a shape so a drag that
  // leaves the viewport still grows the marquee and commits cleanly on
  // release. Mirrors the panning effect above. The marquee is screen-
  // local (canvas pixels); the commit re-projects the press point and
  // release point through `screenToDesign` so a mid-drag pan/zoom can't
  // skew the result.
  useEffect(() => {
    if (!isDrawing) return undefined;

    const canvasLocal = (
      e: MouseEvent,
    ): { localX: number; localY: number } | null => {
      const canvasEl = viewportRef.current?.querySelector('canvas');
      if (!canvasEl) return null;
      const rect = canvasEl.getBoundingClientRect();
      return { localX: e.clientX - rect.left, localY: e.clientY - rect.top };
    };

    const onMove = (e: MouseEvent): void => {
      const state = drawStateRef.current;
      if (!state || !engine) return;
      const local = canvasLocal(e);
      if (!local) return;
      const start = engine.designToScreen(state.startX, state.startY);
      setDrawMarquee({
        left: Math.min(start.x, local.localX),
        top: Math.min(start.y, local.localY),
        width: Math.abs(local.localX - start.x),
        height: Math.abs(local.localY - start.y),
      });
    };

    const commit = (e: MouseEvent): void => {
      const state = drawStateRef.current;
      drawStateRef.current = null;
      setIsDrawing(false);
      setDrawMarquee(null);
      if (!state || !engine) return;
      const local = canvasLocal(e);
      // Fall back to the press point when the release coords are
      // unavailable — `spawnShapeAtRect` then treats it as a click and
      // drops a default-sized shape.
      const end = local
        ? engine.screenToDesign(local.localX, local.localY)
        : { x: state.startX, y: state.startY };
      const newId = spawnShapeAtRect(
        engine,
        state.kind,
        state.startX,
        state.startY,
        end.x,
        end.y,
      );
      engine.selectElement(newId);
      // Return to the select tool so the next drag manipulates the shape
      // the operator just drew, matching Paint / Figma "draw one, then
      // select" muscle memory.
      setActiveTool('select');
    };

    const onUp = (e: MouseEvent): void => {
      if (e.button !== 0) return;
      commit(e);
    };

    const cancel = (): void => {
      drawStateRef.current = null;
      setIsDrawing(false);
      setDrawMarquee(null);
    };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    window.addEventListener('blur', cancel);
    return () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', cancel);
    };
  }, [isDrawing, engine, setActiveTool]);

  const handleDragOver = useCallback((e: DragEvent<HTMLDivElement>): void => {
    if (e.dataTransfer.types.includes(DRAG_MIME)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  }, []);

  const handleDrop = useCallback(
    (e: DragEvent<HTMLDivElement>): void => {
      if (!engine) return;
      const raw = e.dataTransfer.getData(DRAG_MIME);
      if (!raw) return;
      e.preventDefault();
      let payload: DragPayload;
      try {
        payload = JSON.parse(raw) as DragPayload;
      } catch {
        return;
      }
      const canvasEl = viewportRef.current?.querySelector('canvas');
      if (!canvasEl) return;
      const { left, top } = computeCanvasDropCoords(
        { clientX: e.clientX, clientY: e.clientY },
        canvasEl,
        engine,
      );
      // ADR 183 — a plugin drop carries its manifest bits in `payload.plugin`.
      if (payload.itemId === 'widget.plugin' && payload.plugin) {
        const newId = spawnWidgetPlugin(engine, payload.plugin, left, top);
        engine.selectElement(newId);
        return;
      }
      spawnElement(engine, payload.itemId, left, top);
    },
    [engine],
  );

  // Shape drag-to-draw on a left press (the only canvas mousedown the
  // designer still owns). Space-hold + middle-drag panning is handled by
  // `useEditorPanZoom` in the capture phase — it stops propagation for a
  // pan press, and the `!spaceHeld` guard keeps a Space-pan from also
  // arming a draw. The document-level mousemove (effect below) grows the
  // rect and the mouseup commits the shape.
  const handleMouseDown = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>): void => {
      if (
        e.button === 0 &&
        activeTool === 'shape' &&
        !spaceHeld &&
        engine
      ) {
        const canvasEl = viewportRef.current?.querySelector('canvas');
        if (canvasEl) {
          e.preventDefault();
          const rect = canvasEl.getBoundingClientRect();
          const localX = e.clientX - rect.left;
          const localY = e.clientY - rect.top;
          const start = engine.screenToDesign(localX, localY);
          drawStateRef.current = {
            kind: activeShapeKind,
            startX: start.x,
            startY: start.y,
          };
          setDrawMarquee({ left: localX, top: localY, width: 0, height: 0 });
          setIsDrawing(true);
        }
      }
    },
    [spaceHeld, activeTool, activeShapeKind, engine],
  );

  // Cursor-anchored Ctrl/Cmd/Alt+wheel zoom — the SAME shared hook the
  // Composition + video-wall canvases use, plugged into Fabric via this
  // apply-adapter (engine.zoomAt around the cursor, then mirror the engine
  // pan back to the scrollbar). The hook attaches a CAPTURE-phase, non-
  // passive `wheel` listener so the browser's native page zoom never fires
  // (the bug the designer's old bubble-phase listener had). Plain/no-modifier
  // wheel is left to native overflow-auto scroll. Space-hold + middle-drag
  // panning AND the middle-button autoscroll guard are owned by
  // `useEditorPanZoom` above — no duplicate here.
  const applyZoomAtCursor = useCallback(
    (next: number, clientX: number, clientY: number): void => {
      if (!engine) return;
      const v = viewportRef.current;
      if (!v) return;
      if (zoomTweenRef.current !== null) {
        cancelAnimationFrame(zoomTweenRef.current);
        zoomTweenRef.current = null;
      }
      const c = v.querySelector('canvas');
      if (!c) return;
      const cr = c.getBoundingClientRect();
      const anchorX = clientX - cr.left;
      const anchorY = clientY - cr.top;
      const clamped = clampZoom(next);
      if (clamped === engine.getZoom()) return;
      // Anchor the design point under the cursor via the engine's own
      // cursor-zoom (sets viewportTransform = new zoom + the pan that
      // keeps the cursor's design point fixed). The <canvas> is viewport-
      // sized and stays pinned, so the content visibly zooms around the
      // cursor in the same tick. The scrollbar is then re-synced to this
      // new engine pan by the scrollbar re-sync layout-effect once the
      // zoom:changed → store re-render lands. We deliberately DON'T touch
      // scroll here: doing so against the pre-render (stale) ghost-spacer
      // is exactly what produced the cursor-focus drift.
      engine.zoomAt(clamped, anchorX, anchorY);
    },
    [engine],
  );

  useCanvasWheelZoom({
    scrollRef: viewportRef,
    innerRef: viewportRef,
    zoom,
    setZoom: NOOP_SET_ZOOM,
    min: MIN_ZOOM,
    max: MAX_ZOOM,
    applyZoomAtCursor,
  });

  // While the shape tool is armed, suppress Fabric's own mousedown
  // behaviour (object selection + rubber-band marquee) so a press on the
  // canvas starts a DRAW gesture instead of selecting/box-selecting. Both
  // flags are restored the moment the tool returns to 'select'. The
  // viewport's React onMouseDown bubbles AFTER Fabric's native target-
  // phase listener, so preventDefault alone is not enough — these flags
  // are what actually stop Fabric.
  useEffect(() => {
    if (!engine) return undefined;
    const canvas = engine.getCanvas();
    const drawing = activeTool === 'shape';
    const prevSelection = canvas.selection;
    const prevSkip = canvas.skipTargetFind;
    canvas.selection = drawing ? false : prevSelection;
    canvas.skipTargetFind = drawing ? true : prevSkip;
    return () => {
      // Restore on tool change / unmount. Guard against a disposed engine
      // (unmount races the dispose) so we never poke a dead canvas.
      if (engine.isDisposed()) return;
      canvas.selection = prevSelection;
      canvas.skipTargetFind = prevSkip;
    };
  }, [engine, activeTool]);

  const handleContextMenu = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>): void => {
      if (!engine) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      const canvasEl = viewportRef.current?.querySelector('canvas');
      if (!canvasEl || !canvasEl.contains(target as Node)) return;
      e.preventDefault();

      const fabricCanvas = engine.getCanvas() as unknown as {
        findTarget: (event: MouseEvent) => { data?: { id?: string } } | null;
      };
      const hitTarget = fabricCanvas.findTarget(e.nativeEvent);
      const targetId = hitTarget?.data?.id ?? null;
      if (targetId && !selectedIds.includes(targetId)) {
        engine.selectElement(targetId);
      }
      setContextMenu({ open: true, x: e.clientX, y: e.clientY, targetId });
    },
    [engine, selectedIds],
  );

  const closeContextMenu = useCallback(() => {
    setContextMenu((s) => ({ ...s, open: false }));
  }, []);

  // Double-click a group → drill in.
  const handleDoubleClick = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>): void => {
      if (!engine) return;
      const fc = engine.getCanvas() as unknown as {
        findTarget: (ev: MouseEvent) => {
          type?: string;
          data?: { elementType?: string; id?: string };
        } | null;
        targets?: Array<{ data?: { id?: string; elementType?: string } }>;
      };
      const top = fc.findTarget(e.nativeEvent);
      if (!top) return;
      // Double-click a text element → enter inline editing (the universal
      // design-tool affordance). The custom canvas mouse handling otherwise
      // swallows fabric's own dblclick-to-edit, so trigger it explicitly.
      if (top.data?.elementType === ElementType.TEXT && top.data.id) {
        engine.enterTextEditing(top.data.id);
        return;
      }
      const isGroup =
        top.data?.elementType === ElementType.GROUP ||
        (typeof top.type === 'string' && top.type.toLowerCase() === 'group');
      if (!isGroup) return;
      const grp = top as unknown as {
        set: (o: Record<string, unknown>) => void;
      };
      grp.set({ subTargetCheck: true });
      fc.findTarget(e.nativeEvent);
      const childId =
        (fc.targets ?? [])
          .slice()
          .reverse()
          .find((t) => typeof t?.data?.id === 'string')?.data?.id ?? null;
      if (childId) {
        engine.selectElement(childId);
      } else {
        grp.set({ subTargetCheck: false });
      }
    },
    [engine],
  );

  const handleRequestRename = useCallback(
    (id: string): void => {
      setRenamingLayerId(id);
    },
    [setRenamingLayerId],
  );

  return (
    <div
      data-testid="designer-viewport"
      data-tour-id="designer-canvas"
      className="relative flex-1 overflow-hidden"
      style={{ background: PASTEBOARD_BG }}
    >
      <div
        ref={viewportRef}
        tabIndex={0}
        // The canvas is an interactive design surface, not a document
        // region — `application` tells screen readers to pass arrow/Delete
        // keys through to our own handler instead of using their
        // virtual-cursor navigation. The label announces the current
        // selection; the Layers panel is the accessible parallel for
        // navigating and operating individual objects.
        role="application"
        aria-label={
          selectedIds.length > 0
            ? t('ariaSelected', { count: selectedIds.length })
            : t('ariaEmpty')
        }
        aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Delete"
        onDragOver={handleDragOver}
        onDrop={handleDrop}
        onMouseDown={handleMouseDown}
        onDoubleClick={handleDoubleClick}
        onContextMenu={handleContextMenu}
        className={cn(
          'absolute inset-0 overflow-auto',
          // Inset focus ring (matches the Composition canvas) so it isn't
          // clipped by this scroll container's overflow.
          'outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-primary-muted',
          '[scrollbar-color:var(--border-2)_transparent]',
          '[&::-webkit-scrollbar]:h-2.5 [&::-webkit-scrollbar]:w-2.5',
          '[&::-webkit-scrollbar-track]:bg-transparent',
          '[&::-webkit-scrollbar-corner]:bg-transparent',
          '[&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-[color:var(--border-2)]',
          // The shape tool wants a crosshair; pan grab/grabbing is owned by
          // useEditorPanZoom (it sets style.cursor imperatively, which wins
          // over this class while a pan is possible/active).
          activeTool === 'shape' && 'cursor-crosshair',
        )}
      >
        {/* Ghost spacer — sole purpose is to give the scroll container
            an extent matching the design world × current zoom, so the
            scrollbars reflect the user's pannable range. Receives no
            pointer events; the visible canvas pane sits on top. */}
        <div
          ref={spacerRef}
          aria-hidden="true"
          className="pointer-events-none"
          style={{ width: spacer.width, height: spacer.height }}
        />
        {/* Canvas pane — position absolute inside the scroll container
            and counter-translated by scrollLeft/scrollTop on every
            scroll so it visually pins to the viewport's visible
            top-left. Houses the Fabric canvas + the alignment-aware
            overlays (grid, widget labels, timeline preview). */}
        <div
          ref={canvasPaneRef}
          className="absolute top-0 left-0"
          style={{ width: '100%', height: '100%', transform: 'translate(0, 0)' }}
        >
          <CanvasMount
            width={width}
            height={height}
            backgroundColor={backgroundColor}
            initialCanvasData={initialCanvasData}
          />
          {/* Live drag-to-draw marquee. Canvas-local pixel coords, so it
              sits directly over the Fabric canvas. Accent-tinted dashed
              outline matching the selection affordance; non-interactive
              so it never intercepts the in-flight drag. */}
          {drawMarquee ? (
            <div
              aria-hidden="true"
              data-testid="designer-draw-marquee"
              className="pointer-events-none absolute z-20 rounded-[0.125rem] border border-dashed border-accent-primary bg-accent-primary-muted/30"
              style={{
                left: drawMarquee.left,
                top: drawMarquee.top,
                width: drawMarquee.width,
                height: drawMarquee.height,
              }}
            />
          ) : null}
        </div>
      </div>
      {showRulers ? (
        <CanvasRulers
          width={width}
          height={height}
          zoom={zoom}
          viewportRef={viewportRef}
        />
      ) : null}
      {isCanvasEmpty ? (
        <div
          data-testid="designer-canvas-empty-hint"
          className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 px-6 text-center font-display text-sm text-[color:var(--text-3)]"
          aria-hidden="true"
        >
          <MousePointer2 className="h-6 w-6 text-[color:var(--text-3)]" />
          <p className="whitespace-nowrap max-sm:whitespace-normal">
            {t('emptyCanvasHint')}
          </p>
        </div>
      ) : null}
      <CanvasContextMenu
        state={contextMenu}
        engine={engine}
        selectedIds={selectedIds}
        onClose={closeContextMenu}
        onRequestRename={handleRequestRename}
      />
    </div>
  );
}
