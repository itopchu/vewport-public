'use client';

import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import type {
  ElementPreviewBounds,
  ElementPreviewStyle,
} from '@vewport/design-engine';
import { useDesignEngine } from '../DesignerEngineContext';
import {
  useActiveTimelineElementIds,
  useDesignerStore,
} from '@/stores/designerStore';

/**
 * Session 6.5 Track A — DOM overlay that visualises the timeline's
 * preview style channels (transform / backgroundColor / filter /
 * boxShadow) for which Fabric.js has no native rendering hook.
 *
 * The overlay renders one absolutely-positioned tile per active
 * element directly above the Fabric canvas. The tile is non-interactive
 * (`pointer-events: none`) so it never steals clicks from the canvas
 * itself.
 *
 * Activation rules:
 *   - Timeline closed → render nothing.
 *   - Timeline open AND (isPlaying OR playheadTime > 0) → render tiles.
 *   - Otherwise → render nothing (the user hasn't engaged the playhead
 *     so the canvas should look untouched).
 *
 * Coordinate system:
 *   `getElementPreviewBounds` returns the unrotated content rect in
 *   canvas-local coordinates with `(left, top)` at the upper-left.
 *   We use `transform-origin: 0 0` so that CSS `rotate(<deg>deg)`
 *   pivots around the same upper-left corner Fabric does (Fabric's
 *   default `originX/originY` is `'left'/'top'`).
 */
interface OverlayTile {
  id: string;
  bounds: ElementPreviewBounds;
  style: ElementPreviewStyle;
}

export function TimelinePreviewOverlay(): JSX.Element | null {
  const engine = useDesignEngine();
  const timelineOpen = useDesignerStore((s) => s.timelineOpen);
  const isPlaying = useDesignerStore((s) => s.timelinePlayhead.isPlaying);
  const playheadTime = useDesignerStore((s) => s.timelinePlayhead.time);
  const activeIds = useActiveTimelineElementIds();
  const [tiles, setTiles] = useState<OverlayTile[]>([]);

  useEffect(() => {
    if (!engine) {
      setTiles([]);
      return;
    }
    if (!timelineOpen) {
      setTiles([]);
      return;
    }
    if (activeIds.length === 0) {
      setTiles([]);
      return;
    }
    const previewActive = isPlaying || playheadTime > 0;
    if (!previewActive) {
      setTiles([]);
      return;
    }

    let rafId = 0;
    let cancelled = false;

    const tick = (): void => {
      if (cancelled) return;
      const next: OverlayTile[] = [];
      for (const id of activeIds) {
        const bounds = engine.getElementPreviewBounds(id);
        if (!bounds) continue;
        const style = engine.getElementPreviewStyle(id) ?? {};
        next.push({ id, bounds, style });
      }
      setTiles((prev) => (sameTiles(prev, next) ? prev : next));
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [engine, timelineOpen, isPlaying, playheadTime, activeIds]);

  if (tiles.length === 0) return null;

  return (
    <div
      className="pointer-events-none absolute inset-0 overflow-hidden"
      data-testid="timeline-preview-overlay-root"
    >
      {tiles.map((tile) => (
        <div
          key={tile.id}
          data-testid={`timeline-preview-overlay-${tile.id}`}
          style={composeTileStyle(tile)}
        />
      ))}
    </div>
  );
}

function composeTileStyle(tile: OverlayTile): CSSProperties {
  const transform = composeTransform(
    tile.bounds.rotation,
    tile.style.transform,
  );
  const out: CSSProperties = {
    position: 'absolute',
    left: `${tile.bounds.left}px`,
    top: `${tile.bounds.top}px`,
    width: `${tile.bounds.width}px`,
    height: `${tile.bounds.height}px`,
    transformOrigin: '0 0',
  };
  if (transform.length > 0) out.transform = transform;
  if (tile.style.opacity !== undefined) out.opacity = tile.style.opacity;
  if (tile.style.backgroundColor !== undefined) {
    out.backgroundColor = tile.style.backgroundColor;
  }
  if (tile.style.filter !== undefined) out.filter = tile.style.filter;
  if (tile.style.boxShadow !== undefined) out.boxShadow = tile.style.boxShadow;
  return out;
}

function composeTransform(
  rotationDeg: number,
  additional: string | undefined,
): string {
  const parts: string[] = [];
  if (rotationDeg !== 0) parts.push(`rotate(${rotationDeg}deg)`);
  if (additional !== undefined && additional.trim().length > 0) {
    parts.push(additional);
  }
  return parts.join(' ');
}

function sameTiles(prev: OverlayTile[], next: OverlayTile[]): boolean {
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (!a || !b) return false;
    if (a.id !== b.id) return false;
    if (
      a.bounds.left !== b.bounds.left ||
      a.bounds.top !== b.bounds.top ||
      a.bounds.width !== b.bounds.width ||
      a.bounds.height !== b.bounds.height ||
      a.bounds.rotation !== b.bounds.rotation
    ) {
      return false;
    }
    if (
      a.style.opacity !== b.style.opacity ||
      a.style.transform !== b.style.transform ||
      a.style.backgroundColor !== b.style.backgroundColor ||
      a.style.filter !== b.style.filter ||
      a.style.boxShadow !== b.style.boxShadow
    ) {
      return false;
    }
  }
  return true;
}
