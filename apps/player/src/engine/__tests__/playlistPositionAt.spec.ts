import { describe, expect, it } from 'vitest';
import { playlistPositionAt } from '@vewport/shared-types';

/**
 * The deterministic global-clock position function shared by the API and the
 * player. Same epoch + same now → same {index, offsetMs} on every screen, so a
 * late-joiner resumes at the current playlist position instead of item 0.
 */
const items = (durs: Array<number | null>): Array<{ durationSeconds: number | null }> =>
  durs.map((durationSeconds) => ({ durationSeconds }));

describe('playlistPositionAt', () => {
  it('returns null for an empty playlist', () => {
    expect(playlistPositionAt([], 0, 1_000)).toBeNull();
  });

  it('returns null when any item is unbounded (null / ≤0 duration)', () => {
    expect(playlistPositionAt(items([10, null]), 0, 5_000)).toBeNull();
    expect(playlistPositionAt(items([10, 0]), 0, 5_000)).toBeNull();
    expect(playlistPositionAt(items([-3]), 0, 5_000)).toBeNull();
  });

  it('returns null for a non-finite epoch / now', () => {
    expect(playlistPositionAt(items([10]), Number.NaN, 5_000)).toBeNull();
    expect(playlistPositionAt(items([10]), 0, Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('locates the current item and in-item offset within the loop', () => {
    const pl = items([10, 20, 30]); // 60s loop, epoch 0
    expect(playlistPositionAt(pl, 0, 5_000)).toEqual({ index: 0, offsetMs: 5_000 });
    expect(playlistPositionAt(pl, 0, 15_000)).toEqual({ index: 1, offsetMs: 5_000 });
    expect(playlistPositionAt(pl, 0, 45_000)).toEqual({ index: 2, offsetMs: 15_000 });
  });

  it('wraps deterministically past the loop length', () => {
    const pl = items([10, 20, 30]); // 60s loop
    // 65s in → 5s into the loop → item 0, offset 5s
    expect(playlistPositionAt(pl, 0, 65_000)).toEqual({ index: 0, offsetMs: 5_000 });
  });

  it('is identical for two screens computing at the same now (global agreement)', () => {
    const pl = items([12, 12, 12]);
    const a = playlistPositionAt(pl, 1_000_000, 1_050_000);
    const b = playlistPositionAt(pl, 1_000_000, 1_050_000);
    expect(a).toEqual(b);
    // 50s into a 36s loop → 14s in → item 1 (past the first 12s), offset 2s.
    expect(a).toEqual({ index: 1, offsetMs: 2_000 });
  });

  it('handles now < epoch (clock skew) without going negative', () => {
    const pl = items([10, 10]); // 20s loop
    // now 5s BEFORE epoch → wraps to 15s into the loop → item 1, offset 5s
    expect(playlistPositionAt(pl, 10_000, 5_000)).toEqual({ index: 1, offsetMs: 5_000 });
  });
});
