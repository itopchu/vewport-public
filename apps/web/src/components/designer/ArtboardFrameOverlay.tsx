'use client';

import { useEffect, useState } from 'react';
import { useDesignEngine } from './DesignerEngineContext';
import { useDesignerStore } from '@/stores/designerStore';

/**
 * Editor-only page frame. Draws the artboard's border + lift shadow in
 * the DOM — the same `shadow-2xl ring-1 ring-border` chrome the
 * composition canvas uses — instead of on the Fabric canvas (where it
 * used raw rgba and serialized as excludeFromExport chrome). Keeping it
 * in the DOM means it honours the semantic-token theme and can never
 * leak into the design the player renders.
 *
 * The box tracks the page's live on-screen rect: under the
 * viewportTransform zoom model the Fabric canvas DOM is always
 * viewport-sized and the "page" is painted at the current pan/zoom, so
 * we project design (0,0) to its screen position and scale W×H by the
 * current zoom. Re-projected on every pan/zoom/viewport change, mirroring
 * `GridOverlay`. Pointer-events-none so it never intercepts canvas
 * interaction.
 */

interface ArtboardFrameOverlayProps {
  /** Design's intrinsic (unzoomed) canvas size, in canvas px. */
  width: number;
  height: number;
}

export function ArtboardFrameOverlay({
  width,
  height,
}: ArtboardFrameOverlayProps): JSX.Element | null {
  const engine = useDesignEngine();
  const zoom = useDesignerStore((s) => s.zoom);
  // Re-read on canvas mutations (a setCanvasSize changes W×H).
  useDesignerStore((s) => s.canvasVersion);
  const [, force] = useState(0);

  useEffect(() => {
    if (!engine) return undefined;
    const bump = (): void => force((n) => n + 1);
    engine.on('zoom:changed', bump);
    engine.on('pan:changed', bump);
    engine.on('viewport:changed', bump);
    engine.on('canvas:modified', bump);
    return () => {
      engine.off('zoom:changed', bump);
      engine.off('pan:changed', bump);
      engine.off('viewport:changed', bump);
      engine.off('canvas:modified', bump);
    };
  }, [engine]);

  if (!engine) return null;

  // Top-left of the page in screen (canvas-local) px, and its zoomed size.
  const origin = engine.designToScreen(0, 0);
  const w = width * zoom;
  const h = height * zoom;
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    return null;
  }

  return (
    <div
      data-testid="designer-artboard-frame"
      aria-hidden="true"
      className="pointer-events-none absolute left-0 top-0 shadow-2xl ring-1 ring-border"
      style={{
        width: `${w}px`,
        height: `${h}px`,
        transform: `translate(${origin.x}px, ${origin.y}px)`,
      }}
    />
  );
}
