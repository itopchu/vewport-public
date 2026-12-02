import { DEFAULT_GRID_SIZE } from '@vewport/shared-types';

export interface GridManagerOptions {
  gridSize?: number;
  snapToGrid?: boolean;
  /**
   * Smart-alignment snapping (sibling + canvas edge/centre guides — the
   * "hard snap" the Composition editor has). Distinct from `snapToGrid`
   * (which quantises to the grid). Defaults ON so a new design snaps to
   * other elements and the page out of the box, matching Compositions.
   */
  smartSnap?: boolean;
  showRulers?: boolean;
}

/**
 * Grid / snap / rulers state-keeper. Rendering of the overlay itself
 * lives in the Designer UI layer (Phase 3 later sessions); this class
 * owns the state flags and the snap math.
 *
 * Two INDEPENDENT snap concepts, deliberately decoupled (they used to be
 * one overloaded flag, which made the smart guides fight the grid
 * quantiser on every `object:moving`):
 *   - `snapEnabled`      — quantise to the grid (the View ▸ Snap-to-grid
 *                          item). Default OFF.
 *   - `smartSnapEnabled` — smart alignment guides to siblings + page
 *                          edges/centre (the toolbar magnet). Default ON.
 */
export class GridManager {
  private gridSize: number;
  private showGrid = false;
  private snapEnabled: boolean;
  private smartSnapEnabled: boolean;
  private rulersVisible: boolean;

  constructor(options: GridManagerOptions = {}) {
    const size = options.gridSize ?? DEFAULT_GRID_SIZE;
    if (!Number.isFinite(size) || size <= 0) {
      throw new Error(`GridManager: gridSize must be > 0, got ${size}`);
    }
    this.gridSize = size;
    this.snapEnabled = options.snapToGrid ?? false;
    this.smartSnapEnabled = options.smartSnap ?? true;
    this.rulersVisible = options.showRulers ?? false;
  }

  setGridSize(size: number): void {
    if (!Number.isFinite(size) || size <= 0) {
      throw new Error(`GridManager: gridSize must be > 0, got ${size}`);
    }
    this.gridSize = size;
  }

  getGridSize(): number {
    return this.gridSize;
  }

  setShowGrid(show: boolean): void {
    this.showGrid = show;
  }

  isGridVisible(): boolean {
    return this.showGrid;
  }

  setSnapEnabled(enabled: boolean): void {
    this.snapEnabled = enabled;
  }

  isSnapEnabled(): boolean {
    return this.snapEnabled;
  }

  setSmartSnapEnabled(enabled: boolean): void {
    this.smartSnapEnabled = enabled;
  }

  isSmartSnapEnabled(): boolean {
    return this.smartSnapEnabled;
  }

  setRulersVisible(visible: boolean): void {
    this.rulersVisible = visible;
  }

  areRulersVisible(): boolean {
    return this.rulersVisible;
  }

  /**
   * Snap a single coordinate to the nearest grid line when snap is on,
   * or return it unchanged when snap is off.
   */
  snap(value: number): number {
    if (!this.snapEnabled) {
      return value;
    }
    return Math.round(value / this.gridSize) * this.gridSize;
  }

  snapPoint(point: { x: number; y: number }): { x: number; y: number } {
    return { x: this.snap(point.x), y: this.snap(point.y) };
  }
}
