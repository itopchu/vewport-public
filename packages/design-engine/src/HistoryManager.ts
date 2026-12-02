import type * as fabric from 'fabric';
import {
  DEFAULT_HISTORY_DEBOUNCE_MS,
  DEFAULT_HISTORY_LIMIT,
} from '@vewport/shared-types';

import type { TypedEventBus } from './events';

export interface HistoryManagerOptions {
  limit?: number;
  debounceMs?: number;
  now?: () => number;
  /**
   * Optional delegate that augments each snapshot with additional
   * out-of-canvas state (e.g. the animation spec map). Return any
   * JSON-serialisable payload; the returned value is included verbatim
   * in the snapshot string.
   */
  captureExtra?: () => unknown;
  /**
   * Counterpart to `captureExtra` — invoked inside `withSuspended` on
   * undo/redo with whatever `captureExtra` returned at snapshot time.
   * Implementations must be deterministic and synchronous so the
   * animation / side-channel state is restored before `restore()`
   * completes.
   */
  restoreExtra?: (payload: unknown) => void;
}

interface HistoryEntry {
  snapshot: string;
  at: number;
}

interface SnapshotPayload {
  canvas: unknown;
  extra: unknown;
}

/**
 * Bounded undo/redo stack. Snapshots are the canvas's serialized JSON
 * captured from the `canvas:modified` signal (debounced 300 ms by
 * default). Selection-only events never reach this class — wiring at
 * the DesignEngine level routes only mutation events here.
 */
export class HistoryManager {
  private readonly limit: number;
  private readonly debounceMs: number;
  private readonly now: () => number;
  private readonly captureExtra: (() => unknown) | null;
  private readonly restoreExtra: ((payload: unknown) => void) | null;

  private past: HistoryEntry[] = [];
  private future: HistoryEntry[] = [];
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private suspended = false;

  constructor(
    private readonly canvas: fabric.Canvas,
    private readonly bus: TypedEventBus,
    options: HistoryManagerOptions = {},
  ) {
    this.limit = options.limit ?? DEFAULT_HISTORY_LIMIT;
    this.debounceMs = options.debounceMs ?? DEFAULT_HISTORY_DEBOUNCE_MS;
    this.now = options.now ?? (() => Date.now());
    this.captureExtra = options.captureExtra ?? null;
    this.restoreExtra = options.restoreExtra ?? null;
  }

  /**
   * Captures an initial snapshot so the first mutation has a "before"
   * state to return to. Call once after the canvas is populated
   * (typically right after construction or deserialize).
   */
  reset(): void {
    this.cancelPendingCapture();
    this.past = [{ snapshot: this.snapshot(), at: this.now() }];
    this.future = [];
    this.bus.emit('history:changed');
  }

  /**
   * Schedule a snapshot capture. Coalesces bursts of changes into one
   * history entry per `debounceMs` window.
   */
  scheduleCapture(): void {
    if (this.suspended) {
      return;
    }
    if (this.pendingTimer !== null) {
      clearTimeout(this.pendingTimer);
    }
    this.pendingTimer = setTimeout(() => {
      this.pendingTimer = null;
      this.commitCapture();
    }, this.debounceMs);
  }

  /**
   * Commit the current canvas state as a new history entry without
   * waiting for the debounce timer.
   */
  flush(): void {
    if (this.pendingTimer !== null) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    this.commitCapture();
  }

  private commitCapture(): void {
    if (this.suspended) {
      return;
    }
    const snapshot = this.snapshot();
    const previous = this.past[this.past.length - 1];
    if (previous && previous.snapshot === snapshot) {
      return;
    }
    this.past.push({ snapshot, at: this.now() });
    if (this.past.length > this.limit) {
      this.past.splice(0, this.past.length - this.limit);
    }
    this.future = [];
    this.bus.emit('history:changed');
  }

  canUndo(): boolean {
    return this.past.length > 1;
  }

  canRedo(): boolean {
    return this.future.length > 0;
  }

  async undo(): Promise<void> {
    this.cancelPendingCapture();
    if (!this.canUndo()) {
      return;
    }
    const current = this.past.pop();
    if (!current) {
      return;
    }
    this.future.push(current);
    const target = this.past[this.past.length - 1];
    if (!target) {
      this.past.push(current);
      this.future.pop();
      return;
    }
    await this.restore(target.snapshot);
    this.bus.emit('history:changed');
  }

  async redo(): Promise<void> {
    this.cancelPendingCapture();
    if (!this.canRedo()) {
      return;
    }
    const entry = this.future.pop();
    if (!entry) {
      return;
    }
    this.past.push(entry);
    await this.restore(entry.snapshot);
    this.bus.emit('history:changed');
  }

  /** Number of entries currently on the past stack, including the current state. */
  pastSize(): number {
    return this.past.length;
  }

  /** Number of entries on the future/redo stack. */
  futureSize(): number {
    return this.future.length;
  }

  cancelPendingCapture(): void {
    if (this.pendingTimer !== null) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
  }

  /**
   * Run `fn` without recording any history entries it triggers.
   * Used by `restore()` so re-hydrating the canvas does not pollute
   * the stack.
   */
  async withSuspended<T>(fn: () => T | Promise<T>): Promise<T> {
    const wasSuspended = this.suspended;
    this.suspended = true;
    try {
      return await fn();
    } finally {
      this.suspended = wasSuspended;
    }
  }

  private snapshot(): string {
    const payload: SnapshotPayload = {
      canvas: this.canvas.toObject(['data']),
      extra: this.captureExtra ? this.captureExtra() : null,
    };
    return JSON.stringify(payload);
  }

  private async restore(snapshot: string): Promise<void> {
    await this.withSuspended(async () => {
      const parsed = JSON.parse(snapshot) as SnapshotPayload;
      // Session 6.4 Track C — Fabric's `loadFromJSON` typing accepts
      // `string | Record<string, any>`; our snapshot payload stores the
      // canvas as `unknown` so downstream code never assumes a shape.
      // Narrow here before handing off so we keep strict typing end
      // to end.
      const canvasPayload = parsed.canvas;
      if (
        typeof canvasPayload !== 'string' &&
        (canvasPayload === null || typeof canvasPayload !== 'object')
      ) {
        throw new Error(
          'HistoryManager.restore: snapshot.canvas is neither a JSON string nor an object',
        );
      }
      await this.canvas.loadFromJSON(
        canvasPayload as string | Record<string, unknown>,
      );
      this.canvas.requestRenderAll();
      if (this.restoreExtra) {
        this.restoreExtra(parsed.extra);
      }
    });
  }
}
