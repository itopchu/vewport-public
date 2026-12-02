import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fabric from 'fabric';
import { AnimationCategory, ElementType } from '@vewport/shared-types';

import { DesignEngine } from '../src/DesignEngine';
import { readElementData } from '../src/elements/BaseElement';
import { createCanvasElement } from './helpers/canvas';

interface Harness {
  engine: DesignEngine;
  element: HTMLCanvasElement;
}

function setup(width = 1920, height = 1080): Harness {
  const element = createCanvasElement(width, height);
  const engine = new DesignEngine(element, {
    width,
    height,
    historyDebounceMs: 10,
  });
  return { engine, element };
}

describe('DesignEngine — lifecycle', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = setup();
  });

  afterEach(() => {
    if (!harness.engine.isDisposed()) {
      harness.engine.dispose();
    }
  });

  it('constructor rejects non-positive widths and heights', () => {
    expect(
      () => new DesignEngine(createCanvasElement(), { width: 0, height: 100 }),
    ).toThrow(/width must be > 0/);
    expect(
      () => new DesignEngine(createCanvasElement(), { width: 100, height: -1 }),
    ).toThrow(/height must be > 0/);
  });

  it('dispose is idempotent and marks the engine disposed', () => {
    expect(harness.engine.isDisposed()).toBe(false);
    harness.engine.dispose();
    expect(harness.engine.isDisposed()).toBe(true);
    // Second call is a no-op.
    harness.engine.dispose();
    expect(harness.engine.isDisposed()).toBe(true);
  });

  it('getCanvasSize reflects the configured dimensions', () => {
    expect(harness.engine.getCanvasSize()).toEqual({ width: 1920, height: 1080 });
  });
});

describe('DesignEngine — addElement / data invariants', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = setup();
  });

  afterEach(() => {
    if (!harness.engine.isDisposed()) {
      harness.engine.dispose();
    }
  });

  it.each([
    [ElementType.TEXT, { text: 'hello' }],
    [ElementType.IMAGE, { src: '' }],
    [ElementType.SHAPE, { shape: 'rectangle' as const }],
    [ElementType.VIDEO, { src: '' }],
  ])('addElement(%s) returns a uuid and attaches element data', (type, extra) => {
    const id = harness.engine.addElement(type, extra as never);
    expect(id).toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/i);
    const obj = harness.engine.getElement(id);
    expect(obj).toBeTruthy();
    const data = readElementData(obj!);
    expect(data?.id).toBe(id);
    expect(data?.elementType).toBe(type);
    expect(data?.layerName).toBeTypeOf('string');
    expect(data?.layerVisible).toBe(true);
    expect(data?.layerLocked).toBe(false);
  });

  it('removeElement drops the object from the layer tree', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, { shape: 'rectangle' } as never);
    expect(harness.engine.getLayerTree()).toHaveLength(1);
    harness.engine.removeElement(id);
    expect(harness.engine.getLayerTree()).toHaveLength(0);
  });

  it('removeElement throws for unknown ids', () => {
    expect(() => harness.engine.removeElement('bogus')).toThrow(/no element with id bogus/);
  });

  it('duplicateElement clones layout and offsets position by 16px', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
      x: 100,
      y: 100,
      width: 50,
      height: 50,
    } as never);
    const copyId = harness.engine.duplicateElement(id);
    expect(copyId).not.toBe(id);
    const copy = harness.engine.getElement(copyId);
    expect(copy).toBeTruthy();
    expect(copy?.left).toBe(116);
    expect(copy?.top).toBe(116);
  });

  it('updateElementProperties preserves data.* metadata', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
    } as never);
    harness.engine.updateElementProperties(id, { left: 42, top: 7, data: null });
    const obj = harness.engine.getElement(id);
    expect(obj?.left).toBe(42);
    // Data was stripped when it was not an object, so layer data persists.
    const data = readElementData(obj!);
    expect(data?.id).toBe(id);
  });

  it.each([
    ['arrow', 7],
    ['star', 10],
  ])('builds a %s as a fabric polygon tagged with its shapeKind', (shape) => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape,
    } as never);
    const obj = harness.engine.getElement(id) as {
      type?: string;
      points?: unknown[];
    } | null;
    // Fabric Polygon type ('Polygon' in v6) drives the renderer's polygon path.
    expect(String(obj?.type).toLowerCase()).toBe('polygon');
    expect(Array.isArray(obj?.points)).toBe(true);
    expect(readElementData(obj as never)).toMatchObject({ shapeKind: shape });
  });
});

describe('DesignEngine — rotation pivots at element center', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = setup();
  });

  afterEach(() => {
    if (!harness.engine.isDisposed()) {
      harness.engine.dispose();
    }
  });

  it('updateElementProperties({ angle }) keeps the center invariant while left/top move', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
      x: 300,
      y: 200,
      width: 120,
      height: 80,
    } as never);
    const obj = harness.engine.getElement(id)!;
    const before = obj.getCenterPoint();
    const initialLeft = obj.left ?? 0;
    const initialTop = obj.top ?? 0;

    // Simulate successive properties-panel slider commits.
    for (const angle of [15, 45, 90, 137, 270, 330]) {
      harness.engine.updateElementProperties(id, { angle });
      const center = obj.getCenterPoint();
      // The pivot is the element center — it must not drift across commits.
      expect(center.x).toBeCloseTo(before.x, 6);
      expect(center.y).toBeCloseTo(before.y, 6);
      expect(obj.angle).toBeCloseTo(angle, 6);
    }
    // Center-pivot rotation recomputes the origin point, so the stored
    // left/top DO move — a plain set({ angle }) would have left them
    // untouched (and orbited the element instead).
    expect(Math.abs((obj.left ?? 0) - initialLeft)).toBeGreaterThan(0.5);
    expect(Math.abs((obj.top ?? 0) - initialTop)).toBeGreaterThan(0.5);
  });

  it('angle alongside other props applies both (center pivot + set path)', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
      x: 100,
      y: 100,
      width: 200,
      height: 100,
    } as never);
    const obj = harness.engine.getElement(id)!;
    const before = obj.getCenterPoint();
    harness.engine.updateElementProperties(id, { angle: 60, opacity: 0.5 });
    expect(obj.angle).toBeCloseTo(60, 6);
    expect(obj.opacity).toBeCloseTo(0.5, 6);
    const center = obj.getCenterPoint();
    expect(center.x).toBeCloseTo(before.x, 6);
    expect(center.y).toBeCloseTo(before.y, 6);
  });

  it('still emits canvas:modified exactly once per angle commit', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
    } as never);
    let modified = 0;
    harness.engine.on('canvas:modified', () => {
      modified += 1;
    });
    harness.engine.updateElementProperties(id, { angle: 45 });
    expect(modified).toBe(1);
  });

  it('serialization still emits the left/top origin after slider rotations', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
      x: 300,
      y: 200,
      width: 120,
      height: 80,
    } as never);
    harness.engine.updateElementProperties(id, { angle: 45 });

    const obj = harness.engine.getElement(id)!;
    expect(obj.originX).toBe('left');
    expect(obj.originY).toBe('top');

    const data = harness.engine.serialize();
    const objects = (
      data.canvasJSON as { objects?: Array<Record<string, unknown>> }
    ).objects;
    expect(objects).toHaveLength(1);
    const json = objects![0]!;
    expect(json.originX).toBe('left');
    expect(json.originY).toBe('top');
    expect(json.angle).toBe(45);
  });
});

describe('DesignEngine — setStaggeredAnimation', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = setup();
  });

  afterEach(() => {
    harness.engine.dispose();
  });

  const baseEntrance = {
    kind: 'preset' as const,
    preset: 'fade-in' as const,
    category: AnimationCategory.ENTRANCE,
    durationMs: 600,
    delayMs: 0,
    easing: 'ease-out' as const,
  };

  it('cascades entrance delays across elements (i * step)', () => {
    const ids = [0, 1, 2].map(() =>
      harness.engine.addElement(ElementType.SHAPE, { shape: 'rectangle' } as never),
    );
    harness.engine.setStaggeredAnimation(
      ids,
      AnimationCategory.ENTRANCE,
      baseEntrance,
      100,
    );
    ids.forEach((id, i) => {
      const anims = harness.engine.getElementAnimations(id);
      const entrance = anims.entrance as { delayMs?: number; preset?: string } | null;
      expect(entrance?.delayMs).toBe(i * 100);
      expect(entrance?.preset).toBe('fade-in');
    });
  });

  it('honours a non-zero base delay (base + i * step)', () => {
    const ids = [0, 1].map(() =>
      harness.engine.addElement(ElementType.SHAPE, { shape: 'rectangle' } as never),
    );
    harness.engine.setStaggeredAnimation(
      ids,
      AnimationCategory.ENTRANCE,
      { ...baseEntrance, delayMs: 50 },
      200,
    );
    expect(
      (harness.engine.getElementAnimations(ids[1]!).entrance as { delayMs?: number })
        ?.delayMs,
    ).toBe(250);
  });

  it('is a no-op for emphasis (which loops)', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
    } as never);
    harness.engine.setStaggeredAnimation(
      [id],
      AnimationCategory.EMPHASIS,
      { ...baseEntrance, category: AnimationCategory.EMPHASIS },
      100,
    );
    const emphasis = harness.engine.getElementAnimations(id).emphasis ?? [];
    expect(emphasis.length).toBe(0);
  });
});

describe('DesignEngine — enterTextEditing', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = setup();
  });

  afterEach(() => {
    harness.engine.dispose();
  });

  it('enters editing on a text element and reports success', () => {
    const id = harness.engine.addElement(ElementType.TEXT, {
      text: 'hello',
    } as never);
    expect(harness.engine.enterTextEditing(id)).toBe(true);
    const obj = harness.engine.getElement(id) as { isEditing?: boolean } | null;
    expect(obj?.isEditing).toBe(true);
  });

  it('is a no-op for a non-text element', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
    } as never);
    expect(harness.engine.enterTextEditing(id)).toBe(false);
  });

  it('returns false for an unknown id', () => {
    expect(harness.engine.enterTextEditing('does-not-exist')).toBe(false);
  });
});

describe('DesignEngine — copy/paste style (format painter)', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = setup();
  });

  afterEach(() => {
    harness.engine.dispose();
  });

  it('copies one element style and pastes it onto another', () => {
    const a = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
      fill: '#ff0000',
    } as never);
    const b = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
      fill: '#0000ff',
    } as never);
    harness.engine.selectElement(a);
    expect(harness.engine.copyStyleFromSelection()).toBe(true);
    expect(harness.engine.hasStyleClipboard()).toBe(true);
    harness.engine.selectElement(b);
    expect(harness.engine.pasteStyleToSelection()).toBe(true);
    expect((harness.engine.getElement(b) as { fill?: unknown }).fill).toBe(
      '#ff0000',
    );
  });

  it('requires exactly one element selected to copy', () => {
    harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
    } as never);
    harness.engine.deselectAll();
    expect(harness.engine.copyStyleFromSelection()).toBe(false);
  });

  it('paste is a no-op when nothing was copied', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
    } as never);
    harness.engine.selectElement(id);
    expect(harness.engine.pasteStyleToSelection()).toBe(false);
  });

  it('only applies props valid for the target type (shape fill → text colour)', () => {
    const shape = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
      fill: '#10b981',
    } as never);
    const text = harness.engine.addElement(ElementType.TEXT, {
      text: 'hi',
    } as never);
    harness.engine.selectElement(shape);
    harness.engine.copyStyleFromSelection();
    harness.engine.selectElement(text);
    expect(harness.engine.pasteStyleToSelection()).toBe(true);
    expect((harness.engine.getElement(text) as { fill?: unknown }).fill).toBe(
      '#10b981',
    );
  });
});

describe('DesignEngine — gradient fill', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = setup();
  });

  afterEach(() => {
    if (!harness.engine.isDisposed()) {
      harness.engine.dispose();
    }
  });

  it('reads a solid fill back as a solid descriptor', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
      fill: '#10b981',
    } as never);
    expect(harness.engine.getElementFill(id)).toEqual({
      kind: 'solid',
      color: '#10b981',
    });
  });

  it('setElementGradient stores a Fabric gradient with percentage coords', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
    } as never);
    harness.engine.setElementGradient(id, 90, [
      { offset: 0, color: '#000000' },
      { offset: 1, color: '#ffffff' },
    ]);
    const fill = (
      harness.engine.getElement(id) as {
        fill?: {
          type?: string;
          gradientUnits?: string;
          colorStops?: { offset: number; color: string }[];
          coords?: { x1: number; y1: number; x2: number; y2: number };
        };
      }
    ).fill;
    expect(fill?.type).toBe('linear');
    expect(fill?.gradientUnits).toBe('percentage');
    expect(fill?.colorStops).toHaveLength(2);
    // 90° (top→bottom) → vertical line through the box centre.
    expect(fill?.coords?.x1).toBeCloseTo(0.5, 5);
    expect(fill?.coords?.x2).toBeCloseTo(0.5, 5);
    expect(fill?.coords?.y1).toBeCloseTo(0, 5);
    expect(fill?.coords?.y2).toBeCloseTo(1, 5);
  });

  it('round-trips a gradient through getElementFill with the same angle + stops', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
    } as never);
    const stops = [
      { offset: 0, color: '#ff0000' },
      { offset: 1, color: '#0000ff' },
    ];
    harness.engine.setElementGradient(id, 45, stops);
    const fill = harness.engine.getElementFill(id);
    expect(fill?.kind).toBe('gradient');
    if (fill?.kind === 'gradient') {
      expect(fill.angle).toBe(45);
      expect(fill.stops).toEqual(stops);
    }
  });

  it('0° reads back as left→right (a horizontal gradient line)', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
    } as never);
    harness.engine.setElementGradient(id, 0, [
      { offset: 0, color: '#000000' },
      { offset: 1, color: '#ffffff' },
    ]);
    const fill = harness.engine.getElementFill(id);
    expect(fill?.kind === 'gradient' && fill.angle).toBe(0);
  });

  it('getElementFill returns null for a missing element', () => {
    expect(harness.engine.getElementFill('does-not-exist')).toBeNull();
  });

  it('a percentage gradient survives a corner-resize (bakeScale) unchanged', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
      width: 200,
      height: 100,
    } as never);
    harness.engine.setElementGradient(id, 90, [
      { offset: 0, color: '#000000' },
      { offset: 1, color: '#ffffff' },
    ]);
    const obj = harness.engine.getElement(id)!;
    // Simulate a user corner-resize: fabric multiplies scaleX/scaleY, then the
    // shape's 'modified' handler bakes the scale back into width/height.
    (obj as unknown as { set(p: Record<string, number>): void }).set({ scaleX: 2, scaleY: 3 });
    (obj as unknown as { fire(e: string): void }).fire('modified');
    const after = harness.engine.getElementFill(id);
    expect(after?.kind).toBe('gradient');
    if (after?.kind === 'gradient') {
      expect(after.angle).toBe(90);
      expect(after.stops).toEqual([
        { offset: 0, color: '#000000' },
        { offset: 1, color: '#ffffff' },
      ]);
    }
  });

  it('a gradient survives a serialize → deserialize round-trip', async () => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
    } as never);
    harness.engine.setElementGradient(id, 45, [
      { offset: 0, color: '#ff0000' },
      { offset: 1, color: '#0000ff' },
    ]);
    const snapshot = harness.engine.serialize();
    const fresh = setup();
    try {
      await fresh.engine.deserialize(snapshot);
      const fill = fresh.engine.getElementFill(id);
      expect(fill?.kind).toBe('gradient');
      if (fill?.kind === 'gradient') {
        expect(fill.angle).toBe(45);
        expect(fill.stops).toEqual([
          { offset: 0, color: '#ff0000' },
          { offset: 1, color: '#0000ff' },
        ]);
      }
    } finally {
      fresh.engine.dispose();
    }
  });

  it('normalises rgb()/short-hex gradient stops to #rrggbb for the colour controls', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
    } as never);
    // Mimic an imported design whose stops are non-hex CSS colours.
    harness.engine.updateElementProperties(id, {
      fill: new fabric.Gradient({
        type: 'linear',
        gradientUnits: 'percentage',
        coords: { x1: 0, y1: 0, x2: 1, y2: 0 },
        colorStops: [
          { offset: 0, color: 'rgb(255, 0, 0)' },
          { offset: 1, color: '#0f0' },
        ],
      }),
    });
    const fill = harness.engine.getElementFill(id);
    expect(fill?.kind).toBe('gradient');
    if (fill?.kind === 'gradient') {
      expect(fill.stops.map((s) => s.color)).toEqual(['#ff0000', '#00ff00']);
    }
  });

  it('format-painter collapses a gradient to its first stop on an SVG-painted shape (triangle)', () => {
    const rect = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
    } as never);
    harness.engine.setElementGradient(rect, 45, [
      { offset: 0, color: '#ff0000' },
      { offset: 1, color: '#0000ff' },
    ]);
    const triangle = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'triangle',
    } as never);
    const style = harness.engine.copyElementStyle(rect)!;
    harness.engine.applyElementStyle([triangle], style);
    // The triangle renders via SVG (first-stop collapse), so its fill must be a
    // SOLID string — never a live gradient that the editor shows but the
    // player can't reproduce.
    const triFill = (harness.engine.getElement(triangle) as { fill?: unknown }).fill;
    expect(typeof triFill).toBe('string');
    expect(triFill).toBe('#ff0000');
  });

  it('format-painter keeps the gradient when pasted onto another rectangle', () => {
    const a = harness.engine.addElement(ElementType.SHAPE, { shape: 'rectangle' } as never);
    harness.engine.setElementGradient(a, 90, [
      { offset: 0, color: '#000000' },
      { offset: 1, color: '#ffffff' },
    ]);
    const b = harness.engine.addElement(ElementType.SHAPE, { shape: 'rectangle' } as never);
    harness.engine.applyElementStyle([b], harness.engine.copyElementStyle(a)!);
    expect(harness.engine.getElementFill(b)?.kind).toBe('gradient');
  });
});

describe('DesignEngine — selection + events', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = setup();
  });

  afterEach(() => {
    if (!harness.engine.isDisposed()) {
      harness.engine.dispose();
    }
  });

  it('selectElement sets the active object on the canvas', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, { shape: 'rectangle' } as never);
    harness.engine.selectElement(id);
    const canvas = harness.engine.getCanvas();
    const active = canvas.getActiveObject();
    expect(active).toBeTruthy();
    expect(readElementData(active!)?.id).toBe(id);
  });

  it('deselectAll clears the active object', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, { shape: 'rectangle' } as never);
    harness.engine.selectElement(id);
    harness.engine.deselectAll();
    expect(harness.engine.getCanvas().getActiveObject()).toBeFalsy();
  });

  it('emits layers:changed when an element is added', () => {
    let hits = 0;
    harness.engine.on('layers:changed', () => {
      hits += 1;
    });
    harness.engine.addElement(ElementType.SHAPE, { shape: 'rectangle' } as never);
    expect(hits).toBeGreaterThan(0);
  });

  it('emits object:added and canvas:modified when a fabric event fires', () => {
    let added = 0;
    let modified = 0;
    harness.engine.on('object:added', () => {
      added += 1;
    });
    harness.engine.on('canvas:modified', () => {
      modified += 1;
    });
    harness.engine.addElement(ElementType.SHAPE, { shape: 'rectangle' } as never);
    expect(added).toBe(1);
    expect(modified).toBe(1);
  });

  it('selection events route through selection:changed', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, { shape: 'rectangle' } as never);
    let changed = 0;
    harness.engine.on('selection:changed', () => {
      changed += 1;
    });
    harness.engine.selectElement(id);
    harness.engine.deselectAll();
    expect(changed).toBeGreaterThanOrEqual(1);
  });

  it('off removes a registered listener', () => {
    let hits = 0;
    const handler = (): void => {
      hits += 1;
    };
    harness.engine.on('layers:changed', handler);
    harness.engine.off('layers:changed', handler);
    harness.engine.addElement(ElementType.SHAPE, { shape: 'rectangle' } as never);
    expect(hits).toBe(0);
  });
});

describe('DesignEngine — canvas controls', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = setup();
  });

  afterEach(() => {
    if (!harness.engine.isDisposed()) {
      harness.engine.dispose();
    }
  });

  it('setCanvasSize updates dimensions and emits canvas:modified', () => {
    let hits = 0;
    harness.engine.on('canvas:modified', () => {
      hits += 1;
    });
    harness.engine.setCanvasSize(640, 480);
    expect(harness.engine.getCanvasSize()).toEqual({ width: 640, height: 480 });
    expect(hits).toBeGreaterThan(0);
  });

  it('setCanvasSize rejects non-positive dimensions', () => {
    expect(() => harness.engine.setCanvasSize(0, 480)).toThrow(/must be > 0/);
    expect(() => harness.engine.setCanvasSize(480, -1)).toThrow(/must be > 0/);
  });

  it('setZoom emits zoom:changed with the new level', () => {
    let received: number | null = null;
    harness.engine.on<number>('zoom:changed', (level) => {
      received = level;
    });
    harness.engine.setZoom(2);
    expect(harness.engine.getZoom()).toBe(2);
    expect(received).toBe(2);
  });

  it('setZoom rejects non-positive levels', () => {
    expect(() => harness.engine.setZoom(0)).toThrow(/must be > 0/);
  });

  it('zoomToFit fits the canvas into the given viewport', () => {
    harness.engine.zoomToFit({ width: 960, height: 540 });
    expect(harness.engine.getZoom()).toBeCloseTo(0.5);
  });

  it('designToScreen / screenToDesign round-trip exactly', () => {
    harness.engine.setViewportSize(1200, 800);
    harness.engine.setZoom(3);
    harness.engine.setPan(50, 30);
    const a = harness.engine.designToScreen(100, 200);
    const b = harness.engine.screenToDesign(a.x, a.y);
    expect(b.x).toBeCloseTo(100, 6);
    expect(b.y).toBeCloseTo(200, 6);
  });

  it('setPan moves design (0,0) to the given screen point and emits pan:changed', () => {
    let payload: { x: number; y: number } | null = null;
    harness.engine.on<{ x: number; y: number }>('pan:changed', (p) => {
      payload = p;
    });
    harness.engine.setPan(50, 30);
    expect(harness.engine.getPan()).toEqual({ x: 50, y: 30 });
    expect(harness.engine.designToScreen(0, 0)).toEqual({ x: 50, y: 30 });
    expect(payload).toEqual({ x: 50, y: 30 });
  });

  it('zoomAt keeps the anchor design point pinned to the same screen point', () => {
    harness.engine.setViewportSize(1200, 800);
    harness.engine.setZoom(2);
    harness.engine.setPan(0, 0);
    const before = harness.engine.screenToDesign(100, 100);
    harness.engine.zoomAt(4, 100, 100);
    const after = harness.engine.screenToDesign(100, 100);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
    expect(harness.engine.getZoom()).toBe(4);
  });

  it('zoomAt with identical zoom is a no-op pan-wise', () => {
    harness.engine.setPan(40, 20);
    harness.engine.zoomAt(harness.engine.getZoom(), 100, 100);
    expect(harness.engine.getPan()).toEqual({ x: 40, y: 20 });
  });

  it('panToDesignPoint lands the given design point at the given screen point', () => {
    harness.engine.setViewportSize(1200, 800);
    harness.engine.setZoom(2);
    harness.engine.panToDesignPoint(100, 50, 600, 400);
    const projected = harness.engine.designToScreen(100, 50);
    expect(projected.x).toBeCloseTo(600, 6);
    expect(projected.y).toBeCloseTo(400, 6);
  });

  it('fitBounds returns a zoom + pan that centers the given rect with padding', () => {
    const fit = harness.engine.fitBounds(
      { x: 0, y: 0, width: 200, height: 100 },
      { width: 1000, height: 500 },
      0,
    );
    // Tighter axis: 1000/200 = 5, 500/100 = 5 → zoom 5.
    expect(fit.zoom).toBeCloseTo(5, 6);
    // Bounds center (100, 50) at zoom 5 = (500, 250); viewport center
    // (500, 250) → panX = 500 − 500 = 0.
    expect(fit.panX).toBeCloseTo(0, 6);
    expect(fit.panY).toBeCloseTo(0, 6);
  });

  it('setViewportSize does NOT scale with zoom (deep zoom safety check)', () => {
    harness.engine.setViewportSize(1024, 768);
    harness.engine.setZoom(50);
    const fc = harness.engine.getCanvas();
    // The fabric canvas DOM stays at the visible viewport size, so we
    // never hit the browser's ~16384px per-side canvas hard limit at
    // deep zoom — this is the whole point of the viewportTransform
    // model.
    expect(fc.getWidth()).toBe(1024);
    expect(fc.getHeight()).toBe(768);
  });

  it('getDesignWorldBounds includes the artboard plus pasteboard margin', () => {
    const w = harness.engine.getDesignWorldBounds();
    expect(w.minX).toBeLessThan(0);
    expect(w.minY).toBeLessThan(0);
    expect(w.maxX).toBeGreaterThan(1920);
    expect(w.maxY).toBeGreaterThan(1080);
  });

  it('setBackgroundColor updates getBackgroundColor', () => {
    harness.engine.setBackgroundColor('#112233');
    expect(harness.engine.getBackgroundColor()).toBe('#112233');
  });

  it('toggleGrid / toggleSnapping / toggleRulers update grid state', () => {
    harness.engine.toggleGrid(true);
    harness.engine.toggleSnapping(true);
    harness.engine.toggleRulers(true);
    const state = harness.engine.getGridState();
    expect(state.showGrid).toBe(true);
    expect(state.snapEnabled).toBe(true);
    expect(state.rulersVisible).toBe(true);
    expect(state.gridSize).toBeGreaterThan(0);
  });

  it('smart snap defaults ON and toggles independently of grid snap', () => {
    // Smart alignment guides (the toolbar magnet) default ON for
    // Composition-editor parity; the grid quantiser defaults OFF.
    const initial = harness.engine.getGridState();
    expect(initial.smartSnapEnabled).toBe(true);
    expect(initial.snapEnabled).toBe(false);

    harness.engine.toggleSmartSnap(false);
    expect(harness.engine.getGridState().smartSnapEnabled).toBe(false);
    // Grid snap is untouched by the smart-snap toggle.
    expect(harness.engine.getGridState().snapEnabled).toBe(false);

    harness.engine.toggleSnapping(true);
    expect(harness.engine.getGridState().snapEnabled).toBe(true);
    expect(harness.engine.getGridState().smartSnapEnabled).toBe(false);
  });

  it('configures a visible group-select marquee', () => {
    // Regression guard: the rubber-band drag-select must stay enabled and
    // legibly tinted, or the marquee silently disappears (the operator
    // sees "nothing happens" on a left-drag).
    const canvas = harness.engine.getCanvas() as unknown as {
      selection: boolean;
      selectionColor: string;
      selectionBorderColor: string;
      selectionLineWidth: number;
    };
    expect(canvas.selection).toBe(true);
    expect(canvas.selectionColor).toContain('rgba');
    expect(canvas.selectionColor).not.toContain('0)');
    expect(canvas.selectionLineWidth).toBeGreaterThanOrEqual(1.5);
    expect(canvas.selectionBorderColor).toBeTruthy();
  });
});

describe('DesignEngine — history wiring', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = setup();
  });

  afterEach(() => {
    if (!harness.engine.isDisposed()) {
      harness.engine.dispose();
    }
  });

  it('flushHistory makes canUndo report true after a mutation', () => {
    harness.engine.addElement(ElementType.SHAPE, { shape: 'rectangle' } as never);
    harness.engine.flushHistory();
    expect(harness.engine.canUndo()).toBe(true);
  });

  it('undo restores the prior state; redo advances back forward', async () => {
    harness.engine.addElement(ElementType.SHAPE, { shape: 'rectangle' } as never);
    harness.engine.flushHistory();
    expect(harness.engine.getLayerTree()).toHaveLength(1);

    await harness.engine.undo();
    expect(harness.engine.getLayerTree()).toHaveLength(0);
    expect(harness.engine.canRedo()).toBe(true);

    await harness.engine.redo();
    expect(harness.engine.getLayerTree()).toHaveLength(1);
  });

  it('selection changes do not create a history entry', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, { shape: 'rectangle' } as never);
    harness.engine.flushHistory();
    const canUndoBefore = harness.engine.canUndo();

    harness.engine.selectElement(id);
    harness.engine.deselectAll();
    harness.engine.flushHistory();
    expect(harness.engine.canUndo()).toBe(canUndoBefore);
  });
});

describe('DesignEngine — serialization + layers', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = setup();
  });

  afterEach(() => {
    if (!harness.engine.isDisposed()) {
      harness.engine.dispose();
    }
  });

  it('serialize / deserialize round-trips the full canvas', async () => {
    harness.engine.addElement(ElementType.TEXT, { text: 'hello' } as never);
    harness.engine.addElement(ElementType.SHAPE, { shape: 'rectangle' } as never);
    const data = harness.engine.serialize();

    const fresh = setup();
    await fresh.engine.deserialize(data);
    expect(fresh.engine.getLayerTree()).toHaveLength(2);
    fresh.engine.dispose();
  });

  it('deserialize snaps dimensions and empties history to a new initial', async () => {
    harness.engine.addElement(ElementType.SHAPE, { shape: 'rectangle' } as never);
    const data = harness.engine.serialize();
    const bigger = { ...data, width: 3840, height: 2160 };
    await harness.engine.deserialize(bigger);
    expect(harness.engine.getCanvasSize()).toEqual({ width: 3840, height: 2160 });
    expect(harness.engine.canUndo()).toBe(false);
  });

  it('groupSelected requires at least two selected elements', () => {
    expect(() => harness.engine.groupSelected()).toThrow(
      /at least two elements/i,
    );
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
    } as never);
    harness.engine.selectElement(id);
    expect(() => harness.engine.groupSelected()).toThrow(
      /at least two elements/i,
    );
  });

  it('ungroupSelected requires a selected group', () => {
    expect(() => harness.engine.ungroupSelected()).toThrow(
      /Select a group/i,
    );
  });

  it('groupSelected collapses the selection into one GROUP layer, ungroup restores it', () => {
    const aId = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
    } as never);
    const bId = harness.engine.addElement(ElementType.TEXT, {
      text: 'b',
    } as never);
    expect(harness.engine.getLayerTree()).toHaveLength(2);

    harness.engine.selectAll();
    const groupId = harness.engine.groupSelected();
    const tree = harness.engine.getLayerTree();
    expect(tree).toHaveLength(1);
    expect(tree[0]?.id).toBe(groupId);
    expect(tree[0]?.type).toBe(ElementType.GROUP);
    // The original elements are no longer top-level canvas objects.
    expect(harness.engine.getElement(aId)).toBeNull();
    expect(harness.engine.getElement(bId)).toBeNull();

    // The group is active after creation, so ungroup operates on it.
    harness.engine.ungroupSelected();
    const after = harness.engine.getLayerTree();
    expect(after).toHaveLength(2);
    expect(after.some((n) => n.type === ElementType.GROUP)).toBe(false);
    expect(harness.engine.getElement(aId)).toBeTruthy();
    expect(harness.engine.getElement(bId)).toBeTruthy();
  });

  it('selectElement(childId) drills into a group without leaking interactive flags into serialization', () => {
    harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
      x: 100,
      y: 100,
    } as never);
    harness.engine.addElement(ElementType.SHAPE, {
      shape: 'ellipse',
      x: 400,
      y: 300,
    } as never);
    harness.engine.selectAll();
    harness.engine.groupSelected();

    const tree = harness.engine.getLayerTree();
    expect(tree).toHaveLength(1);
    const childId = tree[0]?.children?.[0]?.id;
    expect(childId).toBeTypeOf('string');

    // Drill in: the child becomes the active object.
    harness.engine.selectElement(childId!);
    const canvas = harness.engine.getCanvas();
    const active = canvas.getActiveObject();
    expect(readElementData(active!)?.id).toBe(childId);

    // Serialization must NOT carry interactive/subTargetCheck — a
    // reloaded group must still select as a whole on a single click.
    const data = harness.engine.serialize();
    const objects = (
      data.canvasJSON as { objects?: Array<Record<string, unknown>> }
    ).objects;
    const groupJson = objects?.find(
      (o) => typeof o.type === 'string' && o.type.toLowerCase() === 'group',
    );
    expect(groupJson).toBeTruthy();
    expect(groupJson?.interactive ?? false).toBe(false);
    expect(groupJson?.subTargetCheck ?? false).toBe(false);

    // Leaving the selection exits isolation; the group goes back to
    // non-interactive so a plain click selects the whole group.
    harness.engine.deselectAll();
    const grp = harness.engine
      .getCanvas()
      .getObjects()
      .find(
        (o) => readElementData(o)?.elementType === ElementType.GROUP,
      ) as unknown as { interactive?: boolean; subTargetCheck?: boolean };
    expect(grp?.interactive ?? false).toBe(false);
    expect(grp?.subTargetCheck ?? false).toBe(false);
  });

  it('group then ungroup preserves each element world position', () => {
    const aId = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'rectangle',
      x: 300,
      y: 200,
      width: 120,
      height: 80,
    } as never);
    const bId = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'ellipse',
      x: 700,
      y: 500,
      width: 160,
      height: 90,
    } as never);
    const beforeA = harness.engine.getElementPreviewBounds(aId);
    const beforeB = harness.engine.getElementPreviewBounds(bId);
    expect(beforeA).not.toBeNull();
    expect(beforeB).not.toBeNull();

    harness.engine.selectAll();
    harness.engine.groupSelected();
    harness.engine.ungroupSelected();

    const afterA = harness.engine.getElementPreviewBounds(aId);
    const afterB = harness.engine.getElementPreviewBounds(bId);
    expect(afterA).not.toBeNull();
    expect(afterB).not.toBeNull();
    // Round-trip through a group must not move/resize an element.
    // 1px tolerance absorbs floating-point matrix decomposition.
    for (const [before, after] of [
      [beforeA!, afterA!],
      [beforeB!, afterB!],
    ] as const) {
      expect(Math.abs(after.left - before.left)).toBeLessThanOrEqual(1);
      expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(1);
      expect(Math.abs(after.width - before.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(after.height - before.height)).toBeLessThanOrEqual(1);
    }
  });

  it('layer tree top-first matches addElement order reversed', () => {
    const aId = harness.engine.addElement(ElementType.SHAPE, { shape: 'rectangle' } as never);
    const bId = harness.engine.addElement(ElementType.TEXT, { text: 'b' } as never);
    const cId = harness.engine.addElement(ElementType.SHAPE, { shape: 'ellipse' } as never);
    expect(harness.engine.getLayerTree().map((n) => n.id)).toEqual([cId, bId, aId]);
  });
});
