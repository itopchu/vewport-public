import { describe, it, expect } from 'vitest';
import { snapForMove } from '../canvas-snap';
import type { SnapRect } from '../canvas-snap';

const CANVAS = { w: 1000, h: 1000 };

describe('canvas-snap snapForMove', () => {
  describe('proximity (no prev — composition-compatible path)', () => {
    it('snaps a leading edge onto a sibling edge within tolerance', () => {
      const sib: SnapRect[] = [{ x: 300, y: 300, w: 100, h: 100 }];
      const { rect, guides } = snapForMove(
        { x: 302, y: 600, w: 60, h: 60 },
        sib,
        CANVAS,
        10,
      );
      expect(rect.x).toBe(300); // left edge pinned to sibling left
      expect(guides.some((g) => g.axis === 'x' && g.pos === 300)).toBe(true);
    });

    it('does NOT snap when every anchor is outside tolerance', () => {
      const sib: SnapRect[] = [{ x: 300, y: 300, w: 100, h: 100 }];
      const { rect, guides } = snapForMove(
        { x: 200, y: 600, w: 60, h: 60 },
        sib,
        CANVAS,
        10,
      );
      expect(rect.x).toBe(200);
      expect(guides.some((g) => g.axis === 'x')).toBe(false);
    });

    it('is identical with prev === proposed (zero movement → no crossing)', () => {
      const sib: SnapRect[] = [{ x: 300, y: 300, w: 100, h: 100 }];
      const proposed: SnapRect = { x: 200, y: 600, w: 60, h: 60 };
      const withPrev = snapForMove(proposed, sib, CANVAS, 10, proposed);
      expect(withPrev.rect.x).toBe(200); // no spurious snap from a stationary frame
    });
  });

  describe('segment-crossing (fast drag jumps over the proximity band)', () => {
    it('catches a target the path crossed even though the frame landed outside tolerance', () => {
      // Page-centre target = 500. A frame at x=475 is 25px away — outside the
      // 10px proximity band — but the path 540 -> 475 crossed 500, and 25 is
      // within crossTol (10*3=30), so it snaps.
      const prev: SnapRect = { x: 540, y: 0, w: 0, h: 0 };
      const { rect, guides } = snapForMove(
        { x: 475, y: 0, w: 0, h: 0 },
        [],
        CANVAS,
        10,
        prev,
      );
      expect(rect.x).toBe(500);
      expect(guides.some((g) => g.axis === 'x' && g.pos === 500)).toBe(true);
    });

    it('does NOT catch the SAME crossing without prev (proximity-only)', () => {
      const { rect } = snapForMove({ x: 475, y: 0, w: 0, h: 0 }, [], CANVAS, 10);
      expect(rect.x).toBe(475); // 25px away, no history → no snap
    });

    it('does NOT stick to a line a deliberate blow-past flies far beyond', () => {
      // Path 600 -> 450 crosses 500, but ends 50px past it — beyond crossTol
      // (30) — so a fast drag ACROSS the canvas is not yanked back.
      const prev: SnapRect = { x: 600, y: 0, w: 0, h: 0 };
      const { rect } = snapForMove(
        { x: 450, y: 0, w: 0, h: 0 },
        [],
        CANVAS,
        10,
        prev,
      );
      expect(rect.x).toBe(450);
    });
  });
});
