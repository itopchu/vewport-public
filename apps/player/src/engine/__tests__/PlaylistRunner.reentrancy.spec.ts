import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import type { ResolvedPlaylist } from '@vewport/shared-types';

/**
 * PlaylistRunner re-entrancy guard.
 *
 * `playItemAt` awaits the (async) transition, but ContentRenderer calls
 * `apply()` synchronously on every socket `content:updated` /
 * `config:updated`. If a playlist edit that drops the on-screen item
 * lands mid-transition, `apply()`'s resume branch starts a second
 * `playItemAt` while the first is still awaiting. Before the fix both
 * committed — disposing each other's handle and leaving an orphaned
 * `playlist-item` layer in the mount that nothing ever removed (a DOM
 * leak accumulating on a 24/7 screen).
 *
 * `runTransition` is deferred-gated here so the test can hold a swap
 * open and fire the conflicting `apply()` exactly in the window the bug
 * lived in. The renderer is otherwise mocked (logic, not pixels).
 */

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}
function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const transitionGates: Array<Deferred<void>> = [];
interface FakeHandle {
  root: HTMLElement;
  dispose: Mock;
}
const handles: FakeHandle[] = [];
// CompositionRenderer now delegates to the shared renderCompositionToDOM, so a
// per-item handle is what PlaylistRunner builds + disposes (one per layer). The
// stub registers each handle so the orphan-layer / disposal-count assertions
// track the composition handle's lifecycle exactly as they tracked the design
// handle before the renderer extraction.
const renderCompositionToDOM = vi.fn(
  (_composition: unknown, mount: HTMLElement): FakeHandle => {
    const root = document.createElement('div');
    root.dataset['scRole'] = 'composition-root';
    mount.appendChild(root);
    const handle: FakeHandle = {
      root,
      dispose: vi.fn(() => {
        if (root.parentNode) root.parentNode.removeChild(root);
      }),
    };
    handles.push(handle);
    return handle;
  },
);
vi.mock('@vewport/renderer', () => ({
  renderCompositionToDOM: (composition: unknown, mount: HTMLElement) =>
    renderCompositionToDOM(composition, mount),
  ensureFontsReady: vi.fn(() => Promise.resolve()),
  renderDesignToDOM: vi.fn(() => ({
    stage: document.createElement('div'),
    dispose: vi.fn(),
    update: vi.fn(),
    getElementById: vi.fn(() => null),
  })),
  renderLivestreamToDOM: vi.fn(() => ({
    el: document.createElement('div'),
    dispose: vi.fn(),
  })),
  runTransition: vi.fn(() => {
    const d = deferred<void>();
    transitionGates.push(d);
    return d.promise;
  }),
}));

import { PlaylistRunner } from '../PlaylistRunner';

/**
 * Phase 4: each item wraps a single full-bleed design placement in a
 * Composition. PlaylistRunner builds exactly one CompositionRenderer (one
 * `renderCompositionToDOM` call) per item layer, so the handle-count /
 * orphan-layer assertions below are preserved 1:1 from the design era — they
 * now track the composition handle rather than the design handle.
 */
function makePL(ids: string[], durationSeconds = 1): ResolvedPlaylist {
  return {
    items: ids.map((id) => ({
      id,
      compositionId: 'c-' + id,
      composition: {
        id: 'c-' + id,
        name: 'comp-' + id,
        canvasW: 1920,
        canvasH: 1080,
        backgroundColor: null,
        placements: [
          {
            id: 'p-' + id,
            transform: { x: 0, y: 0, w: 1920, h: 1080, zIndex: 0 },
            fitMode: 'contain',
            content: {
              kind: 'design',
              designId: 'd-' + id,
              design: { id: 'd-' + id },
            },
          },
        ],
      },
      durationSeconds,
      transition: { type: 'fade', durationMs: 100 },
    })),
  } as unknown as ResolvedPlaylist;
}

const layers = (m: HTMLElement): NodeListOf<Element> =>
  m.querySelectorAll('[data-sc-role="playlist-item"]');
const disposedCount = (): number =>
  handles.filter((h) => h.dispose.mock.calls.length > 0).length;

describe('PlaylistRunner re-entrancy', () => {
  let mount: HTMLElement;
  let runner: PlaylistRunner;

  // Drain: release every transition gate and let microtasks/timers run
  // until the serialized chain settles (re-resolving is a no-op).
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 25; i += 1) {
      transitionGates.forEach((g) => g.resolve());
      await vi.advanceTimersByTimeAsync(0);
      for (let j = 0; j < 4; j += 1) await Promise.resolve();
    }
  };

  beforeEach(() => {
    vi.useFakeTimers();
    transitionGates.length = 0;
    handles.length = 0;
    renderCompositionToDOM.mockClear();
    mount = document.createElement('div');
    document.body.appendChild(mount);
    runner = new PlaylistRunner({ mount });
  });

  afterEach(() => {
    runner.dispose();
    mount.remove();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('a playlist edit dropping the on-screen item mid-transition leaves no orphan layer', async () => {
    runner.apply(makePL(['A', 'B', 'C']));
    await settle(); // A committed and on screen
    expect(runner.getCurrentItemId()).toBe('A');
    expect(layers(mount)).toHaveLength(1);

    // Advance toward B; B's transition hangs (gate not released yet).
    await vi.advanceTimersByTimeAsync(1000);
    for (let j = 0; j < 4; j += 1) await Promise.resolve();
    // B is mid-transition; on-screen item is still A (B not committed).
    expect(runner.getCurrentItemId()).toBe('A');
    const callsBeforeEdit = renderCompositionToDOM.mock.calls.length;

    // Operator deletes A (the on-screen item) → resume branch fires a
    // SECOND playItemAt while B's transition is still in flight.
    runner.apply(makePL(['B', 'C']));
    await settle();

    // Exactly one live layer (pre-fix: 2 — B's was orphaned forever).
    expect(layers(mount)).toHaveLength(1);
    expect(runner.getCurrentItemId()).toBe('B');
    // Every superseded/replaced handle was disposed; exactly one (the
    // on-screen survivor) is still live.
    expect(renderCompositionToDOM.mock.calls.length).toBeGreaterThan(
      callsBeforeEdit,
    );
    expect(disposedCount()).toBe(handles.length - 1);
  });

  it('does not double-advance after a superseded swap collapses', async () => {
    runner.apply(makePL(['A', 'B', 'C']));
    await settle();
    await vi.advanceTimersByTimeAsync(1000); // advance → B mid-transition
    for (let j = 0; j < 4; j += 1) await Promise.resolve();
    runner.apply(makePL(['B', 'C'])); // drop on-screen A → resume
    await settle();

    expect(layers(mount)).toHaveLength(1);
    const callsAfterCollapse = renderCompositionToDOM.mock.calls.length;

    // One scheduled advance only: a single new item, not two.
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(renderCompositionToDOM.mock.calls.length).toBe(
      callsAfterCollapse + 1,
    );
    expect(layers(mount)).toHaveLength(1);
  });

  it('dispose() mid-transition tears down cleanly (no orphan, no late mount)', async () => {
    runner.apply(makePL(['A', 'B', 'C']));
    await settle();
    await vi.advanceTimersByTimeAsync(1000); // B mid-transition
    for (let j = 0; j < 4; j += 1) await Promise.resolve();
    const callsAtDispose = renderCompositionToDOM.mock.calls.length;

    runner.dispose();
    await settle(); // B's transition resolves *after* dispose

    expect(layers(mount)).toHaveLength(0);
    expect(disposedCount()).toBe(handles.length); // everything released
    expect(renderCompositionToDOM.mock.calls.length).toBe(callsAtDispose); // no late mount
  });
});
