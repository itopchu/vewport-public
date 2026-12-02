import { describe, expect, it } from 'vitest';

import { GridManager } from '../src/GridManager';

describe('GridManager', () => {
  it('defaults show-grid to false, grid-snap off, smart-snap ON, rulers hidden, grid size 10', () => {
    const grid = new GridManager();
    expect(grid.isGridVisible()).toBe(false);
    expect(grid.isSnapEnabled()).toBe(false);
    // Smart alignment guides default ON (Composition-editor parity), even
    // though the grid quantiser defaults OFF.
    expect(grid.isSmartSnapEnabled()).toBe(true);
    expect(grid.areRulersVisible()).toBe(false);
    expect(grid.getGridSize()).toBe(10);
  });

  it('toggles smart snap independently of grid snap', () => {
    const grid = new GridManager();
    grid.setSmartSnapEnabled(false);
    expect(grid.isSmartSnapEnabled()).toBe(false);
    expect(grid.isSnapEnabled()).toBe(false);
    grid.setSnapEnabled(true);
    expect(grid.isSnapEnabled()).toBe(true);
    expect(grid.isSmartSnapEnabled()).toBe(false);
    grid.setSmartSnapEnabled(true);
    expect(grid.isSmartSnapEnabled()).toBe(true);
  });

  it('honours an explicit smartSnap:false option', () => {
    const grid = new GridManager({ smartSnap: false });
    expect(grid.isSmartSnapEnabled()).toBe(false);
  });

  it('accepts initial options', () => {
    const grid = new GridManager({ gridSize: 25, snapToGrid: true, showRulers: true });
    expect(grid.getGridSize()).toBe(25);
    expect(grid.isSnapEnabled()).toBe(true);
    expect(grid.areRulersVisible()).toBe(true);
  });

  it('rejects non-positive grid sizes at construction', () => {
    expect(() => new GridManager({ gridSize: 0 })).toThrow(/gridSize must be > 0/);
    expect(() => new GridManager({ gridSize: -5 })).toThrow(/gridSize must be > 0/);
    expect(() => new GridManager({ gridSize: Number.NaN })).toThrow(/gridSize must be > 0/);
  });

  it('rejects non-positive grid sizes at setGridSize', () => {
    const grid = new GridManager();
    expect(() => grid.setGridSize(0)).toThrow(/gridSize must be > 0/);
    expect(() => grid.setGridSize(-1)).toThrow(/gridSize must be > 0/);
  });

  it('toggles grid visibility independently of snap state', () => {
    const grid = new GridManager();
    grid.setShowGrid(true);
    expect(grid.isGridVisible()).toBe(true);
    expect(grid.isSnapEnabled()).toBe(false);
    grid.setShowGrid(false);
    expect(grid.isGridVisible()).toBe(false);
  });

  it('toggles snap and rulers independently', () => {
    const grid = new GridManager();
    grid.setSnapEnabled(true);
    grid.setRulersVisible(true);
    expect(grid.isSnapEnabled()).toBe(true);
    expect(grid.areRulersVisible()).toBe(true);
  });

  it('returns values unchanged when snap is disabled', () => {
    const grid = new GridManager({ gridSize: 10 });
    expect(grid.snap(17)).toBe(17);
    expect(grid.snap(42.7)).toBe(42.7);
    expect(grid.snapPoint({ x: 17, y: 33 })).toEqual({ x: 17, y: 33 });
  });

  it('snaps values to the nearest grid line when enabled', () => {
    const grid = new GridManager({ gridSize: 10, snapToGrid: true });
    expect(grid.snap(0)).toBe(0);
    expect(grid.snap(4)).toBe(0);
    expect(grid.snap(5)).toBe(10);
    expect(grid.snap(12)).toBe(10);
    expect(grid.snap(15)).toBe(20);
    expect(grid.snap(-3)).toBe(-0);
    expect(grid.snap(-7)).toBe(-10);
  });

  it('snapPoint snaps both axes', () => {
    const grid = new GridManager({ gridSize: 25, snapToGrid: true });
    expect(grid.snapPoint({ x: 12, y: 40 })).toEqual({ x: 0, y: 50 });
    expect(grid.snapPoint({ x: 60, y: 63 })).toEqual({ x: 50, y: 75 });
  });

  it('honors grid size changes at runtime', () => {
    const grid = new GridManager({ gridSize: 10, snapToGrid: true });
    expect(grid.snap(17)).toBe(20);
    grid.setGridSize(50);
    expect(grid.snap(17)).toBe(0);
    expect(grid.snap(40)).toBe(50);
  });
});
