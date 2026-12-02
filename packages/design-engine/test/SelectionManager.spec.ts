import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type * as fabric from 'fabric';

import { SelectionManager } from '../src/SelectionManager';
import { TypedEventBus } from '../src/events';
import { createShapeElement } from '../src/elements/ShapeElement';
import { createTextElement } from '../src/elements/TextElement';
import { readElementData } from '../src/elements/BaseElement';
import { createRawCanvas } from './helpers/canvas';

interface Harness {
  canvas: fabric.Canvas;
  bus: TypedEventBus;
  selection: SelectionManager;
}

/** Artboard size the single-select align-to-canvas tests target. */
const CANVAS_W = 800;
const CANVAS_H = 600;

function setup(): Harness {
  const { canvas } = createRawCanvas(CANVAS_W, CANVAS_H);
  const bus = new TypedEventBus();
  const selection = new SelectionManager(canvas, bus, () => ({
    width: CANVAS_W,
    height: CANVAS_H,
  }));
  return { canvas, bus, selection };
}

function idOf(obj: fabric.FabricObject): string {
  const data = readElementData(obj);
  if (!data) {
    throw new Error('test helper: object missing element data');
  }
  return data.id;
}

describe('SelectionManager', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = setup();
  });

  afterEach(() => {
    harness.canvas.dispose();
  });

  it('selectById activates a managed element', () => {
    const { object, id } = createShapeElement({ x: 0, y: 0 });
    harness.canvas.add(object);
    const found = harness.selection.selectById(id);
    expect(found).toBe(object);
    expect(harness.canvas.getActiveObject()).toBe(object);
  });

  it('selectById returns null for unknown ids', () => {
    const { object } = createShapeElement({ x: 0, y: 0 });
    harness.canvas.add(object);
    expect(harness.selection.selectById('does-not-exist')).toBeNull();
    expect(harness.canvas.getActiveObject()).toBeFalsy();
  });

  it('selectAll with one object sets that object as active', () => {
    const { object } = createShapeElement({ x: 0, y: 0 });
    harness.canvas.add(object);
    const sel = harness.selection.selectAll();
    expect(sel).toHaveLength(1);
    expect(harness.canvas.getActiveObject()).toBe(object);
  });

  it('selectAll with many objects creates an ActiveSelection', () => {
    const a = createShapeElement({ x: 0, y: 0 }).object;
    const b = createTextElement({ x: 100, y: 100 }).object;
    const c = createShapeElement({ x: 200, y: 200 }).object;
    harness.canvas.add(a, b, c);
    const sel = harness.selection.selectAll();
    expect(sel).toHaveLength(3);
    const active = harness.canvas.getActiveObject();
    expect(active).toBeTruthy();
    expect(active?.type).toBe('activeselection');
  });

  it('selectAll with zero managed objects clears selection', () => {
    const sel = harness.selection.selectAll();
    expect(sel).toHaveLength(0);
    expect(harness.canvas.getActiveObject()).toBeFalsy();
  });

  it('deselectAll discards the active selection', () => {
    const { object, id } = createShapeElement({ x: 0, y: 0 });
    harness.canvas.add(object);
    harness.selection.selectById(id);
    expect(harness.canvas.getActiveObject()).toBe(object);
    harness.selection.deselectAll();
    expect(harness.canvas.getActiveObject()).toBeFalsy();
  });

  it('getSelected returns the currently active objects', () => {
    const a = createShapeElement({ x: 0, y: 0 }).object;
    harness.canvas.add(a);
    harness.selection.selectById(idOf(a));
    expect(harness.selection.getSelected()).toEqual([a]);
  });

  describe('align', () => {
    function seed(): fabric.FabricObject[] {
      const a = createShapeElement({ x: 10, y: 10, width: 100, height: 50 }).object;
      const b = createShapeElement({ x: 200, y: 40, width: 60, height: 80 }).object;
      const c = createShapeElement({ x: 350, y: 120, width: 40, height: 30 }).object;
      harness.canvas.add(a, b, c);
      harness.selection.selectAll();
      return [a, b, c];
    }

    // After align/distribute with a multi-select, fabric's ActiveSelection
    // puts child left/top into group-relative coordinates. Discarding
    // the selection restores the canvas-space values the tests assert on.
    function readback(): void {
      harness.selection.deselectAll();
    }

    it('aligns a single selection to the artboard left edge', () => {
      const { object, id } = createShapeElement({ x: 120, y: 60 });
      harness.canvas.add(object);
      harness.selection.selectById(id);
      harness.selection.align('left');
      expect(object.left).toBe(0);
    });

    it('centers a single selection on the artboard (center + middle)', () => {
      const { object, id } = createShapeElement({
        x: 0,
        y: 0,
        width: 100,
        height: 50,
      });
      harness.canvas.add(object);
      harness.selection.selectById(id);
      harness.selection.align('center');
      harness.selection.align('middle');
      // (CANVAS_W - w) / 2 = (800 - 100) / 2 = 350; (600 - 50) / 2 = 275.
      expect(object.left).toBe(350);
      expect(object.top).toBe(275);
    });

    it('pins a single selection to the artboard right/bottom edges', () => {
      const { object, id } = createShapeElement({
        x: 0,
        y: 0,
        width: 100,
        height: 50,
      });
      harness.canvas.add(object);
      harness.selection.selectById(id);
      harness.selection.align('right');
      harness.selection.align('bottom');
      // CANVAS_W - w = 700; CANVAS_H - h = 550.
      expect(object.left).toBe(700);
      expect(object.top).toBe(550);
    });

    it('aligns all elements to the leftmost edge', () => {
      const [a, b, c] = seed();
      harness.selection.align('left');
      readback();
      expect(a!.left).toBe(10);
      expect(b!.left).toBe(10);
      expect(c!.left).toBe(10);
    });

    it('aligns all elements to the rightmost edge', () => {
      const [a, b, c] = seed();
      harness.selection.align('right');
      readback();
      const rightmost = Math.max(10 + 100, 200 + 60, 350 + 40);
      expect(a!.left! + a!.width!).toBe(rightmost);
      expect(b!.left! + b!.width!).toBe(rightmost);
      expect(c!.left! + c!.width!).toBe(rightmost);
    });

    it('aligns all elements to the horizontal center', () => {
      const [a, b, c] = seed();
      harness.selection.align('center');
      readback();
      const leftmost = 10;
      const rightmost = 390;
      const mid = (leftmost + rightmost) / 2;
      expect(a!.left! + a!.width! / 2).toBeCloseTo(mid);
      expect(b!.left! + b!.width! / 2).toBeCloseTo(mid);
      expect(c!.left! + c!.width! / 2).toBeCloseTo(mid);
    });

    it('aligns all elements to the topmost edge', () => {
      const [a, b, c] = seed();
      harness.selection.align('top');
      readback();
      expect(a!.top).toBe(10);
      expect(b!.top).toBe(10);
      expect(c!.top).toBe(10);
    });

    it('aligns all elements to the bottommost edge', () => {
      const [a, b, c] = seed();
      harness.selection.align('bottom');
      readback();
      const bottom = Math.max(10 + 50, 40 + 80, 120 + 30);
      expect(a!.top! + a!.height!).toBe(bottom);
      expect(b!.top! + b!.height!).toBe(bottom);
      expect(c!.top! + c!.height!).toBe(bottom);
    });

    it('aligns all elements to the vertical middle', () => {
      const [a, b, c] = seed();
      harness.selection.align('middle');
      readback();
      const top = 10;
      const bottom = 150;
      const mid = (top + bottom) / 2;
      expect(a!.top! + a!.height! / 2).toBeCloseTo(mid);
      expect(b!.top! + b!.height! / 2).toBeCloseTo(mid);
      expect(c!.top! + c!.height! / 2).toBeCloseTo(mid);
    });

    it('emits canvas:modified after aligning', () => {
      let seen = 0;
      harness.bus.on('canvas:modified', () => {
        seen += 1;
      });
      seed();
      harness.selection.align('left');
      expect(seen).toBeGreaterThan(0);
    });
  });

  describe('distribute', () => {
    it('is a no-op with fewer than three elements', () => {
      const a = createShapeElement({ x: 0, y: 0, width: 10, height: 10 }).object;
      const b = createShapeElement({ x: 100, y: 0, width: 10, height: 10 }).object;
      harness.canvas.add(a, b);
      harness.selection.selectAll();
      harness.selection.distribute('horizontal');
      // Unchanged. (selectAll's ActiveSelection was never unwrapped by
      // distribute, so discard manually before inspecting.)
      harness.selection.deselectAll();
      expect(a.left).toBe(0);
      expect(b.left).toBe(100);
    });

    it('distributes three elements evenly along the horizontal axis', () => {
      const a = createShapeElement({ x: 0, y: 0, width: 20, height: 10 }).object;
      const b = createShapeElement({ x: 50, y: 0, width: 20, height: 10 }).object;
      const c = createShapeElement({ x: 200, y: 0, width: 20, height: 10 }).object;
      harness.canvas.add(a, b, c);
      harness.selection.selectAll();
      harness.selection.distribute('horizontal');
      harness.selection.deselectAll();
      // Span 0..220 - totalWidth 60 = 160 / 2 = 80 gap.
      expect(a.left).toBe(0);
      expect(b.left).toBe(100);
      expect(c.left).toBe(200);
    });

    it('distributes three elements evenly along the vertical axis', () => {
      const a = createShapeElement({ x: 0, y: 0, width: 10, height: 20 }).object;
      const b = createShapeElement({ x: 0, y: 50, width: 10, height: 20 }).object;
      const c = createShapeElement({ x: 0, y: 200, width: 10, height: 20 }).object;
      harness.canvas.add(a, b, c);
      harness.selection.selectAll();
      harness.selection.distribute('vertical');
      harness.selection.deselectAll();
      expect(a.top).toBe(0);
      expect(b.top).toBe(100);
      expect(c.top).toBe(200);
    });

    it('emits canvas:modified after distributing', () => {
      let seen = 0;
      harness.bus.on('canvas:modified', () => {
        seen += 1;
      });
      const a = createShapeElement({ x: 0, y: 0, width: 10, height: 10 }).object;
      const b = createShapeElement({ x: 100, y: 0, width: 10, height: 10 }).object;
      const c = createShapeElement({ x: 200, y: 0, width: 10, height: 10 }).object;
      harness.canvas.add(a, b, c);
      harness.selection.selectAll();
      harness.selection.distribute('horizontal');
      expect(seen).toBeGreaterThan(0);
    });
  });
});
