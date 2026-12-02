import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedPlaylist } from '@vewport/shared-types';

/**
 * MODES 18/19 — a dead image / video used to be INVISIBLE and did not advance.
 *
 * The failure was diagnostics-only: the renderer painted no fallback (the
 * dashed outline is `opts.debug` only) and `PlaylistRunner.advance()` is
 * time/`ended`-driven, so a 404'd asset left the slot EMPTY for the item's
 * full dwell — a blank panel in a shop window for minutes.
 *
 * These tests pin the fix AND, more importantly, its ADVANCE SAFETY: an
 * all-failing playlist must never spin.
 *
 * Same harness as PlaylistRunner.advance.spec.ts — the REAL composition /
 * media render path is used (so a media placement builds a real jsdom
 * `<img>`/`<video>` we can dispatch a synthetic `error` on); only font
 * readiness and transitions are stubbed.
 */
vi.mock('@vewport/renderer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@vewport/renderer')>();
  return {
    ...actual,
    ensureFontsReady: vi.fn(() => Promise.resolve()),
    runTransition: vi.fn(() => Promise.resolve()),
  };
});

// Imported after the mock is registered.
import { PlaylistRunner } from '../PlaylistRunner';

/** One item whose `placements` count is configurable (multi-failure case). */
function makeImageItem(id: string, placements = 1) {
  return {
    id,
    compositionId: 'c-' + id,
    composition: {
      id: 'c-' + id,
      name: 'comp-' + id,
      canvasW: 1920,
      canvasH: 1080,
      backgroundColor: null,
      audioTrack: null,
      placements: Array.from({ length: placements }, (_unused, i) => ({
        id: 'p-' + id + '-' + String(i),
        transform: { x: 0, y: 0, w: 1920, h: 1080, zIndex: i },
        fitMode: 'contain',
        content: {
          kind: 'media',
          mediaAssetId: 'm-' + id + '-' + String(i),
          url: 'https://example.test/' + id + '-' + String(i) + '.png',
          mediaType: 'image',
          mimeType: 'image/png',
        },
      })),
    },
    durationSeconds: 10,
    transition: { type: 'none', durationMs: 0 },
    advance: null,
  };
}

function makePlaylist(ids: string[], placementsPerItem = 1): ResolvedPlaylist {
  return {
    id: 'pl',
    name: 'PL',
    defaults: {
      itemDurationSeconds: 10,
      transition: { type: 'none', durationMs: 0 },
    },
    items: ids.map((id) => makeImageItem(id, placementsPerItem)),
  } as unknown as ResolvedPlaylist;
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

/** The media elements of the most-recently mounted layer (last in the DOM). */
function currentMedia(mount: HTMLElement): HTMLElement[] {
  const layers = mount.querySelectorAll<HTMLElement>(
    '[data-sc-role="playlist-item"]',
  );
  const layer = layers[layers.length - 1];
  if (!layer) return [];
  return Array.from(
    layer.querySelectorAll<HTMLElement>('[data-sc-role="placement-media"]'),
  );
}

/** Dispatch a synthetic `error` on the current item's Nth media element. */
function fireAssetError(mount: HTMLElement, index = 0): boolean {
  const el = currentMedia(mount)[index];
  if (!el) return false;
  el.dispatchEvent(new Event('error'));
  return true;
}

describe('PlaylistRunner — dead-asset skip (modes 18/19)', () => {
  let mount: HTMLElement;
  let runner: PlaylistRunner;
  let gaps: boolean[];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-02T10:00:00.000Z'));
    mount = document.createElement('div');
    document.body.appendChild(mount);
    gaps = [];
    runner = new PlaylistRunner({
      mount,
      onAssetGap: (gap: boolean): void => {
        gaps.push(gap);
      },
    });
  });

  afterEach(() => {
    runner.dispose();
    mount.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('advances IMMEDIATELY when the on-screen item’s asset dies (not after its dwell)', async () => {
    runner.apply(makePlaylist(['A', 'B']));
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');

    // 1s in — nowhere near A's 10s duration.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fireAssetError(mount)).toBe(true);
    await flush();

    expect(runner.getCurrentItemId()).toBe('B');
  });

  it('skips a dead asset that errors BEFORE the commit lands (mount-time race)', async () => {
    // THE case a live browser run exposed. `renderer.apply()` builds the
    // `<img>`/`<video>` synchronously, before `playItemAt` awaits the mount
    // transition — so a 404 fires while `currentItemId` still names the
    // OUTGOING item (null on the initial mount). Requiring a landed commit
    // dropped every one of these, which is the majority of real failures, and
    // arming an advance from there is clobbered by scheduleAdvance() at commit.
    runner.apply(makePlaylist(['A', 'B']));
    // No await: the transition has not resolved, so nothing has committed.
    expect(runner.getCurrentItemId()).toBeNull();
    expect(fireAssetError(mount)).toBe(true);

    await flush();
    expect(runner.getCurrentItemId()).toBe('B');
    // The hole was flagged while it existed and cleared once B landed.
    expect(gaps).toEqual([true, false]);
  });

  it('flags the gap on failure and clears it on the next commit', async () => {
    runner.apply(makePlaylist(['A', 'B']));
    await flush();
    // The first commit clears a gap nobody raised ⇒ edge-triggered, no event.
    expect(gaps).toEqual([]);

    expect(fireAssetError(mount)).toBe(true);
    await flush();

    // true when the hole appeared, false once the next slot committed.
    expect(gaps).toEqual([true, false]);
  });

  it('takes exactly ONE skip per commit however many placements are broken', async () => {
    runner.apply(makePlaylist(['A', 'B', 'C'], 2));
    await flush();
    // Capture A's OWN elements first: the first failure advances synchronously,
    // which appends B's layer — re-querying would hit B, not A.
    const aMedia = currentMedia(mount);
    expect(aMedia).toHaveLength(2);

    // Both of A's placements 404 in the same tick.
    aMedia[0]?.dispatchEvent(new Event('error'));
    aMedia[1]?.dispatchEvent(new Event('error'));
    await flush();

    // One step, not two — B, never C.
    expect(runner.getCurrentItemId()).toBe('B');
  });

  it('ADVANCE SAFETY: an all-failing playlist walks its items once, then STOPS skipping', async () => {
    runner.apply(makePlaylist(['A', 'B', 'C']));
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');

    // Skip 1..3 — one pass over the whole playlist, all inside the window.
    for (const expected of ['B', 'C', 'A']) {
      expect(fireAssetError(mount)).toBe(true);
      await flush();
      expect(runner.getCurrentItemId()).toBe(expected);
    }

    // 4th failure inside the same window: the budget (items.length) is spent,
    // so the runner refuses to skip. This is what stops the spin — playback
    // holds on the current item and falls back to the normal timer cadence.
    expect(fireAssetError(mount)).toBe(true);
    await flush();
    expect(runner.getCurrentItemId()).toBe('A');

    // ...and normal playback is untouched: A's own duration timer still cuts.
    await vi.advanceTimersByTimeAsync(10_000);
    await flush();
    expect(runner.getCurrentItemId()).toBe('B');
  });

  it('never skips a SINGLE-item playlist (advancing would re-mount the same dead item)', async () => {
    runner.apply(makePlaylist(['solo']));
    await flush();
    expect(runner.getCurrentItemId()).toBe('solo');

    expect(fireAssetError(mount)).toBe(true);
    await flush();

    // No advance — but the gap IS reported, so the caller paints the
    // placeholder over the hole.
    expect(runner.getCurrentItemId()).toBe('solo');
    expect(gaps).toEqual([true]);
  });

  it('drops the gap flag on dispose so no placeholder outlives the runner', async () => {
    runner.apply(makePlaylist(['solo']));
    await flush();
    expect(fireAssetError(mount)).toBe(true);
    await flush();
    expect(gaps).toEqual([true]);

    runner.dispose();
    expect(gaps).toEqual([true, false]);
  });

  // ── Blocked autoplay is NOT a dead asset ────────────────────────────────
  //
  // The skip shipped in ADR 190 keys off `onAssetError`, and
  // `elements/video.ts` routes blocked autoplay through that SAME callback —
  // so a video that is on screen and merely paused would have counted as dead.
  //
  // SCOPE, measured rather than assumed: the composition path
  // (`media-placement.ts:attemptAutoplay`) only LOGS and never calls
  // `onAssetError`, so playlists of media placements were never affected. The
  // exposure is design-ELEMENT videos, and only when one sets `muted: false`
  // (`video.ts:48` defaults muted to true) AND the muted retry also fails.
  // Narrow — but the guard is cheap and the failure mode is a playlist that
  // walks itself, so it is worth pinning.
  //
  // These drive the handler directly. Going through the DOM would mean an
  // unmuted DESIGN element, which this harness (media placements) cannot
  // build — and a test that silently exercises the wrong path is worse than
  // no test: an earlier draft of this block passed with the guard removed.
  describe('blocked autoplay must never be treated as a dead asset', () => {
    type AssetErrorHandler = (
      item: { id: string },
      gen: number,
      placementId: string,
      error: unknown,
    ) => void;

    /** Reach the private handler; `gen` 0 is the first play generation. */
    function fireAutoplayBlocked(r: PlaylistRunner, itemId: string): void {
      const err = new Error('video autoplay blocked: x.mp4');
      err.name = 'AutoplayBlockedError';
      (r as unknown as { handleItemAssetError: AssetErrorHandler })
        .handleItemAssetError({ id: itemId }, 0, 'p-' + itemId + '-0', err);
    }

    it('does NOT advance, and does NOT paint the gap, when autoplay is blocked', async () => {
      runner.apply(makePlaylist(['A', 'B']));
      await flush();
      expect(runner.getCurrentItemId()).toBe('A');

      fireAutoplayBlocked(runner, 'A');
      await flush();

      // Still on A, and no placeholder — the poster frame is visible, so a
      // gap would REPLACE working content with "Content unavailable".
      expect(runner.getCurrentItemId()).toBe('A');
      expect(gaps).toEqual([]);
    });

    it('does not consume the single skip a real failure in the same item needs', async () => {
      // Why the guard sits BEFORE the once-per-commit latch: if it fell
      // through, a blocked-autoplay event would latch `assetFailedGen` and a
      // genuinely dead placement in the same item would then be ignored.
      runner.apply(makePlaylist(['A', 'B']));
      await flush();

      fireAutoplayBlocked(runner, 'A');
      await flush();
      expect(runner.getCurrentItemId()).toBe('A');

      expect(fireAssetError(mount)).toBe(true);
      await flush();

      expect(runner.getCurrentItemId()).toBe('B');
      // Gap raised over the hole, then cleared once the skip lands on B — the
      // placeholder must not outlive the hole it was covering.
      expect(gaps).toEqual([true, false]);
    });
  });
});
