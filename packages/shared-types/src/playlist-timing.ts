import type { ResolvedPlaylistItem } from './playlist';

/**
 * Deterministic playback position for a looping playlist anchored to a shared
 * wall-clock epoch. Given the same `epochMs` and a clock-synced `nowMs`, every
 * screen computes the SAME `{ index, offsetMs }`, so two screens on one playlist
 * stay phase-aligned and a late-joiner resumes at the current item + in-item
 * offset instead of restarting at item 0.
 *
 * Returns `null` (caller should free-run from item 0) when the playlist cannot
 * be globally positioned: it is empty, or ANY item is unbounded
 * (`durationSeconds` null/≤0 — a livestream / play-until-replaced item has no
 * fixed length, so the loop has no deterministic period).
 *
 * Pure and side-effect-free (takes `nowMs` rather than reading the clock), so it
 * is trivially unit-testable and yields an identical result on every screen and
 * on the server.
 */
export function playlistPositionAt(
  items: ReadonlyArray<Pick<ResolvedPlaylistItem, 'durationSeconds'>>,
  epochMs: number,
  nowMs: number,
): { index: number; offsetMs: number } | null {
  if (items.length === 0) return null;
  if (!Number.isFinite(epochMs) || !Number.isFinite(nowMs)) return null;

  const durationsMs: number[] = [];
  let loopMs = 0;
  for (const item of items) {
    const secs = item.durationSeconds;
    if (secs === null || !(secs > 0)) return null; // unbounded item → no global period
    const ms = secs * 1000;
    durationsMs.push(ms);
    loopMs += ms;
  }
  if (loopMs <= 0) return null;

  // Milliseconds into the loop, wrapped into [0, loopMs).
  let pos = (((nowMs - epochMs) % loopMs) + loopMs) % loopMs;
  for (let i = 0; i < durationsMs.length; i += 1) {
    const d = durationsMs[i]!;
    if (pos < d) return { index: i, offsetMs: Math.floor(pos) };
    pos -= d;
  }
  // Floating-point edge: pos landed exactly at loop end → wrap to start.
  return { index: 0, offsetMs: 0 };
}
