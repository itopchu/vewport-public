import { describe, expect, it, vi } from 'vitest';
import { ElementType, type ShapeKind } from '@vewport/shared-types';
import type { DesignEngine } from '@vewport/design-engine';
import {
  MIN_ZOOM,
  MAX_ZOOM,
  PAN_MARGIN_MIN_PX,
  SHAPE_DRAW_MIN_EXTENT,
  clampZoom,
  computeCanvasDropCoords,
  computeSpacerGeometry,
  formatZoom,
  getTextPreset,
  panToScroll,
  scrollToPan,
  spawnShapeAtRect,
  toolIdToElementType,
  uuidRegex,
} from '../designer-utils';

describe('clampZoom', () => {
  it('clamps values below MIN_ZOOM', () => {
    expect(clampZoom(0.01)).toBe(MIN_ZOOM);
  });
  it('clamps values above MAX_ZOOM', () => {
    expect(clampZoom(100)).toBe(MAX_ZOOM);
  });
  it('returns the value when in range', () => {
    expect(clampZoom(1.5)).toBe(1.5);
  });
  it('handles negative and NaN gracefully', () => {
    expect(clampZoom(-1)).toBe(MIN_ZOOM);
    expect(clampZoom(Number.NaN)).toBe(MIN_ZOOM);
  });
});

describe('formatZoom', () => {
  it('formats 1 as 100%', () => {
    expect(formatZoom(1)).toBe('100%');
  });
  it('rounds to nearest integer', () => {
    expect(formatZoom(1.234)).toBe('123%');
  });
});

describe('computeSpacerGeometry — pannable margin', () => {
  // Fit-to-view regression: at fit zoom the world × zoom is SMALLER than the
  // viewport. Without the margin the spacer would equal the viewport and the
  // browser clamps scroll to 0, so middle/Space drag pans nothing. The margin
  // must make the spacer strictly larger than the viewport on BOTH axes.
  it('grows the spacer past the viewport at fit zoom (so scroll/pan is possible)', () => {
    // 1920×1080 artboard, ~15% margin baked into world bounds, framed at a
    // fit zoom (~0.5) inside a 960×720 viewport.
    const world = { minX: -288, minY: -162, maxX: 2208, maxY: 1242 };
    const zoom = 0.5;
    const viewportW = 960;
    const viewportH = 720;
    const geom = computeSpacerGeometry(world, zoom, viewportW, viewportH);
    // worldW × zoom = 2496 × 0.5 = 1248; even though that already exceeds the
    // 960 viewport here, the margin (max(768, 960, 720) = 960) guarantees the
    // spacer out-extends the viewport on EVERY axis regardless of fit.
    expect(geom.width).toBeGreaterThan(viewportW);
    expect(geom.height).toBeGreaterThan(viewportH);
  });

  it('makes a tiny world pannable: spacer beats the viewport even when world × zoom is sub-viewport', () => {
    // Deep fit: a small world at a tiny zoom — world × zoom would be << the
    // viewport, the exact case the original bug clamped to 0.
    const world = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
    const zoom = 0.1; // world × zoom = 10px — far smaller than the viewport
    const viewportW = 1024;
    const viewportH = 768;
    const geom = computeSpacerGeometry(world, zoom, viewportW, viewportH);
    // margin = max(768, 1024, 768) = 1024 px each side → 2048 + 10 ≈ 2058.
    expect(geom.width).toBeGreaterThan(viewportW);
    expect(geom.height).toBeGreaterThan(viewportH);
    // The drag delta a pan produces: pressing at center and dragging the
    // spacer must yield a non-zero, in-range scroll position.
    const maxScrollX = geom.width - viewportW;
    expect(maxScrollX).toBeGreaterThan(0);
  });

  it('falls back to the PAN_MARGIN_MIN_PX floor before the viewport is measured', () => {
    // viewportRef.current is null on first paint → width/height 0; the floor
    // must still leave the spacer scrollable.
    const world = { minX: 0, minY: 0, maxX: 1920, maxY: 1080 };
    const geom = computeSpacerGeometry(world, 1, 0, 0);
    expect(geom.width).toBe(1920 + PAN_MARGIN_MIN_PX * 2);
    expect(geom.height).toBe(1080 + PAN_MARGIN_MIN_PX * 2);
    expect(geom.minX).toBe(-PAN_MARGIN_MIN_PX);
    expect(geom.minY).toBe(-PAN_MARGIN_MIN_PX);
  });

  it('shifts minX/minY by the margin in design units so scroll ↔ pan round-trips', () => {
    const world = { minX: -50, minY: -30, maxX: 1970, maxY: 1110 };
    const zoom = 0.5;
    // margin = max(768, 800, 600) = 800 px → 1600 design units at zoom 0.5.
    const geom = computeSpacerGeometry(world, zoom, 800, 600);
    expect(geom.minX).toBeCloseTo(-50 - 800 / zoom, 6);
    expect(geom.minY).toBeCloseTo(-30 - 800 / zoom, 6);

    // The two-way binding must be a true inverse using the SAME spacer origin
    // — otherwise the engine pan desyncs from the scrollbar after a drag.
    const pan = { x: 123.5, y: -42.25 };
    const scroll = panToScroll(pan.x, pan.y, zoom, geom.minX, geom.minY);
    const backToPan = scrollToPan(scroll.left, scroll.top, zoom, geom.minX, geom.minY);
    expect(backToPan.x).toBeCloseTo(pan.x, 6);
    expect(backToPan.y).toBeCloseTo(pan.y, 6);
  });

  it('produces a non-zero scroll delta for a pan delta (the drag-pan motion)', () => {
    const world = { minX: 0, minY: 0, maxX: 1920, maxY: 1080 };
    const zoom = 0.5;
    const geom = computeSpacerGeometry(world, zoom, 960, 720);
    // Two pans 200 design-units apart should map to scroll positions
    // 200 × zoom = 100 px apart — the pan IS expressed in the scrollbar.
    const a = panToScroll(0, 0, zoom, geom.minX, geom.minY);
    const b = panToScroll(-200 * zoom, 0, zoom, geom.minX, geom.minY);
    expect(b.left - a.left).toBeCloseTo(200 * zoom, 6);
  });
});

describe('computeCanvasDropCoords', () => {
  it('converts a window-relative event to design coords via the engine projection', () => {
    const fakeEl = {
      getBoundingClientRect: () => ({ left: 100, top: 50 }),
    };
    // Stand-in engine: pan=(0,0), zoom=2 → design = canvas-local / 2.
    const fakeEngine = {
      screenToDesign: (sx: number, sy: number) => ({ x: sx / 2, y: sy / 2 }),
    } as unknown as Parameters<typeof computeCanvasDropCoords>[2];
    const coords = computeCanvasDropCoords(
      { clientX: 200, clientY: 150 },
      fakeEl,
      fakeEngine,
    );
    // event (200,150) − rect (100,50) = canvas-local (100,100) → /zoom 2 = (50,50)
    expect(coords.left).toBe(50);
    expect(coords.top).toBe(50);
  });
});

describe('toolIdToElementType', () => {
  it('maps text presets to TEXT', () => {
    expect(toolIdToElementType('text.heading')).toEqual({
      type: ElementType.TEXT,
      preset: 'heading',
    });
  });
  it('maps shape.ellipse to SHAPE+ellipse', () => {
    expect(toolIdToElementType('shape.ellipse')).toEqual({
      type: ElementType.SHAPE,
      shapeKind: 'ellipse',
    });
  });
  it('maps media.image to IMAGE', () => {
    expect(toolIdToElementType('media.image')).toEqual({
      type: ElementType.IMAGE,
    });
  });
});

describe('getTextPreset', () => {
  it('returns body for unknown preset names', () => {
    const preset = getTextPreset('nonsense');
    expect(preset.fontSize).toBe(24);
  });
  it('distinguishes heading from caption by font size', () => {
    expect(getTextPreset('heading').fontSize).toBe(64);
    expect(getTextPreset('caption').fontSize).toBe(16);
  });
});

describe('spawnShapeAtRect', () => {
  interface AddCall {
    type: ElementType;
    config: Record<string, unknown>;
  }
  function makeEngine(): { engine: DesignEngine; calls: AddCall[] } {
    const calls: AddCall[] = [];
    const addElement = vi.fn(
      (type: ElementType, config: Record<string, unknown>): string => {
        calls.push({ type, config });
        return 'new-shape-id';
      },
    );
    const engine = { addElement } as unknown as DesignEngine;
    return { engine, calls };
  }

  it('normalises a top-left → bottom-right drag to a positive-extent rect', () => {
    const { engine, calls } = makeEngine();
    const id = spawnShapeAtRect(engine, 'rectangle', 10, 20, 110, 220);
    expect(id).toBe('new-shape-id');
    expect(calls[0]!.config).toMatchObject({
      shape: 'rectangle',
      x: 10,
      y: 20,
      width: 100,
      height: 200,
    });
  });

  it('normalises a bottom-right → top-left (reverse) drag to the same rect', () => {
    const { engine, calls } = makeEngine();
    spawnShapeAtRect(engine, 'ellipse', 110, 220, 10, 20);
    expect(calls[0]!.config).toMatchObject({
      shape: 'ellipse',
      x: 10,
      y: 20,
      width: 100,
      height: 200,
    });
  });

  it('falls back to a default-sized centered shape on a click (sub-threshold drag)', () => {
    const { engine, calls } = makeEngine();
    const tiny = SHAPE_DRAW_MIN_EXTENT - 1;
    spawnShapeAtRect(engine, 'rectangle', 100, 100, 100 + tiny, 100 + tiny);
    const cfg = calls[0]!.config;
    // 200×200 default, centered on the press point (100,100).
    expect(cfg).toMatchObject({ shape: 'rectangle', width: 200, height: 200 });
    expect(cfg.x).toBe(0);
    expect(cfg.y).toBe(0);
  });

  it('keeps the drag vector for a line instead of normalising', () => {
    const { engine, calls } = makeEngine();
    spawnShapeAtRect(engine, 'line', 200, 200, 100, 50);
    expect(calls[0]!.config).toMatchObject({
      shape: 'line',
      x: 200,
      y: 200,
      width: -100,
      height: -150,
    });
  });

  it('gives a clicked (un-dragged) line a default horizontal segment', () => {
    const { engine, calls } = makeEngine();
    spawnShapeAtRect(engine, 'line', 50, 60, 50, 60);
    expect(calls[0]!.config).toMatchObject({
      shape: 'line',
      x: 50,
      y: 60,
      width: 200,
      height: 0,
    });
  });

  it('clamps a degenerate drawn rect to at least 1×1', () => {
    const { engine, calls } = makeEngine();
    // Wide-but-flat drag: width above threshold, height zero.
    spawnShapeAtRect(engine, 'triangle', 0, 0, 100, 0);
    const cfg = calls[0]!.config as { width: number; height: number };
    expect(cfg.width).toBe(100);
    expect(cfg.height).toBe(1);
  });

  it.each<ShapeKind>(['rectangle', 'ellipse', 'triangle', 'line'])(
    'always routes through ElementType.SHAPE for %s',
    (kind) => {
      const { engine, calls } = makeEngine();
      spawnShapeAtRect(engine, kind, 0, 0, 80, 80);
      expect(calls[0]!.type).toBe(ElementType.SHAPE);
    },
  );
});

describe('uuidRegex', () => {
  it('accepts a valid v4 uuid', () => {
    expect(
      uuidRegex.test('550e8400-e29b-41d4-a716-446655440000'),
    ).toBe(true);
  });
  it('rejects random strings', () => {
    expect(uuidRegex.test('not-a-uuid')).toBe(false);
  });
});
