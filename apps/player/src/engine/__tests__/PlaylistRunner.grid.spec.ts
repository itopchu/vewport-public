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
 * Sprint-2 items 2.1 + 2.2 — epoch-grid self-correcting advance + clock-jump
 * reseed.
 *
 * The contract under test:
 *   2.1 With a bound `syncEpochMs`, every advance timer is armed for the
 *       REMAINDER of the current item on the shared grid (read live via
 *       `playlistPositionAt(items, epoch, Date.now() + clockOffset)`), so
 *       transition time / late fires shorten the NEXT arm instead of
 *       accumulating — same-playlist screens stay boundary-aligned forever.
 *       FALLBACK: an unbounded/zero-duration item (no deterministic period)
 *       or a missing epoch keeps the legacy relative free-run byte-identical.
 *   2.2 `onClockOffsetChanged()` re-aligns to the grid only when the
 *       filtered offset shifted > 500ms since the last grid arm (wrong item →
 *       seekTo via the runner's own transition path; same item → re-arm the
 *       pending timer). Shifts < 100ms are ignored; 100–500ms ride until the
 *       next boundary arm absorbs them.
 *
 * Fake timers with a pinned system time (mirrors
 * PlayerEngine.schedule-boundary.spec.ts); the renderer is mocked with a
 * transition whose duration is controlled per-test so grid absorption of a
 * real 400ms transition can be asserted.
 */

/** Fake-time transition duration the mocked runTransition consumes. */
let transitionMs = 0;

vi.mock('@vewport/renderer', () => ({
  renderCompositionToDOM: vi.fn((_composition: unknown, mount: HTMLElement) => {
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
  runTransition: vi.fn(() =>
    transitionMs > 0
      ? new Promise<void>((resolve) => {
          window.setTimeout(resolve, transitionMs);
        })
      : Promise.resolve(),
  ),
}));

import { runTransition } from '@vewport/renderer';
import { PlaylistRunner } from '../PlaylistRunner';

function makeItem(id: string, durationSeconds: number | null): unknown {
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

/** Pinned wall-clock origin for every test — also used as the sync epoch. */
const T0 = 1_700_000_000_000;

describe('PlaylistRunner epoch-grid advance (Sprint 2.1)', () => {
  let mount: HTMLElement;
  let runner: PlaylistRunner;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    transitionMs = 0;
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

  it('stays on the shared grid across 12 advances with a 400ms transition (zero cumulative drift)', async () => {
    transitionMs = 400;
    runner.setSyncEpoch(T0);
    runner.apply(makePlaylist([['A', 10], ['B', 10], ['C', 10]]));
    await vi.advanceTimersByTimeAsync(400); // initial mount transition
    await flush();
    expect(runner.getCurrentIndex()).toBe(0);

    // Each cycle: 9_600ms to the exact grid boundary (the arm was shortened
    // by the 400ms the transition consumed), then 400ms of transition. Under
    // legacy free-run the boundary would slip 400ms per advance and the index
    // assertions would fail from the very first iteration.
    for (let k = 1; k <= 12; k += 1) {
      await vi.advanceTimersByTimeAsync(9_600);
      await vi.advanceTimersByTimeAsync(400);
      await flush();
      expect(runner.getCurrentIndex()).toBe(k % 3);
    }
    // 12 advances consumed EXACTLY 12 × 10s of wall clock after the initial
    // transition — the grid absorbed every per-advance transition.
    expect(Date.now() - T0).toBe(400 + 12 * 10_000);
  });

  it('a late fire shortens the NEXT arm instead of accumulating', async () => {
    runner.setSyncEpoch(T0);
    runner.apply(makePlaylist([['A', 10], ['B', 10], ['C', 10]]));
    await flush();
    expect(runner.getCurrentIndex()).toBe(0);

    // Simulate a CPU stall: the wall clock runs 3s ahead of the armed timer,
    // so the boundary fires at wall +13_000 instead of +10_000.
    await vi.advanceTimersByTimeAsync(9_000);
    vi.setSystemTime(T0 + 12_000);
    await vi.advanceTimersByTimeAsync(1_000);
    await flush();
    expect(runner.getCurrentIndex()).toBe(1);

    // Self-correction: B's arm is the grid remainder (20_000 − 13_000 =
    // 7_000ms), NOT a relative full 10_000 — the lateness is absorbed once.
    await vi.advanceTimersByTimeAsync(6_999);
    await flush();
    expect(runner.getCurrentIndex()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(runner.getCurrentIndex()).toBe(2);
  });

  it('an unbounded item keeps legacy free-run (fallback condition)', async () => {
    // If the grid applied, A's first arm would be the 6_500ms remainder of
    // this epoch — the full 10_000ms relative fire proves the fallback.
    runner.setSyncEpoch(T0 - 3_500);
    runner.apply(makePlaylist([['A', 10], ['B', null]]));
    await flush();
    expect(runner.getCurrentIndex()).toBe(0);

    await vi.advanceTimersByTimeAsync(6_500);
    await flush();
    expect(runner.getCurrentIndex()).toBe(0); // grid did NOT arm
    await vi.advanceTimersByTimeAsync(3_500);
    await flush();
    expect(runner.getCurrentIndex()).toBe(1); // legacy relative 10s

    // The unbounded item holds forever: no auto-advance timer at all.
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(runner.getCurrentIndex()).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('no epoch → byte-identical relative arming (boundaries slip by the transition)', async () => {
    transitionMs = 400;
    runner.apply(makePlaylist([['A', 10], ['B', 10]]));
    await vi.advanceTimersByTimeAsync(400); // commit A at +400
    await flush();
    expect(runner.getCurrentIndex()).toBe(0);

    // Legacy contract: a relative FULL 10_000ms from commit, so the fire
    // lands at +10_400 and the next commit at +10_800 — the slip is the
    // documented free-run behaviour and must be preserved exactly.
    await vi.advanceTimersByTimeAsync(9_999);
    await flush();
    expect(runner.getCurrentIndex()).toBe(0);
    await vi.advanceTimersByTimeAsync(1); // fire at +10_400
    await vi.advanceTimersByTimeAsync(400); // commit at +10_800
    await flush();
    expect(runner.getCurrentIndex()).toBe(1);

    // And the slip repeats identically on the next cycle.
    await vi.advanceTimersByTimeAsync(9_999);
    await flush();
    expect(runner.getCurrentIndex()).toBe(1);
    await vi.advanceTimersByTimeAsync(401);
    await flush();
    expect(runner.getCurrentIndex()).toBe(0);
  });

  it('single-item playlist: one grid arm per cycle, no timer churn', async () => {
    runner.setSyncEpoch(T0);
    runner.apply(makePlaylist([['A', 10]]));
    await flush();
    expect(runner.getCurrentIndex()).toBe(0);
    expect(vi.getTimerCount()).toBe(1);

    for (let cycle = 1; cycle <= 3; cycle += 1) {
      await vi.advanceTimersByTimeAsync(9_999);
      await flush();
      // Mid-cycle: exactly one mounted layer and exactly one pending timer —
      // no 250ms-floor churn, no stacked re-arms.
      expect(
        mount.querySelectorAll('[data-sc-role="playlist-item"]'),
      ).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(1); // cycle boundary re-commit
      await flush();
      expect(runner.getCurrentIndex()).toBe(0);
      expect(runner.getCurrentItemId()).toBe('A');
    }
    expect(
      mount.querySelectorAll('[data-sc-role="playlist-item"]'),
    ).toHaveLength(1);
  });
});

describe('PlaylistRunner.onClockOffsetChanged (Sprint 2.2 clock-jump reseed)', () => {
  let mount: HTMLElement;
  let runner: PlaylistRunner;
  let clockOffsetMs = 0;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    transitionMs = 0;
    clockOffsetMs = 0;
    mount = document.createElement('div');
    document.body.appendChild(mount);
    runner = new PlaylistRunner({
      mount,
      getClockOffsetMs: () => clockOffsetMs,
    });
  });

  afterEach(() => {
    runner.dispose();
    mount.remove();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  async function mountThreeItemGrid(): Promise<void> {
    runner.setSyncEpoch(T0);
    runner.apply(makePlaylist([['A', 10], ['B', 10], ['C', 10]]));
    await flush();
    expect(runner.getCurrentIndex()).toBe(0);
  }

  it('ignores a shift below the 100ms noise band', async () => {
    await mountThreeItemGrid();
    await vi.advanceTimersByTimeAsync(2_000);

    clockOffsetMs = 80;
    runner.onClockOffsetChanged();
    await flush();
    expect(runner.getCurrentIndex()).toBe(0);

    // The pending arm was NOT re-armed: it still fires at +10_000, not at
    // the offset-adjusted grid remainder (+9_920).
    await vi.advanceTimersByTimeAsync(7_999);
    await flush();
    expect(runner.getCurrentIndex()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(runner.getCurrentIndex()).toBe(1);
  });

  it('rides a 100–500ms shift (next boundary arm absorbs it, no mid-item churn)', async () => {
    await mountThreeItemGrid();
    await vi.advanceTimersByTimeAsync(2_000);

    clockOffsetMs = 300;
    runner.onClockOffsetChanged();
    await flush();
    expect(runner.getCurrentIndex()).toBe(0);

    // Still the original +10_000 fire (a re-arm would land at +9_700)…
    await vi.advanceTimersByTimeAsync(7_999);
    await flush();
    expect(runner.getCurrentIndex()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(runner.getCurrentIndex()).toBe(1);
  });

  it('re-arms the pending timer on a >500ms shift landing in the SAME item', async () => {
    await mountThreeItemGrid();
    await vi.advanceTimersByTimeAsync(2_000);

    clockOffsetMs = 2_500; // server-now = 4_500 → still item A, 4.5s in
    runner.onClockOffsetChanged();
    await flush();
    expect(runner.getCurrentIndex()).toBe(0); // same item — no seek
    expect(runner.getItemElapsedMs()).toBe(4_500); // back-dated to grid phase

    // The pending advance was re-armed to the grid remainder (5_500ms),
    // firing at server 10_000 = local 7_500.
    await vi.advanceTimersByTimeAsync(5_499);
    await flush();
    expect(runner.getCurrentIndex()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(runner.getCurrentIndex()).toBe(1);
  });

  it('seeks with the runner transition machinery on a >500ms shift landing in a DIFFERENT item', async () => {
    await mountThreeItemGrid();
    await vi.advanceTimersByTimeAsync(2_000);

    clockOffsetMs = 14_000; // server-now = 16_000 → item B, 6s in
    runner.onClockOffsetChanged();
    await flush();
    expect(runner.getCurrentIndex()).toBe(1);
    // Exactly one layer survives the corrective seek (no orphan layers).
    expect(
      mount.querySelectorAll('[data-sc-role="playlist-item"]'),
    ).toHaveLength(1);

    // And the corrected item advances on the GRID: server 20_000 is 4_000
    // local ms away, not a relative full 10_000.
    await vi.advanceTimersByTimeAsync(3_999);
    await flush();
    expect(runner.getCurrentIndex()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(runner.getCurrentIndex()).toBe(2);
  });

  it('back-dates the notional start when the realign lands on a DIFFERENT item (elapsed == grid offset)', async () => {
    await mountThreeItemGrid();
    await vi.advanceTimersByTimeAsync(2_000);

    clockOffsetMs = 14_000; // server-now = 16_000 → item B, 6s in
    runner.onClockOffsetChanged();
    await flush();
    expect(runner.getCurrentIndex()).toBe(1);
    // REGRESSION (review nit): the corrective seek used to leave
    // currentItemStartedAtMs at the commit instant (elapsed 0), asymmetric
    // with the same-item branch that back-dates. The grid offset must be
    // threaded through the seek so both realign branches leave the same
    // notional start.
    expect(runner.getItemElapsedMs()).toBe(6_000);
  });

  it('is a no-op without an epoch (free-run runner)', async () => {
    runner.apply(makePlaylist([['A', 10], ['B', 10], ['C', 10]]));
    await flush();
    await vi.advanceTimersByTimeAsync(2_000);

    clockOffsetMs = 5_000;
    runner.onClockOffsetChanged();
    await flush();
    expect(runner.getCurrentIndex()).toBe(0);

    // Legacy relative fire at +10_000, untouched.
    await vi.advanceTimersByTimeAsync(7_999);
    await flush();
    expect(runner.getCurrentIndex()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(runner.getCurrentIndex()).toBe(1);
  });
});

describe('PlaylistRunner grid early/late disambiguation + stall convergence (review fixes)', () => {
  let mount: HTMLElement;
  let runner: PlaylistRunner;
  let clockOffsetMs = 0;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    transitionMs = 0;
    clockOffsetMs = 0;
    mount = document.createElement('div');
    document.body.appendChild(mount);
    runner = new PlaylistRunner({
      mount,
      getClockOffsetMs: () => clockOffsetMs,
    });
  });

  afterEach(() => {
    runner.dispose();
    mount.remove();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('2-item playlist: an 80ms offset drop at the boundary never re-commits the previous item', async () => {
    runner.setSyncEpoch(T0);
    runner.apply(makePlaylist([['A', 10], ['B', 10]]));
    await flush();
    expect(runner.getCurrentIndex()).toBe(0);

    // Mid-item the filtered offset drops below the 100ms ignore band — it is
    // never signalled; the next grid arm just reads it passively.
    await vi.advanceTimersByTimeAsync(5_000);
    clockOffsetMs = -80;
    await vi.advanceTimersByTimeAsync(5_000); // A's timer fires at local 10_000
    await flush();
    // B commits; server-now reads 9_920 — 80ms BEFORE the A→B boundary. With
    // len=2 the slot behind us aliases nextIndex: the old code misread this
    // as LATE, armed the 250ms floor and re-committed A (backwards flash).
    expect(runner.getCurrentIndex()).toBe(1);
    expect(runner.getCurrentItemId()).toBe('B');

    // REGRESSION: no backwards re-commit at (or after) the 250ms floor.
    await vi.advanceTimersByTimeAsync(1_000);
    await flush();
    expect(runner.getCurrentIndex()).toBe(1);
    expect(runner.getCurrentItemId()).toBe('B');

    // EARLY classification: the arm is the previous slot's residue (80ms) +
    // B's full 10_000, landing exactly on the start of A's next grid slot
    // (server 20_000 = local 20_080).
    await vi.advanceTimersByTimeAsync(9_079); // local 20_079
    await flush();
    expect(runner.getCurrentIndex()).toBe(1);
    await vi.advanceTimersByTimeAsync(1); // local 20_080 = server 20_000
    await flush();
    expect(runner.getCurrentIndex()).toBe(0);

    // Fully converged: A's own arm is the plain grid remainder — the next
    // boundary (server 30_000 = local 30_080) commits B on time.
    await vi.advanceTimersByTimeAsync(9_999);
    await flush();
    expect(runner.getCurrentIndex()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(runner.getCurrentIndex()).toBe(1);
  });

  it('1-item playlist: a small negative offset shift arms remainder + full slot — no 250ms churn', async () => {
    const runTransitionMock = vi.mocked(runTransition);
    runner.setSyncEpoch(T0);
    runner.apply(makePlaylist([['A', 10]]));
    await flush();
    const mountCommits = runTransitionMock.mock.calls.length;
    expect(mountCommits).toBe(1);

    await vi.advanceTimersByTimeAsync(5_000);
    clockOffsetMs = -80;
    await vi.advanceTimersByTimeAsync(5_000); // boundary fire at local 10_000
    await flush();
    // The boundary re-commit itself is expected (single item loops)…
    expect(runTransitionMock.mock.calls.length).toBe(mountCommits + 1);

    // REGRESSION: server-now read 9_920 → same-index remainder was 80ms; the
    // old code floored it to MIN_GRID_ARM_MS and re-committed A after 250ms.
    await vi.advanceTimersByTimeAsync(1_000);
    await flush();
    expect(runTransitionMock.mock.calls.length).toBe(mountCommits + 1);
    expect(vi.getTimerCount()).toBe(1);

    // EARLY classification: arm ≈ remainder (80ms) + the full slot, so the
    // next re-commit lands on the true grid boundary (server 20_000 =
    // local 20_080) — one commit per cycle, cadence preserved.
    await vi.advanceTimersByTimeAsync(9_079); // local 20_079
    await flush();
    expect(runTransitionMock.mock.calls.length).toBe(mountCommits + 1);
    await vi.advanceTimersByTimeAsync(1); // local 20_080
    await flush();
    expect(runTransitionMock.mock.calls.length).toBe(mountCommits + 2);
    expect(runner.getCurrentItemId()).toBe('A');
  });

  it('suspend/resume many slots late: converges via seekTo within one crossfade instead of holding', async () => {
    runner.setSyncEpoch(T0);
    runner.apply(
      makePlaylist([['A', 10], ['B', 10], ['C', 10], ['D', 10]]),
    );
    await flush();
    expect(runner.getCurrentIndex()).toBe(0);

    // OS suspend: the wall clock leaps 70s while the armed timer (due at
    // local 10_000) is frozen; on resume it fires 65s late.
    await vi.advanceTimersByTimeAsync(5_000);
    vi.setSystemTime(T0 + 70_000);
    await vi.advanceTimersByTimeAsync(5_000); // stale fire at wall 75_000
    await flush();
    await flush();

    // The stale fire commits B, but the post-commit grid arm reads the grid
    // in D's slot (75_000 mod 40_000 = 35_000, offset 5_000) — more than one
    // slot out of phase. REGRESSION: the old out-of-phase branch held B for
    // the full 25s delta to C's next slot start; it must now seek straight
    // to the grid-current item through the runner's own transition path.
    expect(runner.getCurrentIndex()).toBe(3);
    expect(runner.getCurrentItemId()).toBe('D');
    // One live layer — the corrective seek used the normal machinery.
    expect(
      mount.querySelectorAll('[data-sc-role="playlist-item"]'),
    ).toHaveLength(1);
    // The seek back-dated the notional start by the grid offset.
    expect(runner.getItemElapsedMs()).toBe(5_000);

    // And D advances ON the grid: server 40_000 is 5_000ms away, wrapping
    // to A — fully converged one boundary after the stall.
    await vi.advanceTimersByTimeAsync(4_999);
    await flush();
    expect(runner.getCurrentIndex()).toBe(3);
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(runner.getCurrentIndex()).toBe(0);
  });
});
