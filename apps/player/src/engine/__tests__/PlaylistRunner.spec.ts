import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { ResolvedPlaylist } from '@vewport/shared-types';

/**
 * "Like a TV: the program can change but the stream never restarts."
 *
 * The renderer is mocked — these tests assert PlaylistRunner's
 * reconciliation logic (which item is on screen after an edit), not
 * pixels. The regression guarded here: when the *currently-playing*
 * item is deleted from the playlist, playback must continue from the
 * slot it vacated, never snap back to item 0.
 */

vi.mock('@vewport/renderer', () => ({
  // CompositionRenderer now delegates to the shared renderCompositionToDOM.
  // Inert handle that still appends/removes a composition-root so the runner's
  // layer lifecycle is exercised without real placement rendering.
  renderCompositionToDOM: vi.fn((_composition, mount) => {
    const root = document.createElement('div');
    root.dataset['scRole'] = 'composition-root';
    mount.appendChild(root);
    return {
      apply: vi.fn(),
      replayMedia: vi.fn(),
      getPlacementCount: vi.fn(() => 0),
      dispose: vi.fn(() => {
        if (root.parentNode) root.parentNode.removeChild(root);
      }),
    };
  }),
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
  runTransition: vi.fn(() => Promise.resolve()),
}));

// Imported after the mock is registered.
import { PlaylistRunner } from '../PlaylistRunner';

/**
 * Phase 4: a playlist item's content unit is a Composition. Each item here
 * wraps a single full-bleed design placement (the legacy single-design
 * shape the server wraps server-side), so the reconciliation assertions
 * below are unchanged from the design era.
 */
function makeItem(id: string, durationSeconds: number | null) {
  return {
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
          content: { kind: 'design', designId: 'd-' + id, design: { id: 'd-' + id } },
        },
      ],
    },
    durationSeconds,
    transition: { type: 'none', durationMs: 0 },
  };
}

function makePlaylist(ids: string[]): ResolvedPlaylist {
  return {
    items: ids.map((id) => makeItem(id, 10)),
  } as unknown as ResolvedPlaylist;
}

function makePlaylistD(
  specs: Array<[string, number | null]>,
): ResolvedPlaylist {
  return {
    items: specs.map(([id, durationSeconds]) => makeItem(id, durationSeconds)),
  } as unknown as ResolvedPlaylist;
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

describe('PlaylistRunner reconciliation', () => {
  let mount: HTMLElement;
  let runner: PlaylistRunner;

  beforeEach(() => {
    vi.useFakeTimers();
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

  it('starts at the first item', async () => {
    runner.apply(makePlaylist(['A', 'B', 'C']));
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    expect(runner.getCurrentIndex()).toBe(0);
  });

  it('keeps the on-screen item mounted when a different item is removed', async () => {
    runner.apply(makePlaylist(['A', 'B', 'C']));
    await flush();
    // Remove C while A is on screen — A must stay.
    runner.apply(makePlaylist(['A', 'B']));
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
  });

  it('continues forward (does NOT restart at 0) when the on-screen item is deleted', async () => {
    runner.apply(makePlaylist(['A', 'B', 'C']));
    await flush();
    // Advance to B (durationSeconds = 10s).
    await vi.advanceTimersByTimeAsync(10_000);
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');
    expect(runner.getCurrentIndex()).toBe(1);

    // Delete B (the on-screen item). New playlist [A, C]: the slot B
    // vacated (index 1) now holds C. The stream must move to C, never
    // jump back to A.
    runner.apply(makePlaylist(['A', 'C']));
    await flush();
    expect(runner.getCurrentItemId()).toBe('C');
    expect(runner.getCurrentItemId()).not.toBe('A');
    expect(runner.getCurrentIndex()).toBe(1);
  });

  it('holds an unbounded (null duration) item — never auto-advances', async () => {
    runner.apply(makePlaylistD([['A', null], ['B', 10]]));
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    // A minute of wall-clock passes — an unbounded item must stay put;
    // only a schedule/playlist change moves the program on.
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    // A program change (apply) still moves it forward.
    runner.apply(makePlaylistD([['B', 10]]));
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');
  });

  it('treats a non-positive duration as unbounded (hold)', async () => {
    runner.apply(makePlaylistD([['A', 0], ['B', 10]]));
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
  });

  it('clamps to the last item when the deleted on-screen item was last', async () => {
    runner.apply(makePlaylist(['A', 'B', 'C']));
    await flush();
    await vi.advanceTimersByTimeAsync(10_000); // -> B
    await flush();
    await vi.advanceTimersByTimeAsync(10_000); // -> C (index 2)
    await flush();
    expect(runner.getCurrentItemId()).toBe('C');

    // Delete C (last, on screen). New [A, B]: clamp to index 1 -> B,
    // not a restart at A.
    runner.apply(makePlaylist(['A', 'B']));
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');
    expect(runner.getCurrentItemId()).not.toBe('A');
  });
});
