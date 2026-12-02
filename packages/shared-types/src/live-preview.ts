/**
 * Session 7.1 Track B — discriminated union for the WebRTC `'collab'`
 * data-channel that rides alongside the canvas video track in the
 * designer-to-player live preview pipeline.
 *
 * Every `x`, `y`, `w`, `h` in this file is a NORMALIZED fraction in
 * [0, 1] — the designer divides the raw pixel value by the canvas
 * width or height before sending, and the player multiplies by the
 * `<video>` element's rendered width/height when drawing the overlay.
 * This keeps the wire format independent of the canvas resolution AND
 * of the player's display resolution.
 */

/** A single bounding rectangle in normalized canvas coordinates. */
export interface LivePreviewBounds {
  /** Left edge as fraction of canvas width, in [0, 1]. */
  x: number;
  /** Top edge as fraction of canvas height, in [0, 1]. */
  y: number;
  /** Rectangle width as fraction of canvas width, in [0, 1]. */
  w: number;
  /** Rectangle height as fraction of canvas height, in [0, 1]. */
  h: number;
}

/**
 * Wire-format messages flowing on the WebRTC data channel named
 * `'collab'`. Discriminated by the `kind` field.
 */
export type LivePreviewMessage =
  | { kind: 'cursor'; x: number; y: number }
  | {
      kind: 'selection';
      elementIds: ReadonlyArray<string>;
      bounds: ReadonlyArray<LivePreviewBounds>;
    }
  | { kind: 'ping' };

/**
 * Type-guard for an inbound, untrusted JSON-parsed value. Returns true
 * iff the value is a well-formed `LivePreviewMessage`. The receiver
 * uses this on every datagram before branching on `kind` — malformed
 * payloads are silently dropped (never thrown out of the handler).
 */
export function isLivePreviewMessage(value: unknown): value is LivePreviewMessage {
  if (!value || typeof value !== 'object') return false;
  const v = value as { kind?: unknown };
  if (v.kind === 'ping') return true;
  if (v.kind === 'cursor') {
    const c = value as { x?: unknown; y?: unknown };
    return (
      typeof c.x === 'number' &&
      Number.isFinite(c.x) &&
      typeof c.y === 'number' &&
      Number.isFinite(c.y)
    );
  }
  if (v.kind === 'selection') {
    const s = value as { elementIds?: unknown; bounds?: unknown };
    if (!Array.isArray(s.elementIds)) return false;
    if (!Array.isArray(s.bounds)) return false;
    for (const id of s.elementIds) {
      if (typeof id !== 'string') return false;
    }
    for (const b of s.bounds) {
      if (!b || typeof b !== 'object') return false;
      const r = b as { x?: unknown; y?: unknown; w?: unknown; h?: unknown };
      if (
        typeof r.x !== 'number' ||
        typeof r.y !== 'number' ||
        typeof r.w !== 'number' ||
        typeof r.h !== 'number'
      ) {
        return false;
      }
      if (
        !Number.isFinite(r.x) ||
        !Number.isFinite(r.y) ||
        !Number.isFinite(r.w) ||
        !Number.isFinite(r.h)
      ) {
        return false;
      }
    }
    return true;
  }
  return false;
}
