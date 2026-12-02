import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type * as fabric from 'fabric';
import {
  DESIGN_DATA_VERSION,
  DESIGN_ENGINE_VERSION,
  type DesignData,
  ElementType,
} from '@vewport/shared-types';

import { LayerManager } from '../src/LayerManager';
import { SerializationManager } from '../src/SerializationManager';
import { TypedEventBus } from '../src/events';
import { createShapeElement } from '../src/elements/ShapeElement';
import { createTextElement } from '../src/elements/TextElement';
import { createImageElement } from '../src/elements/ImageElement';
import { createVideoElement } from '../src/elements/VideoElement';
import { readElementData } from '../src/elements/BaseElement';
import { createRawCanvas } from './helpers/canvas';

interface Harness {
  canvas: fabric.Canvas;
  bus: TypedEventBus;
  layers: LayerManager;
  ser: SerializationManager;
}

function setup(): Harness {
  const { canvas } = createRawCanvas();
  const bus = new TypedEventBus();
  const layers = new LayerManager(canvas, bus);
  const ser = new SerializationManager(canvas, layers, {
    now: () => new Date('2026-04-22T10:00:00.000Z'),
  });
  return { canvas, bus, layers, ser };
}

describe('SerializationManager', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = setup();
  });

  afterEach(() => {
    harness.canvas.dispose();
  });

  it('serialize returns a DesignData envelope with the current version', () => {
    harness.canvas.backgroundColor = '#abcdef';
    const data = harness.ser.serialize(1920, 1080);
    expect(data.version).toBe(DESIGN_DATA_VERSION);
    expect(data.width).toBe(1920);
    expect(data.height).toBe(1080);
    expect(data.backgroundColor).toBe('#abcdef');
    expect(data.canvasJSON).toBeTypeOf('object');
    expect(Array.isArray(data.layerConfig)).toBe(true);
    expect(data.animationConfig).toEqual({});
    expect(data.metadata.engineVersion).toBe(DESIGN_ENGINE_VERSION);
    expect(data.metadata.lastModified).toBe('2026-04-22T10:00:00.000Z');
  });

  it('serialize includes `data` metadata on every managed object (round-trip ready)', () => {
    const { object } = createShapeElement({ name: 'square-1' });
    harness.canvas.add(object);
    const data = harness.ser.serialize(400, 300);
    const canvasJSON = data.canvasJSON as { objects: Array<Record<string, unknown>> };
    expect(canvasJSON.objects).toHaveLength(1);
    const serializedObj = canvasJSON.objects[0]!;
    expect(serializedObj.data).toBeTruthy();
    const metadata = serializedObj.data as { layerName: string; elementType: string };
    expect(metadata.layerName).toBe('square-1');
    expect(metadata.elementType).toBe(ElementType.SHAPE);
  });

  it('round-trips a text + shape + video canvas', async () => {
    const { object: text, id: textId } = createTextElement({ name: 'headline' });
    const { object: shape, id: shapeId } = createShapeElement({ name: 'badge' });
    const { object: video, id: videoId } = createVideoElement({ name: 'promo' });
    harness.canvas.add(text, shape, video);

    const snapshot = harness.ser.serialize(1920, 1080);

    // Deserialize onto a fresh canvas.
    const fresh = setup();
    await fresh.ser.deserialize(snapshot);

    const objects = fresh.canvas.getObjects();
    expect(objects).toHaveLength(3);
    const ids = objects
      .map((o) => readElementData(o)?.id)
      .filter((v): v is string => !!v);
    expect(ids.sort()).toEqual([textId, shapeId, videoId].sort());
    expect(fresh.canvas.getWidth()).toBe(1920);
    expect(fresh.canvas.getHeight()).toBe(1080);

    fresh.canvas.dispose();
  });

  it('round-trips image elements without requiring a network load', async () => {
    const { object, id } = createImageElement({ name: 'logo' });
    harness.canvas.add(object);

    const snapshot = harness.ser.serialize(800, 600);
    const fresh = setup();
    await fresh.ser.deserialize(snapshot);

    const loaded = fresh.canvas.getObjects();
    expect(loaded).toHaveLength(1);
    expect(readElementData(loaded[0]!)?.id).toBe(id);
    fresh.canvas.dispose();
  });

  it('rejects DesignData with an unknown version', async () => {
    const snapshot = harness.ser.serialize(100, 100);
    const bad = { ...snapshot, version: 99 };
    await expect(harness.ser.deserialize(bad)).rejects.toThrow(/unsupported DesignData version/);
  });

  it('deserialize applies the saved background color and dimensions', async () => {
    harness.canvas.backgroundColor = '#001122';
    const snapshot = harness.ser.serialize(640, 480);

    const fresh = setup();
    await fresh.ser.deserialize(snapshot);
    expect(fresh.canvas.getWidth()).toBe(640);
    expect(fresh.canvas.getHeight()).toBe(480);
    expect(fresh.canvas.backgroundColor).toBe('#001122');
    fresh.canvas.dispose();
  });

  it('deserialize keeps a top-level backgroundColor when canvasJSON omits `background` (seed-template path)', async () => {
    // Seed system templates (e.g. "Emergency Alert", page #7F1D1D) store the
    // page colour ONLY at the top-level `data.backgroundColor`; their
    // `canvasJSON` has NO `background` key. Fabric v6 `loadFromJSON` wipes
    // `canvas.backgroundColor` to undefined for such JSON, so unless the page
    // colour is re-asserted AFTER the load it is lost — the editor paints the
    // wrong page colour and the next serialize()/autosave persists that wrong
    // colour back to the DB. This guards the load-then-assert order.
    const seedTemplate: DesignData = {
      version: DESIGN_DATA_VERSION,
      width: 1920,
      height: 1080,
      backgroundColor: '#7F1D1D',
      canvasJSON: { version: '6.0.0', objects: [] },
      layerConfig: [],
      animationConfig: {},
      animations: null,
      metadata: {
        lastModified: '2026-04-22T10:00:00.000Z',
        engineVersion: DESIGN_ENGINE_VERSION,
      },
    };

    const fresh = setup();
    await fresh.ser.deserialize(seedTemplate);
    // 1) The designer canvas must carry the template page colour, not the
    //    Fabric default that loadFromJSON would otherwise leave behind.
    expect(fresh.canvas.backgroundColor).toBe('#7F1D1D');

    // 2) The follow-up serialize() (what autosave writes to the DB) must read
    //    that same colour back out — proving the value is not clobbered to the
    //    default. This is the assertion that fails pre-fix.
    const reserialized = fresh.ser.serialize(1920, 1080);
    expect(reserialized.backgroundColor).toBe('#7F1D1D');

    fresh.canvas.dispose();
  });

  it('layerConfig in serialize reflects the current layer tree', () => {
    const { id: aId } = createShapeElement({ name: 'a' });
    const { id: bId } = createShapeElement({ name: 'b' });
    const a = createShapeElement({ name: 'a', id: aId });
    const b = createShapeElement({ name: 'b', id: bId });
    harness.canvas.add(a.object, b.object);
    const data = harness.ser.serialize(100, 100);
    expect(data.layerConfig.map((n) => n.name)).toEqual(['b', 'a']);
  });

  it('exportAsSVG returns a non-empty SVG string', () => {
    const { object } = createShapeElement({ name: 'a' });
    harness.canvas.add(object);
    const svg = harness.ser.exportAsSVG();
    expect(svg).toContain('<svg');
  });

  it('exportAsImage fails fast in environments without fetch', async () => {
    const originalFetch = globalThis.fetch;
    // @ts-expect-error override for the test
    delete globalThis.fetch;
    try {
      await expect(harness.ser.exportAsImage('png')).rejects.toThrow(
        /requires a browser environment/,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
