import { afterEach, describe, expect, it } from 'vitest';
import { renderDesignToDOM } from '../render';
import { makeDesign, mountContainer } from './fixtures';
import type { FabricObject } from '../types';

function polygonEl(
  id: string,
  shapeKind: 'arrow' | 'star',
  overrides: Partial<FabricObject> = {},
): FabricObject {
  return {
    type: 'Polygon',
    left: 0,
    top: 0,
    width: 100,
    height: 100,
    angle: 0,
    opacity: 1,
    fill: '#f00',
    data: { id, shapeKind },
    ...overrides,
  } as FabricObject;
}

describe('renderDesignToDOM — polygon shapes (arrow / star)', () => {
  let host: HTMLDivElement;

  afterEach(() => {
    host?.remove();
  });

  it('renders an arrow as a 7-point SVG polygon with its fill', () => {
    host = mountContainer();
    const handle = renderDesignToDOM(
      makeDesign(1920, 1080, [polygonEl('a', 'arrow')]),
      host,
    );
    const el = handle.getElementById('a');
    expect(el?.dataset.rendererType).toBe('polygon');
    const poly = el?.querySelector('polygon');
    const pts = (poly?.getAttribute('points') ?? '').trim().split(/\s+/);
    expect(pts.length).toBe(7);
    expect(poly?.getAttribute('fill')).not.toBe('transparent');
    handle.dispose();
  });

  it('renders a star as a 10-point SVG polygon (top vertex centred)', () => {
    host = mountContainer();
    const handle = renderDesignToDOM(
      makeDesign(1920, 1080, [polygonEl('s', 'star')]),
      host,
    );
    const poly = handle.getElementById('s')?.querySelector('polygon');
    const pts = (poly?.getAttribute('points') ?? '').trim().split(/\s+/);
    expect(pts.length).toBe(10);
    // First vertex is the top point of the star: (w/2, 0) for a 100-wide box.
    const [tx, ty] = (pts[0] ?? '').split(',').map(Number);
    expect(tx).toBeCloseTo(50, 3);
    expect(ty).toBeCloseTo(0, 3);
    handle.dispose();
  });

  it('recomputes the outline from the SCALED box so the player matches the editor', () => {
    host = mountContainer();
    const handle = renderDesignToDOM(
      makeDesign(1920, 1080, [
        polygonEl('s2', 'star', { scaleX: 2, scaleY: 2 }),
      ]),
      host,
    );
    const el = handle.getElementById('s2');
    // box = 100 × scale 2 = 200 → the outline scales linearly with the box.
    expect(el?.style.width).toBe('200px');
    const pts = (
      el?.querySelector('polygon')?.getAttribute('points') ?? ''
    )
      .trim()
      .split(/\s+/);
    // Top vertex now (w/2, 0) = (100, 0) — proves recompute, not stale points.
    const [tx, ty] = (pts[0] ?? '').split(',').map(Number);
    expect(tx).toBeCloseTo(100, 3);
    expect(ty).toBeCloseTo(0, 3);
    handle.dispose();
  });

  it('falls back to star geometry when shapeKind is missing', () => {
    host = mountContainer();
    const noKind = polygonEl('nk', 'star');
    delete (noKind.data as { shapeKind?: string }).shapeKind;
    const handle = renderDesignToDOM(makeDesign(1920, 1080, [noKind]), host);
    const pts = (
      handle.getElementById('nk')?.querySelector('polygon')?.getAttribute('points') ??
      ''
    )
      .trim()
      .split(/\s+/);
    expect(pts.length).toBe(10); // star default
    handle.dispose();
  });
});
