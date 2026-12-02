'use client';

import { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import { DesignEngine, MediaUrlCache } from '@vewport/design-engine';
import type { DesignData, LivePreviewBounds } from '@vewport/shared-types';
import { createSignedMediaUrlFetcher } from '@/lib/signed-media-url';
import { Button } from '@/components/shared/button';
import { refreshCanvasMediaUrls } from './canvas-media-refresh';
import { useDesignerEngineContext } from './DesignerEngineContext';
import { useDesignerStore } from '@/stores/designerStore';
import { useLivePreview } from '@/hooks/useLivePreview';
import { TimelinePreviewOverlay } from './timeline/TimelinePreviewOverlay';
import { WidgetLabelOverlay } from './WidgetLabelOverlay';
import { GridOverlay } from './GridOverlay';
import { ArtboardFrameOverlay } from './ArtboardFrameOverlay';

interface CanvasMountProps {
  width: number;
  height: number;
  backgroundColor?: string;
  initialCanvasData?: DesignData | null;
}

export function CanvasMount({
  width,
  height,
  backgroundColor = '#ffffff',
  initialCanvasData = null,
}: CanvasMountProps): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<DesignEngine | null>(null);
  const mediaUrlCacheRef = useRef<MediaUrlCache | null>(null);
  const { setEngine } = useDesignerEngineContext();
  const livePreview = useLivePreview();
  const selectedIds = useDesignerStore((s) => s.selectedIds);
  const queryClient = useQueryClient();

  useEffect(() => {
    const canvasEl = canvasRef.current;
    if (!canvasEl) return;
    if (engineRef.current) {
      return;
    }
    const engine = new DesignEngine(canvasEl, {
      width,
      height,
      backgroundColor,
    });
    engineRef.current = engine;

    // Phase 6 — Signed-URL refresh.
    //
    // Wire a MediaUrlCache into the engine so every canvas-bound
    // image element survives the 1 h signed-URL TTL even on a
    // long-idle designer tab. The cache fetches through TanStack
    // Query's queryClient so it shares dedup with the media library's
    // useSignedMediaUrl hook — a card and a designer element pointing
    // at the same asset trigger a single network refresh.
    const signedUrlFetcher = createSignedMediaUrlFetcher(queryClient);
    const cache = new MediaUrlCache({
      fetcher: signedUrlFetcher,
      onRefresh: (mediaId, result) => {
        engine.applyMediaUrlRefresh(mediaId, result);
      },
      onError: (mediaId, error) => {
        // eslint-disable-next-line no-console
        console.warn(
          '[MediaUrlCache] refresh failed for ' + mediaId + ':',
          error.message,
        );
      },
    });
    mediaUrlCacheRef.current = cache;
    engine.attachMediaUrlCache(cache);

    let cancelled = false;
    const hydrate = async (): Promise<void> => {
      // Wait for the designer-content web fonts (Noto Sans / Noto Sans
      // Arabic / …) to load before the FIRST text render. Fabric measures
      // text via the canvas; if it measures while a font is still falling
      // back, non-Latin glyphs render as tofu (□) and multi-line text is
      // mis-sized until a later reflow (FOUT). document.fonts.ready resolves
      // once all CSS-declared faces (our Google Fonts <link>) are loaded.
      // Bounded so a slow/absent network never strands the designer on a
      // blank canvas. Guarded for the test/SSR env where fonts is absent.
      if (
        typeof document !== 'undefined' &&
        document.fonts &&
        typeof document.fonts.ready === 'object'
      ) {
        try {
          await Promise.race([
            document.fonts.ready,
            new Promise<void>((resolve) => {
              window.setTimeout(resolve, 3000);
            }),
          ]);
        } catch {
          // A font wait must never block hydration — proceed regardless.
        }
        if (cancelled) return;
      }
      if (initialCanvasData) {
        // Refresh signed media URLs BEFORE hydration. The persisted
        // `data.src` carries a ~1 h signature and Fabric v6's loadFromJSON
        // rejects the ENTIRE load when any single image src fails — an
        // expired URL must be swapped out before it reaches the loader.
        // The helper never throws; a per-asset failure keeps the old src.
        let dataToLoad = initialCanvasData;
        try {
          dataToLoad = await refreshCanvasMediaUrls(
            initialCanvasData,
            signedUrlFetcher,
          );
        } catch {
          // Defensive: a refresh problem must never block hydration.
        }
        if (cancelled) return;
        try {
          await engine.deserialize(dataToLoad);
        } catch (err) {
          // eslint-disable-next-line no-console
          console.error('[CanvasMount] deserialize failed:', err);
          // The canvas is now EMPTY while the server still holds the real
          // content. Flag it so autosave/flush are hard-blocked and the
          // canvas is covered by the error overlay — the first edit would
          // otherwise persist the empty canvas over the saved design.
          useDesignerStore.getState().setHydrationFailed(true);
        }
      }
      if (cancelled) return;
      // Walk the just-loaded canvas and acquire URL bindings for any
      // element that came in with a `data.mediaId`. The persisted
      // `data.src` may already be expired; the cache fetches a fresh
      // one and rebinds via applyMediaUrlRefresh.
      engine.acquireMediaBindings();
      setEngine(engine);
      if (typeof window !== 'undefined' && process.env.NEXT_PUBLIC_E2E === '1') {
        (window as typeof window & {
          __designer?: { engine: DesignEngine };
        }).__designer = { engine };
      }
    };
    void hydrate();

    return () => {
      cancelled = true;
      if (engineRef.current) {
        engineRef.current.dispose();
        engineRef.current = null;
      }
      if (mediaUrlCacheRef.current) {
        mediaUrlCacheRef.current.dispose();
        mediaUrlCacheRef.current = null;
      }
      setEngine(null);
      if (typeof window !== 'undefined' && process.env.NEXT_PUBLIC_E2E === '1') {
        delete (window as typeof window & { __designer?: unknown }).__designer;
      }
    };
    // Engine lifecycle is tied to mount, not prop changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ----- Session 7.1 Track B — collab cursor + selection forwarding -----

  // Install a `mousemove` listener on the canvas while a live preview is
  // active. We forward NORMALIZED [0, 1] coordinates so the player can
  // scale them against its `<video>` rendering rect — independent of
  // canvas resolution. The listener is detached the moment the preview
  // tears down or the component unmounts.
  const livePreviewActive =
    livePreview.state === 'live' ||
    livePreview.state === 'connecting' ||
    livePreview.state === 'reconnecting';
  const sendCursor = livePreview.sendCursor;
  useEffect(() => {
    if (!livePreviewActive) return undefined;
    const canvasEl = canvasRef.current;
    if (!canvasEl) return undefined;

    const handleMove = (event: MouseEvent): void => {
      const rect = canvasEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = (event.clientX - rect.left) / rect.width;
      const ny = (event.clientY - rect.top) / rect.height;
      // Clamp to [0, 1] — the player's overlay positions itself in
      // exactly that space and any out-of-range value would draw the
      // dot off-screen.
      const cx = nx < 0 ? 0 : nx > 1 ? 1 : nx;
      const cy = ny < 0 ? 0 : ny > 1 ? 1 : ny;
      sendCursor(cx, cy);
    };

    canvasEl.addEventListener('mousemove', handleMove);
    return () => {
      canvasEl.removeEventListener('mousemove', handleMove);
    };
  }, [livePreviewActive, sendCursor]);

  // Mirror the designer's selection to the player. We re-publish on
  // every `selectedIds` change AND on every preview state transition so
  // that a freshly-connected player gets the current selection without
  // waiting for the next user action. Sending an empty list is the
  // wire-format way to say "clear the overlay".
  const sendSelection = livePreview.sendSelection;
  useEffect(() => {
    if (!livePreviewActive) return;
    const engine = engineRef.current;
    if (!engine) {
      // No engine yet — nothing meaningful to publish. The player
      // already shows nothing on the canvas video, so an empty
      // selection is the right default.
      sendSelection([], []);
      return;
    }
    if (selectedIds.length === 0) {
      sendSelection([], []);
      return;
    }
    const ids: string[] = [];
    const bounds: LivePreviewBounds[] = [];
    for (const id of selectedIds) {
      const raw = engine.getElementPreviewBounds(id);
      if (!raw) continue;
      // Normalize against the AUTHORED canvas size — `width`/`height`
      // props are the design's intrinsic dimensions, which is the
      // coordinate space `getElementPreviewBounds` returns in. The
      // player rescales against its video rect on the way down.
      if (width <= 0 || height <= 0) continue;
      ids.push(id);
      bounds.push({
        x: raw.left / width,
        y: raw.top / height,
        w: raw.width / width,
        h: raw.height / height,
      });
    }
    sendSelection(ids, bounds);
  }, [livePreviewActive, selectedIds, sendSelection, width, height]);

  return (
    <CanvasFrame width={width} height={height}>
      <canvas
        ref={canvasRef}
        data-testid="designer-canvas"
        data-canvas-width={width}
        data-canvas-height={height}
        className="block"
      />
    </CanvasFrame>
  );
}

/**
 * Wraps the Fabric `<canvas>` and the alignment-aware overlays so
 * they share the same coordinate space. Sized to fill its parent
 * (the canvas pane in the scroll viewport) — NOT to the design's
 * intrinsic dimensions. Under the viewportTransform zoom model the
 * Fabric canvas DOM is always viewport-sized; pan + zoom live in the
 * engine's viewportTransform, not in the DOM layout.
 */
interface CanvasFrameProps {
  width: number;
  height: number;
  children: React.ReactNode;
}

function CanvasFrame({
  width,
  height,
  children,
}: CanvasFrameProps): JSX.Element {
  const timelineOpen = useDesignerStore((s) => s.timelineOpen);
  const hydrationFailed = useDesignerStore((s) => s.hydrationFailed);
  return (
    <div
      className="relative h-full w-full"
      data-testid="canvas-frame"
    >
      {children}
      {/* Page frame (border + lift shadow) drawn in the DOM so it honours
          the theme tokens and never serializes — replaces the former
          in-Fabric rgba stroke + Shadow on the artboard rect. */}
      <ArtboardFrameOverlay width={width} height={height} />
      <GridOverlay width={width} height={height} />
      <WidgetLabelOverlay width={width} height={height} />
      {timelineOpen && <TimelinePreviewOverlay />}
      {hydrationFailed && <HydrationErrorOverlay />}
    </div>
  );
}

/**
 * Full-canvas blocking overlay shown when the initial hydration failed.
 * The canvas beneath is EMPTY while the server still holds the design's
 * real content — this overlay both explains the state and physically
 * intercepts pointer input so no edit can be made (autosave is separately
 * hard-blocked via the same `hydrationFailed` flag). Version history stays
 * reachable in the surrounding designer chrome for a manual restore.
 */
function HydrationErrorOverlay(): JSX.Element {
  const t = useTranslations('designer.hydrationError');
  return (
    <div
      role="alert"
      data-testid="hydration-error-overlay"
      className="absolute inset-0 z-50 flex items-center justify-center bg-[color:var(--surface-base)]/80 backdrop-blur-sm"
    >
      <div className="mx-4 max-w-md rounded-xl border border-[color:var(--border-1)] bg-[color:var(--surface-1)] p-6 text-center shadow-lg">
        <h2 className="font-display text-lg font-semibold text-text-primary">
          {t('title')}
        </h2>
        <p className="mt-2 text-sm text-text-secondary">{t('body')}</p>
        <Button
          variant="secondary"
          size="md"
          className="mt-4"
          onClick={() => window.location.reload()}
        >
          {t('reload')}
        </Button>
      </div>
    </div>
  );
}
