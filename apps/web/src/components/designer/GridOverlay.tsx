'use client';

import { useEffect, useState } from 'react';
import { useDesignEngine } from './DesignerEngineContext';
import { useDesignerStore } from '@/stores/designerStore';

/**
 * Editor-only grid drawn as a CSS background on a viewport-sized
 * layer. Lines align to design (0,0) via the engine's projection so
 * they snap onto the same coordinates the snap-to-grid logic uses.
 * Pure DOM; no fabric objects, so serialization / layers / player
 * are untouched.
 */

interface GridOverlayProps {
  /** Design's intrinsic (unzoomed) canvas size, in canvas px. Kept
   *  in the signature for symmetry with WidgetLabelOverlay though
   *  not used here — the grid extends across the whole viewport. */
  width: number;
  height: number;
}

export function GridOverlay({
  width: _width,
  height: _height,
}: GridOverlayProps): JSX.Element | null {
  void _width;
  void _height;
  const engine = useDesignEngine();
  const zoom = useDesignerStore((s) => s.zoom);
  const gridVisible = useDesignerStore((s) => s.gridVisible);
  // Re-read on canvas mutations and on the engine's pan events.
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

  if (!engine || !gridVisible) return null;

  const cell = engine.getGridState().gridSize * zoom;
  if (!Number.isFinite(cell) || cell <= 0) return null;
  // Anchor the grid background to design (0,0)'s current screen
  // position so a fixed-pixel pattern stays glued to the design even
  // as the user pans / zooms. Note: panX, panY are in CSS px.
  const origin = engine.designToScreen(0, 0);

  return (
    <div
      data-testid="designer-grid-overlay"
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden"
      style={{
        backgroundImage: `linear-gradient(to right, rgba(143,143,153,0.32) 1px, transparent 1px), linear-gradient(to bottom, rgba(143,143,153,0.32) 1px, transparent 1px)`,
        backgroundSize: `${cell}px ${cell}px`,
        backgroundPosition: `${origin.x}px ${origin.y}px`,
      }}
    />
  );
}
