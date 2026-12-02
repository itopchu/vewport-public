import { afterEach, describe, expect, it } from 'vitest';
import { renderDesignToDOM } from '../render';
import { group, makeDesign, mountContainer, rect } from './fixtures';

/**
 * Overload / never-crash guarantee.
 *
 * A 24/7 screen must NEVER freeze or crash on a pathological or hostile
 * design — too many elements, deeply nested groups. The renderer caps
 * the number of mounted DOM nodes (MAX_RENDER_ELEMENTS = 5000): past it,
 * elements become empty `[data-sc-over-budget]` placeholders and one
 * warning is logged. These tests assert the cap engages, the screen
 * stays bounded, and a normal design after a huge one still renders
 * fully (the budget resets per draw). See docs/CAPACITY.md.
 */

const CAP = 5000;

function rects(n: number) {
  return Array.from({ length: n }, (_, i) =>
    rect({ id: `r${i}`, left: i % 1920, top: i % 1080, width: 10, height: 10 }),
  );
}

describe('renderDesignToDOM — overload safety', () => {
  let host: HTMLDivElement;

  afterEach(() => {
    host?.remove();
  });

  it('renders a normal design exactly (no cap engaged)', () => {
    host = mountContainer(1920, 1080);
    renderDesignToDOM(makeDesign(1920, 1080, rects(50)), host);
    expect(host.querySelectorAll('[data-sc-over-budget]')).toHaveLength(0);
    expect(host.querySelectorAll('[data-element-id]').length).toBe(50);
  });

  it('does not crash or freeze on 50,000 elements — caps + degrades', () => {
    host = mountContainer(1920, 1080);
    const t0 = Date.now();
    expect(() =>
      renderDesignToDOM(makeDesign(1920, 1080, rects(50_000)), host),
    ).not.toThrow();
    const ms = Date.now() - t0;
    // Real element nodes are bounded by the cap, not the 50k input.
    const real = host.querySelectorAll('[data-element-id]').length;
    expect(real).toBeLessThanOrEqual(CAP);
    // The cap actually engaged (placeholders emitted for the overflow).
    expect(
      host.querySelectorAll('[data-sc-over-budget]').length,
    ).toBeGreaterThan(0);
    // Total DOM is bounded — nowhere near 50k (would freeze a kiosk).
    expect(host.querySelectorAll('*').length).toBeLessThan(CAP * 2);
    // Sanity perf ceiling — completes fast, not a multi-minute hang.
    expect(ms).toBeLessThan(10_000);
  });

  it('does not crash on a deeply/hugely nested group bomb', () => {
    host = mountContainer(1920, 1080);
    const giantGroup = group({
      id: 'g',
      objects: rects(40_000),
    });
    expect(() =>
      renderDesignToDOM(makeDesign(1920, 1080, [giantGroup]), host),
    ).not.toThrow();
    expect(host.querySelectorAll('*').length).toBeLessThan(CAP * 2);
  });

  it('resets the budget per draw — a normal design after a huge one renders fully', () => {
    host = mountContainer(1920, 1080);
    const handle = renderDesignToDOM(
      makeDesign(1920, 1080, rects(20_000)),
      host,
    );
    expect(
      host.querySelectorAll('[data-sc-over-budget]').length,
    ).toBeGreaterThan(0);
    // Re-render a small design through the same handle.
    handle.update(makeDesign(1920, 1080, rects(30)));
    expect(host.querySelectorAll('[data-sc-over-budget]')).toHaveLength(0);
    expect(host.querySelectorAll('[data-element-id]').length).toBe(30);
  });
});
