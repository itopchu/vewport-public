import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as fabric from 'fabric';

import { HistoryManager } from '../src/HistoryManager';
import { TypedEventBus } from '../src/events';
import { createShapeElement } from '../src/elements/ShapeElement';
import { createRawCanvas } from './helpers/canvas';

interface Harness {
  canvas: fabric.Canvas;
  bus: TypedEventBus;
  history: HistoryManager;
}

function setup(opts: { limit?: number; debounceMs?: number } = {}): Harness {
  const { canvas } = createRawCanvas();
  const bus = new TypedEventBus();
  const history = new HistoryManager(canvas, bus, {
    limit: opts.limit ?? 50,
    debounceMs: opts.debounceMs ?? 300,
  });
  history.reset();
  return { canvas, bus, history };
}

describe('HistoryManager', () => {
  let harness: Harness;

  beforeEach(() => {
    vi.useFakeTimers();
    harness = setup();
  });

  afterEach(() => {
    vi.useRealTimers();
    harness.canvas.dispose();
  });

  it('reset establishes an initial snapshot with canUndo false', () => {
    expect(harness.history.canUndo()).toBe(false);
    expect(harness.history.canRedo()).toBe(false);
    expect(harness.history.pastSize()).toBe(1);
  });

  it('scheduleCapture coalesces multiple calls within the debounce window', () => {
    const { object } = createShapeElement({ x: 0, y: 0 });
    harness.canvas.add(object);
    harness.history.scheduleCapture();
    object.set({ left: 10 });
    harness.history.scheduleCapture();
    object.set({ left: 20 });
    harness.history.scheduleCapture();

    // Still pending -> not yet committed.
    expect(harness.history.pastSize()).toBe(1);

    vi.advanceTimersByTime(299);
    expect(harness.history.pastSize()).toBe(1);

    vi.advanceTimersByTime(1);
    expect(harness.history.pastSize()).toBe(2);
    expect(harness.history.canUndo()).toBe(true);
  });

  it('flush commits the pending snapshot immediately', () => {
    const { object } = createShapeElement({ x: 0, y: 0 });
    harness.canvas.add(object);
    harness.history.scheduleCapture();
    expect(harness.history.pastSize()).toBe(1);
    harness.history.flush();
    expect(harness.history.pastSize()).toBe(2);
  });

  it('duplicate snapshots are ignored', () => {
    harness.history.flush();
    harness.history.flush();
    harness.history.flush();
    expect(harness.history.pastSize()).toBe(1);
  });

  it('respects the 50-state ring buffer cap and drops oldest entries', () => {
    harness = setup({ limit: 50 });
    for (let i = 0; i < 60; i += 1) {
      const { object } = createShapeElement({ x: i, y: 0 });
      harness.canvas.add(object);
      harness.history.flush();
    }
    expect(harness.history.pastSize()).toBeLessThanOrEqual(50);
  });

  it('undo restores the previous canvas state; redo restores the undone state', async () => {
    const { object } = createShapeElement({ x: 5, y: 5 });
    harness.canvas.add(object);
    harness.history.flush();

    const { object: b } = createShapeElement({ x: 50, y: 50 });
    harness.canvas.add(b);
    harness.history.flush();

    expect(harness.canvas.getObjects().length).toBe(2);

    vi.useRealTimers();
    await harness.history.undo();
    expect(harness.canvas.getObjects().length).toBe(1);
    expect(harness.history.canRedo()).toBe(true);

    await harness.history.redo();
    expect(harness.canvas.getObjects().length).toBe(2);
    expect(harness.history.canRedo()).toBe(false);
  });

  it('undo is a no-op when there is no prior state', async () => {
    vi.useRealTimers();
    await harness.history.undo();
    expect(harness.canvas.getObjects().length).toBe(0);
  });

  it('redo is a no-op with an empty redo stack', async () => {
    vi.useRealTimers();
    await harness.history.redo();
    expect(harness.history.futureSize()).toBe(0);
  });

  it('a new mutation after undo clears the redo stack', async () => {
    vi.useRealTimers();
    const { object } = createShapeElement({ x: 0, y: 0 });
    harness.canvas.add(object);
    harness.history.flush();

    await harness.history.undo();
    expect(harness.history.canRedo()).toBe(true);

    const { object: c } = createShapeElement({ x: 99, y: 99 });
    harness.canvas.add(c);
    harness.history.flush();

    expect(harness.history.canRedo()).toBe(false);
  });

  it('emits history:changed on capture, undo, and redo', async () => {
    let events = 0;
    harness.bus.on('history:changed', () => {
      events += 1;
    });
    const baseline = events;

    const { object } = createShapeElement({ x: 0, y: 0 });
    harness.canvas.add(object);
    harness.history.flush();
    expect(events).toBeGreaterThan(baseline);

    vi.useRealTimers();
    const afterCapture = events;
    await harness.history.undo();
    expect(events).toBeGreaterThan(afterCapture);
    const afterUndo = events;
    await harness.history.redo();
    expect(events).toBeGreaterThan(afterUndo);
  });

  it('cancelPendingCapture discards an unflushed debounced capture', () => {
    const { object } = createShapeElement({ x: 0, y: 0 });
    harness.canvas.add(object);
    harness.history.scheduleCapture();
    harness.history.cancelPendingCapture();
    vi.advanceTimersByTime(500);
    expect(harness.history.pastSize()).toBe(1);
  });

  it('withSuspended prevents captures triggered inside the callback', async () => {
    vi.useRealTimers();
    await harness.history.withSuspended(async () => {
      const { object } = createShapeElement({ x: 0, y: 0 });
      harness.canvas.add(object);
      harness.history.scheduleCapture();
      harness.history.flush();
    });
    expect(harness.history.pastSize()).toBe(1);
  });
});
