import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type {
  ResolvedPlaylist,
  ResolvedVideoWall,
  VideoWallTick,
} from '@vewport/shared-types';

/**
 * Phase 8 camera-model renderer tests.
 *
 * Two layers are exercised:
 *   1. Pure geometry/time helpers (no DOM, no mocks) — the crop transform and
 *      the epoch→index math the static crop + initial seeding rely on.
 *   2. The renderer's tick-correction routing, with PlaylistRunner stubbed so
 *      we can assert exactly when (and with what index) `seekTo` is called.
 */

// Stub PlaylistRunner so the renderer's zone wiring + tick correction is
// observable without rendering real compositions. The class + its instance
// registry are declared via `vi.hoisted` so they exist before the hoisted
// `vi.mock` factory references them. `@vewport/renderer` is mocked too so
// CompositionRenderer (imported transitively) never touches a real canvas.
interface SeekCall {
  index: number;
  crossfade?: number;
}
interface MockRunner {
  mount: HTMLElement;
  index: number;
  elapsedMs: number | null;
  initialIndex: number | null;
  disposed: boolean;
  seekCalls: SeekCall[];
  /** Every playlist routed through apply() — the reconcile path re-applies. */
  applyCalls: ResolvedPlaylist[];
  /** Zone runners must NEVER be handed the epoch grid — recorded to pin it. */
  syncEpochCalls: Array<number | null>;
  setInitialIndex(index: number): void;
  setSyncEpoch(epochMs: number | null): void;
  apply(playlist: ResolvedPlaylist): void;
  getCurrentIndex(): number;
  getItemElapsedMs(): number | null;
  seekTo(index: number, opts?: { crossfade?: number }): void;
  dispose(): void;
}

const { runnerInstances, MockRunnerCtor } = vi.hoisted(() => {
  const instances: MockRunner[] = [];
  class Runner implements MockRunner {
    public mount: HTMLElement;
    public index = 0;
    public elapsedMs: number | null = 0;
    public initialIndex: number | null = null;
    public disposed = false;
    public seekCalls: SeekCall[] = [];
    public applyCalls: ResolvedPlaylist[] = [];
    public syncEpochCalls: Array<number | null> = [];
    constructor(options: { mount: HTMLElement }) {
      this.mount = options.mount;
      instances.push(this);
    }
    setInitialIndex(index: number): void {
      this.initialIndex = index;
      this.index = index;
    }
    setSyncEpoch(epochMs: number | null): void {
      this.syncEpochCalls.push(epochMs);
    }
    apply(playlist: ResolvedPlaylist): void {
      // Recorded only — the stub does not render.
      this.applyCalls.push(playlist);
    }
    getCurrentIndex(): number {
      return this.index;
    }
    getItemElapsedMs(): number | null {
      return this.elapsedMs;
    }
    seekTo(index: number, opts?: { crossfade?: number }): void {
      this.seekCalls.push({ index, crossfade: opts?.crossfade });
      this.index = index;
    }
    dispose(): void {
      this.disposed = true;
    }
  }
  return { runnerInstances: instances, MockRunnerCtor: Runner };
});

vi.mock('../PlaylistRunner', () => ({
  PlaylistRunner: MockRunnerCtor,
}));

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
  runTransition: vi.fn(() => Promise.resolve()),
}));

// Imported after the mocks are registered.
import {
  VideoWallRenderer,
  computeCropTransform,
  playlistLoopMs,
  indexAtServerTime,
} from '../VideoWallRenderer';

// ---- Fixtures -------------------------------------------------------------

function makePlaylist(
  id: string,
  durations: Array<number | null>,
): ResolvedPlaylist {
  return {
    id,
    name: 'pl-' + id,
    defaults: {
      itemDurationSeconds: 10,
      transition: { type: 'fade', durationMs: 0 },
    },
    items: durations.map((durationSeconds, i) => ({
      id: id + '-item-' + String(i),
      compositionId: 'c' + String(i),
      composition: {
        id: 'c' + String(i),
        name: 'comp',
        canvasW: 1920,
        canvasH: 1080,
        backgroundColor: null,
        placements: [],
      },
      durationSeconds,
      transition: { type: 'none', durationMs: 0 },
    })),
  } as unknown as ResolvedPlaylist;
}

function makeWall(over: Partial<ResolvedVideoWall> = {}): ResolvedVideoWall {
  return {
    id: 'wall-1',
    name: 'Wall',
    virtualW: 3840,
    virtualH: 1080,
    viewport: { x: 0, y: 0, w: 1920, h: 1080 },
    zones: [],
    syncEpochMs: null,
    ...over,
  };
}

// ---- Pure helpers ---------------------------------------------------------

describe('computeCropTransform', () => {
  it('maps a left-half viewport to a 2x scale with no translate', () => {
    const t = computeCropTransform(1920, { x: 0, y: 0, w: 960, h: 540 });
    expect(t.scale).toBe(2);
    expect(t.translateX).toBe(0);
    expect(t.translateY).toBe(0);
  });

  it('translates a right-half viewport left by the scaled offset', () => {
    // screen 1920 wide, viewport starts at x=1920 on a 3840 canvas, w=1920.
    const t = computeCropTransform(1920, { x: 1920, y: 0, w: 1920, h: 1080 });
    expect(t.scale).toBe(1);
    expect(t.translateX).toBe(-1920);
    expect(t.translateY).toBe(0);
  });

  it('scales the translate by the viewport scale factor', () => {
    // viewport w=960 -> scale 2; x=960 -> translate -960*2 = -1920.
    const t = computeCropTransform(1920, { x: 960, y: 270, w: 960, h: 540 });
    expect(t.scale).toBe(2);
    expect(t.translateX).toBe(-1920);
    expect(t.translateY).toBe(-540);
  });

  it('falls back to scale 1 for a degenerate (zero-width) viewport', () => {
    const t = computeCropTransform(1920, { x: 0, y: 0, w: 0, h: 0 });
    expect(t.scale).toBe(1);
  });
});

describe('playlistLoopMs', () => {
  it('sums bounded item durations', () => {
    expect(playlistLoopMs(makePlaylist('p', [10, 5, 5]))).toBe(20_000);
  });
  it('returns null when any item is unbounded', () => {
    expect(playlistLoopMs(makePlaylist('p', [10, null, 5]))).toBeNull();
    expect(playlistLoopMs(makePlaylist('p', [10, 0, 5]))).toBeNull();
  });
});

describe('indexAtServerTime', () => {
  const pl = makePlaylist('p', [10, 10, 10]); // 30s loop

  it('returns 0 at the epoch', () => {
    expect(indexAtServerTime(pl, 1_000_000, 1_000_000)).toBe(0);
  });
  it('returns the right item mid-loop', () => {
    // +15s -> item 1 (0..10 is item0, 10..20 is item1).
    expect(indexAtServerTime(pl, 1_000_000, 1_000_000 + 15_000)).toBe(1);
    // +25s -> item 2.
    expect(indexAtServerTime(pl, 1_000_000, 1_000_000 + 25_000)).toBe(2);
  });
  it('wraps across loop boundaries', () => {
    // +35s == +5s into the next loop -> item 0.
    expect(indexAtServerTime(pl, 1_000_000, 1_000_000 + 35_000)).toBe(0);
    // +45s -> item 1.
    expect(indexAtServerTime(pl, 1_000_000, 1_000_000 + 45_000)).toBe(1);
  });
  it('returns 0 for an unbounded playlist (no loop length)', () => {
    const unbounded = makePlaylist('p', [null]);
    expect(indexAtServerTime(unbounded, 0, 99_999_999)).toBe(0);
  });
  it('returns 0 for a pre-epoch server time', () => {
    expect(indexAtServerTime(pl, 1_000_000, 999_000)).toBe(0);
  });
});

// ---- Renderer: static crop (no ticks) -------------------------------------

describe('VideoWallRenderer static crop', () => {
  let mount: HTMLElement;
  let renderer: VideoWallRenderer;

  beforeEach(() => {
    runnerInstances.length = 0;
    mount = document.createElement('div');
    document.body.appendChild(mount);
    renderer = new VideoWallRenderer({ mount });
  });

  afterEach(() => {
    renderer.dispose();
    mount.remove();
    vi.clearAllMocks();
  });

  it('builds a stage sized to virtualW/H with the crop transform applied', () => {
    const wall = makeWall({
      viewport: { x: 1920, y: 0, w: 1920, h: 1080 },
      zones: [
        {
          id: 'z1',
          name: 'Z1',
          rect: { x: 2000, y: 100, w: 400, h: 300 },
          playlist: makePlaylist('pl1', [10, 10]),
        },
      ],
    });
    renderer.apply(wall, { w: 1920, h: 1080 });

    const stage = mount.querySelector<HTMLElement>(
      '[data-sc-role="videowall-stage"]',
    );
    expect(stage).not.toBeNull();
    expect(stage!.style.width).toBe('3840px');
    expect(stage!.style.height).toBe('1080px');
    expect(stage!.style.transformOrigin).toBe('top left');
    // scale = 1920/1920 = 1; translateX = -1920.
    expect(stage!.style.transform).toBe(
      'translate(-1920px, 0px) scale(1)',
    );

    // Zone is positioned at RAW canvas coords (not viewport-relative).
    const zone = mount.querySelector<HTMLElement>(
      '[data-sc-zone-id="z1"]',
    );
    expect(zone).not.toBeNull();
    expect(zone!.style.left).toBe('2000px');
    expect(zone!.style.top).toBe('100px');
    expect(zone!.style.width).toBe('400px');
  });

  it('renders correctly with NO sync (syncEpochMs null) — no initial seeding', () => {
    const wall = makeWall({
      zones: [
        {
          id: 'z1',
          name: 'Z1',
          rect: { x: 0, y: 0, w: 1920, h: 1080 },
          playlist: makePlaylist('pl1', [10, 10, 10]),
        },
      ],
      syncEpochMs: null,
    });
    renderer.apply(wall, { w: 1920, h: 1080 });
    expect(runnerInstances).toHaveLength(1);
    // No epoch -> setInitialIndex never called -> starts at 0.
    expect(runnerInstances[0]!.initialIndex).toBeNull();
  });

  it('seeds the initial index from syncEpochMs when present', () => {
    const offset = 0;
    const r = new VideoWallRenderer({
      mount,
      getClockOffsetMs: (): number => offset,
    });
    const now = Date.now();
    const wall = makeWall({
      zones: [
        {
          id: 'z1',
          name: 'Z1',
          rect: { x: 0, y: 0, w: 1920, h: 1080 },
          playlist: makePlaylist('pl1', [10, 10, 10]), // 30s loop
        },
      ],
      // Epoch 15s in the past -> item 1 should be seeded.
      syncEpochMs: now - 15_000,
    });
    r.apply(wall, { w: 1920, h: 1080 });
    const inst = runnerInstances[runnerInstances.length - 1]!;
    expect(inst.initialIndex).toBe(1);
    r.dispose();
  });

  it('disposes all zone runners on dispose (no leaks)', () => {
    const wall = makeWall({
      zones: [
        {
          id: 'z1',
          name: 'Z1',
          rect: { x: 0, y: 0, w: 100, h: 100 },
          playlist: makePlaylist('pl1', [10]),
        },
        {
          id: 'z2',
          name: 'Z2',
          rect: { x: 100, y: 0, w: 100, h: 100 },
          playlist: makePlaylist('pl2', [10]),
        },
      ],
    });
    renderer.apply(wall, { w: 1920, h: 1080 });
    expect(runnerInstances).toHaveLength(2);
    renderer.dispose();
    expect(runnerInstances.every((r) => r.disposed)).toBe(true);
    expect(
      mount.querySelector('[data-sc-role="videowall-root"]'),
    ).toBeNull();
  });
});

// ---- Renderer: tick correction --------------------------------------------

describe('VideoWallRenderer applyTick', () => {
  let mount: HTMLElement;
  let renderer: VideoWallRenderer;
  let clockOffsetMs: number;

  function mountSyncedWall(): MockRunner {
    const wall = makeWall({
      zones: [
        {
          id: 'z1',
          name: 'Z1',
          rect: { x: 0, y: 0, w: 1920, h: 1080 },
          playlist: makePlaylist('pl1', [10, 10, 10]),
        },
      ],
      syncEpochMs: Date.now() - 5_000,
    });
    renderer.apply(wall, { w: 1920, h: 1080 });
    return runnerInstances[runnerInstances.length - 1]!;
  }

  function tick(over: Partial<VideoWallTick['regions'][number]>): VideoWallTick {
    return {
      videoWallId: 'wall-1',
      serverTimeMs: Date.now() + clockOffsetMs,
      regions: [
        {
          zoneId: 'z1',
          playlistId: 'pl1',
          currentItemIndex: 0,
          itemStartedAtMs: Date.now() + clockOffsetMs,
          ...over,
        },
      ],
    };
  }

  beforeEach(() => {
    runnerInstances.length = 0;
    clockOffsetMs = 0;
    mount = document.createElement('div');
    document.body.appendChild(mount);
    renderer = new VideoWallRenderer({
      mount,
      getClockOffsetMs: (): number => clockOffsetMs,
    });
  });

  afterEach(() => {
    renderer.dispose();
    mount.remove();
    vi.clearAllMocks();
  });

  it('ignores small drift (<100ms) on the correct item', () => {
    const runner = mountSyncedWall();
    runner.index = 0;
    runner.elapsedMs = 50;
    // Server says item 0 started 50ms ago too -> ~0 drift.
    renderer.applyTick(
      tick({ currentItemIndex: 0, itemStartedAtMs: Date.now() - 50 }),
    );
    expect(runner.seekCalls).toHaveLength(0);
  });

  it('corrects large drift (>500ms) on the same item', () => {
    const runner = mountSyncedWall();
    runner.index = 0;
    runner.elapsedMs = 100;
    // Server says this item started 2s ago -> expectedElapsed ~2000ms,
    // local elapsed 100ms -> drift ~1900ms -> correct.
    renderer.applyTick(
      tick({ currentItemIndex: 0, itemStartedAtMs: Date.now() - 2_000 }),
    );
    expect(runner.seekCalls).toHaveLength(1);
    expect(runner.seekCalls[0]!.index).toBe(0);
    expect(runner.seekCalls[0]!.crossfade).toBe(250);
  });

  it('seeks immediately on an index mismatch', () => {
    const runner = mountSyncedWall();
    runner.index = 0;
    runner.elapsedMs = 100;
    renderer.applyTick(tick({ currentItemIndex: 2 }));
    expect(runner.seekCalls).toHaveLength(1);
    expect(runner.seekCalls[0]!.index).toBe(2);
  });

  it('does nothing when the wall opted out of sync (null epoch)', () => {
    const wall = makeWall({
      zones: [
        {
          id: 'z1',
          name: 'Z1',
          rect: { x: 0, y: 0, w: 1920, h: 1080 },
          playlist: makePlaylist('pl1', [10, 10, 10]),
        },
      ],
      syncEpochMs: null,
    });
    renderer.apply(wall, { w: 1920, h: 1080 });
    const runner = runnerInstances[runnerInstances.length - 1]!;
    runner.index = 2; // pretend it drifted wildly
    runner.elapsedMs = 9_999;
    renderer.applyTick(tick({ currentItemIndex: 0 }));
    expect(runner.seekCalls).toHaveLength(0);
  });

  it('ignores a tick for a different video wall', () => {
    const runner = mountSyncedWall();
    runner.index = 0;
    runner.elapsedMs = 100;
    renderer.applyTick({
      videoWallId: 'some-other-wall',
      serverTimeMs: Date.now(),
      regions: [
        {
          zoneId: 'z1',
          playlistId: 'pl1',
          currentItemIndex: 2,
          itemStartedAtMs: Date.now(),
        },
      ],
    });
    expect(runner.seekCalls).toHaveLength(0);
  });

  it('never throws when a region references an unknown zone', () => {
    mountSyncedWall();
    expect(() =>
      renderer.applyTick(
        tick({ zoneId: 'does-not-exist', currentItemIndex: 2 }),
      ),
    ).not.toThrow();
  });
});

// ---- Renderer: cold-start reseed (R-004) ----------------------------------

describe('VideoWallRenderer reseed (R-004)', () => {
  let mount: HTMLElement;
  let renderer: VideoWallRenderer;
  let clockOffsetMs: number;

  beforeEach(() => {
    runnerInstances.length = 0;
    clockOffsetMs = 0;
    mount = document.createElement('div');
    document.body.appendChild(mount);
    renderer = new VideoWallRenderer({
      mount,
      getClockOffsetMs: (): number => clockOffsetMs,
    });
  });

  afterEach(() => {
    renderer.dispose();
    mount.remove();
    vi.clearAllMocks();
  });

  it('re-seeds a zone to the corrected index when the first real offset crosses an item boundary', () => {
    const now = Date.now();
    const wall = makeWall({
      zones: [
        {
          id: 'z1',
          name: 'Z1',
          rect: { x: 0, y: 0, w: 1920, h: 1080 },
          playlist: makePlaylist('pl1', [10, 10, 10]), // 30s loop
        },
      ],
      // 15s past the epoch -> at offset 0 the cold mount seeds item 1.
      syncEpochMs: now - 15_000,
    });
    // Cold mount: no heartbeat ack yet, offset 0.
    renderer.apply(wall, { w: 1920, h: 1080 });
    const runner = runnerInstances[runnerInstances.length - 1]!;
    expect(runner.initialIndex).toBe(1);
    expect(runner.seekCalls).toHaveLength(0);

    // First heartbeat ack: server is 20s ahead of this device's clock. The
    // true shared-clock elapsed is 35s -> 5s into the loop -> item 0.
    clockOffsetMs = 20_000;
    renderer.reseed();

    expect(runner.seekCalls).toHaveLength(1);
    expect(runner.seekCalls[0]!.index).toBe(0);
    expect(runner.seekCalls[0]!.crossfade).toBe(250);
  });

  it('is a no-op when the implied index already matches (well-synced device)', () => {
    const now = Date.now();
    const wall = makeWall({
      zones: [
        {
          id: 'z1',
          name: 'Z1',
          rect: { x: 0, y: 0, w: 1920, h: 1080 },
          playlist: makePlaylist('pl1', [10, 10, 10]),
        },
      ],
      syncEpochMs: now - 15_000,
    });
    renderer.apply(wall, { w: 1920, h: 1080 });
    const runner = runnerInstances[runnerInstances.length - 1]!;
    // Offset stayed ~0 — the device clock matched the server all along.
    renderer.reseed();
    expect(runner.seekCalls).toHaveLength(0);
  });

  it('is a no-op for a wall that opted out of sync (null epoch)', () => {
    const wall = makeWall({
      zones: [
        {
          id: 'z1',
          name: 'Z1',
          rect: { x: 0, y: 0, w: 1920, h: 1080 },
          playlist: makePlaylist('pl1', [10, 10, 10]),
        },
      ],
      syncEpochMs: null,
    });
    renderer.apply(wall, { w: 1920, h: 1080 });
    const runner = runnerInstances[runnerInstances.length - 1]!;
    runner.index = 2; // pretend it drifted
    clockOffsetMs = 50_000;
    renderer.reseed();
    expect(runner.seekCalls).toHaveLength(0);
  });
});

// ---- Renderer: zone-level reconcile (rotation-only re-apply) --------------

/**
 * Sprint 4.3 follow-up. A re-apply of the SAME wall with identical geometry
 * (wall id + zone ids/rects + virtual size) must keep every zone runner and
 * route the fresh playlist through `runner.apply()` — the full-wall
 * rebuild/flash is reserved for real wall edits. The gate is strict: any
 * geometry doubt rebuilds.
 */
describe('VideoWallRenderer zone-level reconcile', () => {
  let mount: HTMLElement;
  let renderer: VideoWallRenderer;
  let clockOffsetMs: number;

  function twoZoneWall(
    over: Partial<ResolvedVideoWall> = {},
  ): ResolvedVideoWall {
    return makeWall({
      zones: [
        {
          id: 'z1',
          name: 'Z1',
          rect: { x: 0, y: 0, w: 1920, h: 1080 },
          playlist: makePlaylist('pl1', [10, 10]),
        },
        {
          id: 'z2',
          name: 'Z2',
          rect: { x: 1920, y: 0, w: 1920, h: 1080 },
          playlist: makePlaylist('pl2', [10, 10]),
        },
      ],
      ...over,
    });
  }

  /** Mounts the baseline wall, applies `next`, expects the FULL rebuild. */
  function expectFullRebuild(next: ResolvedVideoWall): void {
    renderer.apply(twoZoneWall(), { w: 1920, h: 1080 });
    const before = [...runnerInstances];
    renderer.apply(next, { w: 1920, h: 1080 });
    expect(before.every((r) => r.disposed)).toBe(true);
    expect(runnerInstances.length).toBeGreaterThan(before.length);
  }

  beforeEach(() => {
    runnerInstances.length = 0;
    clockOffsetMs = 0;
    mount = document.createElement('div');
    document.body.appendChild(mount);
    renderer = new VideoWallRenderer({
      mount,
      getClockOffsetMs: (): number => clockOffsetMs,
    });
  });

  afterEach(() => {
    renderer.dispose();
    mount.remove();
    vi.clearAllMocks();
  });

  it('a same-geometry re-apply keeps every runner instance and routes the playlist through runner.apply()', () => {
    renderer.apply(twoZoneWall(), { w: 1920, h: 1080 });
    expect(runnerInstances).toHaveLength(2);
    const [r1, r2] = [runnerInstances[0]!, runnerInstances[1]!];
    const zone1 = mount.querySelector('[data-sc-zone-id="z1"]');
    expect(r1.applyCalls).toHaveLength(1);

    renderer.apply(twoZoneWall(), { w: 1920, h: 1080 });

    expect(runnerInstances).toHaveLength(2); // no new runners built
    expect(r1.disposed).toBe(false);
    expect(r2.disposed).toBe(false);
    expect(r1.applyCalls).toHaveLength(2); // reconciled through apply()
    expect(r2.applyCalls).toHaveLength(2);
    expect(mount.querySelector('[data-sc-zone-id="z1"]')).toBe(zone1);
    // Walls stay tick-corrected: the epoch grid is NEVER routed to zones.
    expect(r1.syncEpochCalls).toHaveLength(0);
    expect(r2.syncEpochCalls).toHaveLength(0);
  });

  it('a viewport-only change reconciles too — the crop transform is recomputed in place', () => {
    renderer.apply(twoZoneWall(), { w: 1920, h: 1080 });
    const stage = mount.querySelector<HTMLElement>(
      '[data-sc-role="videowall-stage"]',
    )!;
    expect(stage.style.transform).toBe('translate(0px, 0px) scale(1)');

    renderer.apply(
      twoZoneWall({ viewport: { x: 1920, y: 0, w: 1920, h: 1080 } }),
      { w: 1920, h: 1080 },
    );

    expect(runnerInstances).toHaveLength(2); // still a reconcile
    expect(
      mount.querySelector('[data-sc-role="videowall-stage"]'),
    ).toBe(stage);
    expect(stage.style.transform).toBe('translate(-1920px, 0px) scale(1)');
  });

  it('a zone rect change falls back to a full rebuild', () => {
    const next = twoZoneWall();
    next.zones[1] = { ...next.zones[1]!, rect: { x: 1920, y: 0, w: 1900, h: 1080 } };
    expectFullRebuild(next);
  });

  it('a zone-set change (zone added) falls back to a full rebuild', () => {
    const next = twoZoneWall();
    next.zones = [
      ...next.zones,
      {
        id: 'z3',
        name: 'Z3',
        rect: { x: 0, y: 1080, w: 1920, h: 1080 },
        playlist: makePlaylist('pl3', [10]),
      },
    ];
    expectFullRebuild(next);
  });

  it('a virtual-size change falls back to a full rebuild', () => {
    expectFullRebuild(twoZoneWall({ virtualW: 3841 }));
  });

  it('a different wall id falls back to a full rebuild', () => {
    expectFullRebuild(twoZoneWall({ id: 'wall-2' }));
  });

  it('a single-zone playlist swap rebuilds ONLY that zone, into the existing element', () => {
    renderer.apply(twoZoneWall(), { w: 1920, h: 1080 });
    const [r1, r2] = [runnerInstances[0]!, runnerInstances[1]!];
    const zone2El = mount.querySelector<HTMLElement>('[data-sc-zone-id="z2"]');

    const swapped = twoZoneWall();
    swapped.zones[1] = {
      ...swapped.zones[1]!,
      playlist: makePlaylist('pl9', [10, 10]),
    };
    renderer.apply(swapped, { w: 1920, h: 1080 });

    expect(r1.disposed).toBe(false);
    expect(r1.applyCalls).toHaveLength(2); // z1 reconciled in place
    expect(r2.disposed).toBe(true); // z2's old runner dropped
    expect(runnerInstances).toHaveLength(3);
    const fresh = runnerInstances[2]!;
    expect(fresh.mount).toBe(zone2El); // mounted INTO the existing element
    expect(fresh.applyCalls).toHaveLength(1);
    expect(fresh.applyCalls[0]!.id).toBe('pl9');
  });

  it('applyTick still corrects a swapped-playlist zone — the stale-guard sees the UPDATED playlistId', () => {
    const epoch = Date.now() - 5_000;
    renderer.apply(twoZoneWall({ syncEpochMs: epoch }), { w: 1920, h: 1080 });
    const swapped = twoZoneWall({ syncEpochMs: epoch });
    swapped.zones[0] = {
      ...swapped.zones[0]!,
      playlist: makePlaylist('pl9', [10, 10, 10]),
    };
    renderer.apply(swapped, { w: 1920, h: 1080 });
    const fresh = runnerInstances[runnerInstances.length - 1]!;
    // The synced swap seeded the fresh runner to the shared-clock index.
    expect(fresh.initialIndex).toBe(0); // 5s into a 30s loop → item 0
    fresh.elapsedMs = 100;

    // A tick for the NEW playlist corrects — a stale entry.playlistId would
    // silently reject it and the zone would stop drift-correcting.
    renderer.applyTick({
      videoWallId: 'wall-1',
      serverTimeMs: Date.now(),
      regions: [
        {
          zoneId: 'z1',
          playlistId: 'pl9',
          currentItemIndex: 2,
          itemStartedAtMs: Date.now(),
        },
      ],
    });
    expect(fresh.seekCalls).toHaveLength(1);
    expect(fresh.seekCalls[0]!.index).toBe(2);

    // …while a region for the OLD playlist is rejected as stale.
    fresh.seekCalls.length = 0;
    renderer.applyTick({
      videoWallId: 'wall-1',
      serverTimeMs: Date.now(),
      regions: [
        {
          zoneId: 'z1',
          playlistId: 'pl1',
          currentItemIndex: 1,
          itemStartedAtMs: Date.now(),
        },
      ],
    });
    expect(fresh.seekCalls).toHaveLength(0);
  });

  it('an UNSYNCED wall reconcile never seeds a swapped-in runner and never touches the epoch grid', () => {
    renderer.apply(twoZoneWall(), { w: 1920, h: 1080 }); // syncEpochMs null
    const swapped = twoZoneWall();
    swapped.zones[0] = {
      ...swapped.zones[0]!,
      playlist: makePlaylist('pl9', [10]),
    };
    renderer.apply(swapped, { w: 1920, h: 1080 });

    const fresh = runnerInstances[runnerInstances.length - 1]!;
    expect(fresh.initialIndex).toBeNull(); // no shared-clock seed
    for (const r of runnerInstances) {
      expect(r.syncEpochCalls).toHaveLength(0);
    }
  });

  it('a zone that loses its playlist drops the runner but keeps its element', () => {
    renderer.apply(twoZoneWall(), { w: 1920, h: 1080 });
    const [r1, r2] = [runnerInstances[0]!, runnerInstances[1]!];
    const zone2El = mount.querySelector('[data-sc-zone-id="z2"]');

    const cleared = twoZoneWall();
    cleared.zones[1] = { ...cleared.zones[1]!, playlist: null };
    renderer.apply(cleared, { w: 1920, h: 1080 });

    expect(r1.disposed).toBe(false);
    expect(r2.disposed).toBe(true);
    expect(runnerInstances).toHaveLength(2); // nothing new was built
    expect(mount.querySelector('[data-sc-zone-id="z2"]')).toBe(zone2El);
  });

  it('reseed() uses the epoch refreshed by a reconcile', () => {
    const now = Date.now();
    renderer.apply(twoZoneWall({ syncEpochMs: now - 5_000 }), {
      w: 1920,
      h: 1080,
    });
    const r1 = runnerInstances[0]!;
    expect(r1.disposed).toBe(false);

    // Reconcile with a shifted epoch: 15s past → item 1 implied (20s loop).
    renderer.apply(twoZoneWall({ syncEpochMs: now - 15_000 }), {
      w: 1920,
      h: 1080,
    });
    expect(r1.disposed).toBe(false); // it WAS a reconcile

    renderer.reseed();
    expect(r1.seekCalls.some((c) => c.index === 1)).toBe(true);
  });
});
