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
 * Phase 8 — PlaylistRunner.seekTo (clock-sync correction) + setInitialIndex
 * (epoch seeding). The renderer is mocked; these tests assert which item is
 * on screen after a seek and that the auto-advance reschedules from the
 * sought item, not the original one.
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

import { PlaylistRunner } from '../PlaylistRunner';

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
      placements: [],
    },
    durationSeconds,
    transition: { type: 'none', durationMs: 0 },
  };
}

function makePlaylist(specs: Array<[string, number | null]>): ResolvedPlaylist {
  return {
    id: 'pl-1',
    name: 'pl',
    defaults: { itemDurationSeconds: 10, transition: { type: 'fade', durationMs: 0 } },
    items: specs.map(([id, d]) => makeItem(id, d)),
  } as unknown as ResolvedPlaylist;
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

describe('PlaylistRunner.seekTo', () => {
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

  it('jumps to the requested item', async () => {
    runner.apply(makePlaylist([['A', 10], ['B', 10], ['C', 10]]));
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');

    runner.seekTo(2, { crossfade: 250 });
    await flush();
    expect(runner.getCurrentItemId()).toBe('C');
    expect(runner.getCurrentIndex()).toBe(2);
  });

  it('clamps an out-of-range index into the playlist (wraps)', async () => {
    runner.apply(makePlaylist([['A', 10], ['B', 10], ['C', 10]]));
    await flush();
    // index 5 over a length-3 playlist -> 5 % 3 = 2 -> C.
    runner.seekTo(5, { crossfade: 250 });
    await flush();
    expect(runner.getCurrentItemId()).toBe('C');
    expect(runner.getCurrentIndex()).toBe(2);
  });

  it('handles a negative index by wrapping into range', async () => {
    runner.apply(makePlaylist([['A', 10], ['B', 10], ['C', 10]]));
    await flush();
    // -1 -> length-1 -> C.
    runner.seekTo(-1, { crossfade: 250 });
    await flush();
    expect(runner.getCurrentItemId()).toBe('C');
  });

  it('reschedules the auto-advance from the SOUGHT item', async () => {
    runner.apply(makePlaylist([['A', 10], ['B', 10], ['C', 10]]));
    await flush();
    runner.seekTo(1, { crossfade: 250 }); // -> B (10s item)
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');

    // After B's 10s, it must advance to C — proving the timer was rescheduled
    // for B, not left pointing at A's original schedule.
    await vi.advanceTimersByTimeAsync(10_000);
    await flush();
    expect(runner.getCurrentItemId()).toBe('C');
  });

  it('is safe under rapid repeated seeks (no orphan layers)', async () => {
    runner.apply(makePlaylist([['A', 10], ['B', 10], ['C', 10]]));
    await flush();
    runner.seekTo(1, { crossfade: 250 });
    runner.seekTo(2, { crossfade: 250 });
    runner.seekTo(0, { crossfade: 250 });
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    // Exactly one playlist-item layer remains mounted.
    const layers = mount.querySelectorAll('[data-sc-role="playlist-item"]');
    expect(layers).toHaveLength(1);
  });

  it('is a no-op after dispose', async () => {
    runner.apply(makePlaylist([['A', 10], ['B', 10]]));
    await flush();
    runner.dispose();
    expect(() => runner.seekTo(1, { crossfade: 250 })).not.toThrow();
  });
});

describe('PlaylistRunner.setInitialIndex', () => {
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

  it('starts at the seeded index on the first apply', async () => {
    runner.setInitialIndex(2);
    runner.apply(makePlaylist([['A', 10], ['B', 10], ['C', 10]]));
    await flush();
    expect(runner.getCurrentItemId()).toBe('C');
    expect(runner.getCurrentIndex()).toBe(2);
  });

  it('wraps an out-of-range seed and is consumed once', async () => {
    runner.setInitialIndex(4); // 4 % 3 = 1 -> B
    runner.apply(makePlaylist([['A', 10], ['B', 10], ['C', 10]]));
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');
  });

  it('exposes elapsed time for the mounted item', async () => {
    runner.apply(makePlaylist([['A', 10]]));
    await flush();
    const elapsed = runner.getItemElapsedMs();
    expect(elapsed).not.toBeNull();
    expect(elapsed!).toBeGreaterThanOrEqual(0);
  });
});

describe('PlaylistRunner.setInitialOffset (global-clock in-item seed)', () => {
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

  it('back-dates the seeded item and shortens only its first advance', async () => {
    runner.setInitialIndex(0);
    runner.setInitialOffset(7000); // already 7s into a 10s item
    runner.apply(makePlaylist([['A', 10], ['B', 10]]));
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
    // The mounted item is treated as already 7s in (back-dated start).
    expect(runner.getItemElapsedMs()).toBe(7000);

    // First advance fires after the REMAINING 3s, not the full 10s.
    await vi.advanceTimersByTimeAsync(3000);
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');

    // Offset is consumed once: B holds its FULL 10s, then wraps to A.
    await vi.advanceTimersByTimeAsync(9000);
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');
    await vi.advanceTimersByTimeAsync(1000);
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');
  });

  it('ignores a negative offset (no back-dating)', async () => {
    runner.setInitialIndex(0);
    runner.setInitialOffset(-500);
    runner.apply(makePlaylist([['A', 10]]));
    await flush();
    expect(runner.getItemElapsedMs()).toBe(0);
  });
});
