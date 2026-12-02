import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type * as fabric from 'fabric';
import { ElementType } from '@vewport/shared-types';

import { LayerManager } from '../src/LayerManager';
import { TypedEventBus } from '../src/events';
import { createShapeElement } from '../src/elements/ShapeElement';
import { createTextElement } from '../src/elements/TextElement';
import { readElementData } from '../src/elements/BaseElement';
import { createRawCanvas } from './helpers/canvas';

interface Harness {
  canvas: fabric.Canvas;
  bus: TypedEventBus;
  layers: LayerManager;
}

function setup(): Harness {
  const { canvas } = createRawCanvas();
  const bus = new TypedEventBus();
  const layers = new LayerManager(canvas, bus);
  return { canvas, bus, layers };
}

function add(harness: Harness, name: string): { id: string; object: fabric.FabricObject } {
  const { object, id } = createShapeElement({ name });
  harness.canvas.add(object);
  return { id, object };
}

describe('LayerManager', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = setup();
  });

  afterEach(() => {
    harness.canvas.dispose();
  });

  it('starts with an empty tree', () => {
    expect(harness.layers.getLayerTree()).toEqual([]);
  });

  it('getLayerTree returns elements in top-first order (reverse of fabric z-order)', () => {
    const { id: bottomId } = add(harness, 'bottom');
    const { id: middleId } = add(harness, 'middle');
    const { id: topId } = add(harness, 'top');
    const tree = harness.layers.getLayerTree();
    expect(tree.map((n) => n.id)).toEqual([topId, middleId, bottomId]);
    expect(tree.map((n) => n.name)).toEqual(['top', 'middle', 'bottom']);
    expect(tree.every((n) => n.visible === true && n.locked === false)).toBe(true);
  });

  it('LayerNode.type reflects the element type', () => {
    const { object: shape } = createShapeElement({ name: 's' });
    const { object: text } = createTextElement({ name: 't' });
    harness.canvas.add(shape, text);
    const tree = harness.layers.getLayerTree();
    expect(tree.map((n) => n.type)).toEqual([ElementType.TEXT, ElementType.SHAPE]);
  });

  it('bringToFront moves the given id to the top of the stack', () => {
    const { id: aId } = add(harness, 'a');
    add(harness, 'b');
    add(harness, 'c');
    harness.layers.bringToFront(aId);
    expect(harness.layers.getLayerTree()[0]!.id).toBe(aId);
  });

  it('sendToBack moves the given id to the bottom', () => {
    add(harness, 'a');
    add(harness, 'b');
    const { id: cId } = add(harness, 'c');
    harness.layers.sendToBack(cId);
    const tree = harness.layers.getLayerTree();
    expect(tree[tree.length - 1]!.id).toBe(cId);
  });

  it('bringForward shifts the element one step up', () => {
    const { id: aId } = add(harness, 'a');
    const { id: bId } = add(harness, 'b');
    const { id: cId } = add(harness, 'c');
    // fabric order (bottom-first): a, b, c. Top-first: c, b, a.
    harness.layers.bringForward(aId);
    // After: a swaps with b. Fabric: b, a, c. Top-first: c, a, b.
    const tree = harness.layers.getLayerTree();
    expect(tree.map((n) => n.id)).toEqual([cId, aId, bId]);
  });

  it('sendBackward shifts the element one step down', () => {
    const { id: aId } = add(harness, 'a');
    const { id: bId } = add(harness, 'b');
    const { id: cId } = add(harness, 'c');
    harness.layers.sendBackward(cId);
    // fabric: a, c, b. Top-first: b, c, a.
    const tree = harness.layers.getLayerTree();
    expect(tree.map((n) => n.id)).toEqual([bId, cId, aId]);
  });

  it('setVisibility updates both the layer data and fabric.visible', () => {
    const { id, object } = add(harness, 'a');
    harness.layers.setVisibility(id, false);
    expect(object.visible).toBe(false);
    expect(readElementData(object)?.layerVisible).toBe(false);
    harness.layers.setVisibility(id, true);
    expect(object.visible).toBe(true);
  });

  it('setLock toggles selectable, evented, lockMovement/Scaling/Rotation, and data.layerLocked', () => {
    const { id, object } = add(harness, 'a');
    harness.layers.setLock(id, true);
    expect(object.selectable).toBe(false);
    expect(object.evented).toBe(false);
    expect(object.lockMovementX).toBe(true);
    expect(object.lockMovementY).toBe(true);
    expect(object.lockScalingX).toBe(true);
    expect(object.lockScalingY).toBe(true);
    expect(object.lockRotation).toBe(true);
    expect(object.hasControls).toBe(false);
    expect(readElementData(object)?.layerLocked).toBe(true);

    harness.layers.setLock(id, false);
    expect(object.selectable).toBe(true);
    expect(object.lockMovementX).toBe(false);
    expect(readElementData(object)?.layerLocked).toBe(false);
  });

  it('locking an active object clears the selection', () => {
    const { id, object } = add(harness, 'a');
    harness.canvas.setActiveObject(object);
    harness.layers.setLock(id, true);
    expect(harness.canvas.getActiveObject()).toBeFalsy();
  });

  it('setName updates data.layerName and rejects empty names', () => {
    const { id, object } = add(harness, 'a');
    harness.layers.setName(id, 'renamed');
    expect(readElementData(object)?.layerName).toBe('renamed');
    expect(() => harness.layers.setName(id, '   ')).toThrow(/non-empty/);
  });

  it('emits layers:changed on each mutation', () => {
    let seen = 0;
    harness.bus.on('layers:changed', () => {
      seen += 1;
    });
    const { id } = add(harness, 'a');
    add(harness, 'b');
    harness.layers.bringToFront(id);
    harness.layers.setVisibility(id, false);
    harness.layers.setLock(id, true);
    harness.layers.setName(id, 'x');
    expect(seen).toBeGreaterThanOrEqual(4);
  });

  it('reorder restacks to the requested top-first sequence', () => {
    const { id: aId } = add(harness, 'a');
    const { id: bId } = add(harness, 'b');
    const { id: cId } = add(harness, 'c');
    harness.layers.reorder([bId, cId, aId]);
    expect(harness.layers.getLayerTree().map((n) => n.id)).toEqual([bId, cId, aId]);
  });

  it('reorder rejects incomplete id lists', () => {
    const { id: aId } = add(harness, 'a');
    add(harness, 'b');
    expect(() => harness.layers.reorder([aId])).toThrow(/expected 2 ids/);
  });

  it('reorder rejects unknown ids', () => {
    add(harness, 'a');
    add(harness, 'b');
    expect(() =>
      harness.layers.reorder(['bogus', 'also-bogus']),
    ).toThrow(/unknown layer id/);
  });

  it('reorder rejects duplicate ids', () => {
    const { id: aId } = add(harness, 'a');
    add(harness, 'b');
    expect(() => harness.layers.reorder([aId, aId])).toThrow(/duplicate layer id/);
  });

  it('getObjectById returns null for unknown ids', () => {
    add(harness, 'a');
    expect(harness.layers.getObjectById('bogus')).toBeNull();
  });

  it('z-order ops throw on unknown ids', () => {
    expect(() => harness.layers.bringToFront('bogus')).toThrow(/no element with id bogus/);
    expect(() => harness.layers.sendToBack('bogus')).toThrow(/no element with id bogus/);
    expect(() => harness.layers.bringForward('bogus')).toThrow(/no element with id bogus/);
    expect(() => harness.layers.sendBackward('bogus')).toThrow(/no element with id bogus/);
  });
});
