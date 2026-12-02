import * as fabric from 'fabric';
import type { FabricObject } from 'fabric';

import { readElementData } from './elements/BaseElement';
import type { TypedEventBus } from './events';

export type Alignment = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';
export type DistributeAxis = 'horizontal' | 'vertical';

interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

function boundsOf(obj: FabricObject): Bounds {
  const left = obj.left ?? 0;
  const top = obj.top ?? 0;
  const width = (obj.width ?? 0) * (obj.scaleX ?? 1);
  const height = (obj.height ?? 0) * (obj.scaleY ?? 1);
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
  };
}

export class SelectionManager {
  constructor(
    private readonly canvas: fabric.Canvas,
    private readonly bus: TypedEventBus,
    /**
     * Live artboard size (design px). Injected by {@link DesignEngine}
     * so a single-object align can target the artboard rect
     * (0,0)-(W,H) — the page itself — instead of being a no-op. Read
     * lazily on each align() so a setCanvasSize between selections is
     * always reflected.
     */
    private readonly getCanvasSize: () => { width: number; height: number },
  ) {}

  selectById(id: string): FabricObject | null {
    const obj = this.findById(id);
    if (!obj) {
      return null;
    }
    this.canvas.setActiveObject(obj);
    this.canvas.requestRenderAll();
    return obj;
  }

  selectAll(): FabricObject[] {
    const targets = this.managedObjects().filter((o) => o.selectable !== false);
    if (targets.length === 0) {
      this.canvas.discardActiveObject();
      this.canvas.requestRenderAll();
      return [];
    }
    if (targets.length === 1) {
      const only = targets[0]!;
      this.canvas.setActiveObject(only);
      this.canvas.requestRenderAll();
      return [only];
    }
    const selection = new fabric.ActiveSelection(targets, { canvas: this.canvas });
    this.canvas.setActiveObject(selection);
    this.canvas.requestRenderAll();
    return targets;
  }

  deselectAll(): void {
    this.canvas.discardActiveObject();
    this.canvas.requestRenderAll();
  }

  /**
   * Select an explicit set of objects by id. Mirrors {@link selectAll}
   * but for a caller-supplied list — used by the Layers panel's
   * modifier-click multi-select. Ids that don't resolve, or whose
   * object is non-selectable, are skipped silently.
   */
  selectByIds(ids: readonly string[]): FabricObject[] {
    const targets: FabricObject[] = [];
    for (const id of ids) {
      const obj = this.findById(id);
      if (obj && obj.selectable !== false) {
        targets.push(obj);
      }
    }
    if (targets.length === 0) {
      this.canvas.discardActiveObject();
      this.canvas.requestRenderAll();
      return [];
    }
    if (targets.length === 1) {
      this.canvas.setActiveObject(targets[0]!);
      this.canvas.requestRenderAll();
      return targets;
    }
    // Drop any prior ActiveSelection before building the new one so
    // Fabric re-derives child-local coordinates from a clean slate.
    this.canvas.discardActiveObject();
    const selection = new fabric.ActiveSelection(targets, {
      canvas: this.canvas,
    });
    this.canvas.setActiveObject(selection);
    this.canvas.requestRenderAll();
    return targets;
  }

  getSelected(): FabricObject[] {
    return this.canvas.getActiveObjects();
  }

  align(alignment: Alignment): void {
    const selected = this.getSelected();
    if (selected.length === 0) {
      return;
    }
    // Single selection → align the object to the ARTBOARD rect
    // (0,0)-(W,H) rather than doing nothing. This is the common
    // "center this on the page" / "pin to an edge" operation.
    if (selected.length === 1) {
      this.alignToCanvas(selected[0]!, alignment);
      return;
    }
    const restoreSelection = this.unwrapActiveSelection();
    const bounds = selected.map(boundsOf);
    const min = Math.min(...bounds.map((b) => {
      switch (alignment) {
        case 'left':
        case 'center':
          return b.left;
        case 'right':
          return b.right;
        case 'top':
        case 'middle':
          return b.top;
        case 'bottom':
          return b.bottom;
      }
    }));
    const max = Math.max(...bounds.map((b) => {
      switch (alignment) {
        case 'left':
          return b.left;
        case 'center':
          return b.right;
        case 'right':
          return b.right;
        case 'top':
          return b.top;
        case 'middle':
          return b.bottom;
        case 'bottom':
          return b.bottom;
      }
    }));
    const mid = (min + max) / 2;

    selected.forEach((obj, i) => {
      const b = bounds[i]!;
      switch (alignment) {
        case 'left':
          obj.set({ left: min });
          break;
        case 'right':
          obj.set({ left: max - b.width });
          break;
        case 'center':
          obj.set({ left: mid - b.width / 2 });
          break;
        case 'top':
          obj.set({ top: min });
          break;
        case 'bottom':
          obj.set({ top: max - b.height });
          break;
        case 'middle':
          obj.set({ top: mid - b.height / 2 });
          break;
      }
      obj.setCoords();
    });

    restoreSelection();
    this.canvas.requestRenderAll();
    this.bus.emit('canvas:modified');
  }

  /**
   * Align a single object's axis-aligned bbox to the artboard rect
   * (0,0)-(W,H). `center`/`middle` center it on the page; the edge
   * variants pin it flush to the corresponding artboard edge. Mutates
   * the object's left/top only — never pan/zoom, so the artboard itself
   * never moves. Emits `canvas:modified` so the change is undoable and
   * autosaved.
   */
  private alignToCanvas(obj: FabricObject, alignment: Alignment): void {
    const { width: cw, height: ch } = this.getCanvasSize();
    const b = boundsOf(obj);
    switch (alignment) {
      case 'left':
        obj.set({ left: 0 });
        break;
      case 'right':
        obj.set({ left: cw - b.width });
        break;
      case 'center':
        obj.set({ left: (cw - b.width) / 2 });
        break;
      case 'top':
        obj.set({ top: 0 });
        break;
      case 'bottom':
        obj.set({ top: ch - b.height });
        break;
      case 'middle':
        obj.set({ top: (ch - b.height) / 2 });
        break;
    }
    obj.setCoords();
    this.canvas.requestRenderAll();
    this.bus.emit('canvas:modified');
  }

  distribute(axis: DistributeAxis): void {
    const selected = this.getSelected();
    if (selected.length < 3) {
      return;
    }
    const restoreSelection = this.unwrapActiveSelection();
    const items = selected
      .map((obj) => ({ obj, bounds: boundsOf(obj) }))
      .sort((a, b) =>
        axis === 'horizontal'
          ? a.bounds.left - b.bounds.left
          : a.bounds.top - b.bounds.top,
      );

    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (axis === 'horizontal') {
      const span = last.bounds.right - first.bounds.left;
      const totalWidth = items.reduce((acc, it) => acc + it.bounds.width, 0);
      const gap = (span - totalWidth) / (items.length - 1);
      let cursor = first.bounds.left;
      for (const it of items) {
        it.obj.set({ left: cursor });
        cursor += it.bounds.width + gap;
        it.obj.setCoords();
      }
    } else {
      const span = last.bounds.bottom - first.bounds.top;
      const totalHeight = items.reduce((acc, it) => acc + it.bounds.height, 0);
      const gap = (span - totalHeight) / (items.length - 1);
      let cursor = first.bounds.top;
      for (const it of items) {
        it.obj.set({ top: cursor });
        cursor += it.bounds.height + gap;
        it.obj.setCoords();
      }
    }
    restoreSelection();
    this.canvas.requestRenderAll();
    this.bus.emit('canvas:modified');
  }

  /**
   * Discards the current ActiveSelection (if any) so child objects fall
   * back to canvas-space coordinates for bounds math, and returns a
   * closure that re-creates the equivalent selection. When the current
   * active object is not an ActiveSelection, both calls are no-ops.
   */
  private unwrapActiveSelection(): () => void {
    const active = this.canvas.getActiveObject();
    if (!active || active.type !== 'activeselection') {
      return () => {
        /* nothing to restore */
      };
    }
    const members = this.canvas.getActiveObjects().slice();
    this.canvas.discardActiveObject();
    for (const obj of members) {
      obj.setCoords();
    }
    return () => {
      const next = new fabric.ActiveSelection(members, { canvas: this.canvas });
      this.canvas.setActiveObject(next);
    };
  }

  private managedObjects(): FabricObject[] {
    return this.canvas.getObjects().filter((o) => readElementData(o) !== null);
  }

  private findById(id: string): FabricObject | null {
    return (
      this.managedObjects().find((o) => readElementData(o)?.id === id) ?? null
    );
  }
}
