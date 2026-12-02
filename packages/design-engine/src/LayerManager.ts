import type * as fabric from 'fabric';
import type { FabricObject } from 'fabric';
import { ElementType, type LayerNode } from '@vewport/shared-types';

import { mustReadElementData, readElementData } from './elements/BaseElement';
import type { TypedEventBus } from './events';

export class LayerManager {
  constructor(
    private readonly canvas: fabric.Canvas,
    private readonly bus: TypedEventBus,
  ) {}

  private getManagedObjects(): FabricObject[] {
    return this.canvas.getObjects().filter((o) => readElementData(o) !== null);
  }

  getLayerTree(): LayerNode[] {
    const objects = this.getManagedObjects();
    // Fabric's getObjects() returns bottom-up; the layer panel surfaces
    // top-first so reverse before projecting.
    return objects
      .slice()
      .reverse()
      .map((obj): LayerNode => this.projectNode(obj));
  }

  /**
   * Project one fabric object to a LayerNode. Groups recurse into their
   * children (top-first, like the root) so the panel can show — and
   * fold — the hierarchy. Non-managed objects inside a group (e.g. the
   * pasteboard guide, which never enters a group anyway) are skipped.
   */
  private projectNode(obj: FabricObject): LayerNode {
    const data = mustReadElementData(obj);
    const node: LayerNode = {
      id: data.id,
      name: data.layerName,
      type: data.elementType,
      visible: data.layerVisible,
      locked: data.layerLocked,
    };
    if (data.elementType === ElementType.GROUP) {
      const kids =
        (obj as unknown as { getObjects?: () => FabricObject[] }).getObjects?.() ??
        [];
      const children: LayerNode[] = [];
      for (const child of kids.slice().reverse()) {
        if (readElementData(child) === null) continue;
        children.push(this.projectNode(child));
      }
      if (children.length > 0) node.children = children;
    }
    return node;
  }

  getObjectById(id: string): FabricObject | null {
    return this.getManagedObjects().find((o) => readElementData(o)?.id === id) ?? null;
  }

  /**
   * Group-aware lookup: descends into fabric groups to resolve a
   * possibly-nested child id. Kept separate from getObjectById so the
   * top-level semantics other call sites rely on are unchanged — only
   * the drill-in path needs to reach inside groups.
   */
  findObjectByIdDeep(id: string): FabricObject | null {
    const search = (objects: FabricObject[]): FabricObject | null => {
      for (const o of objects) {
        if (readElementData(o)?.id === id) return o;
        const kids = (
          o as unknown as { getObjects?: () => FabricObject[] }
        ).getObjects?.();
        if (kids && kids.length > 0) {
          const hit = search(kids);
          if (hit) return hit;
        }
      }
      return null;
    };
    return search(this.getManagedObjects());
  }

  bringToFront(id: string): void {
    const obj = this.requireObject(id);
    this.canvas.bringObjectToFront(obj);
    this.bus.emit('layers:changed');
  }

  sendToBack(id: string): void {
    const obj = this.requireObject(id);
    this.canvas.sendObjectToBack(obj);
    this.bus.emit('layers:changed');
  }

  bringForward(id: string): void {
    const obj = this.requireObject(id);
    this.canvas.bringObjectForward(obj);
    this.bus.emit('layers:changed');
  }

  sendBackward(id: string): void {
    const obj = this.requireObject(id);
    this.canvas.sendObjectBackwards(obj);
    this.bus.emit('layers:changed');
  }

  setVisibility(id: string, visible: boolean): void {
    const obj = this.requireObject(id);
    const data = mustReadElementData(obj);
    obj.set({
      data: { ...data, layerVisible: visible },
      visible,
    });
    this.canvas.requestRenderAll();
    this.bus.emit('layers:changed');
  }

  setLock(id: string, locked: boolean): void {
    const obj = this.requireObject(id);
    const data = mustReadElementData(obj);
    obj.set({
      data: { ...data, layerLocked: locked },
      selectable: !locked,
      evented: !locked,
      hasControls: !locked,
      lockMovementX: locked,
      lockMovementY: locked,
      lockScalingX: locked,
      lockScalingY: locked,
      lockRotation: locked,
    });
    if (locked && this.canvas.getActiveObject() === obj) {
      this.canvas.discardActiveObject();
    }
    this.bus.emit('layers:changed');
  }

  setName(id: string, name: string): void {
    if (!name.trim()) {
      throw new Error('Layer name must be a non-empty string');
    }
    const obj = this.requireObject(id);
    const data = mustReadElementData(obj);
    obj.set({ data: { ...data, layerName: name } });
    this.bus.emit('layers:changed');
  }

  /**
   * Re-order the z-stack so managed objects appear in the exact order
   * supplied, top-most first. Non-managed objects (grid overlays etc)
   * retain their relative positions.
   */
  reorder(orderedIdsTopFirst: string[]): void {
    const managed = this.getManagedObjects();
    const byId = new Map<string, FabricObject>();
    for (const obj of managed) {
      const data = mustReadElementData(obj);
      byId.set(data.id, obj);
    }

    // Validate the requested order up front: every id must be known,
    // unique, and the set must cover exactly the managed objects. This
    // guarantees the restack below leaves no managed object behind.
    const seen = new Set<string>();
    for (const id of orderedIdsTopFirst) {
      if (!byId.has(id)) {
        throw new Error(`reorder: unknown layer id ${id}`);
      }
      if (seen.has(id)) {
        throw new Error(`reorder: duplicate layer id ${id}`);
      }
      seen.add(id);
    }
    if (seen.size !== managed.length) {
      throw new Error(
        `reorder: expected ${managed.length} ids, received ${seen.size}`,
      );
    }

    // Restack bottom-up: walk the requested order from last (bottom) to
    // first (top) and bring each to front, so the final top-first id
    // ends up on top. Non-managed objects (grid overlays etc.) retain
    // their relative positions.
    for (const id of [...orderedIdsTopFirst].reverse()) {
      const obj = byId.get(id);
      if (obj) {
        this.canvas.bringObjectToFront(obj);
      }
    }
    this.bus.emit('layers:changed');
  }

  private requireObject(id: string): FabricObject {
    const obj = this.getObjectById(id);
    if (!obj) {
      throw new Error(`LayerManager: no element with id ${id}`);
    }
    return obj;
  }
}
