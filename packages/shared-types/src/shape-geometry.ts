import type { ShapeKind } from './design';

/**
 * Pure, dependency-free shape geometry shared by BOTH the designer
 * (design-engine builds a `fabric.Polygon` from these points) and the player
 * (`@vewport/renderer` draws an SVG `<polygon>` from the same points). One
 * formula → byte-identical shapes in the editor and on screen.
 *
 * Every outline is NORMALISED to exactly fill `[0,w] × [0,h]`, so the fabric
 * polygon's bounding box equals the box the renderer reads back — without
 * that, a star (whose raw points don't touch all four edges) would render at a
 * different size in the player than in the editor. And because the result is a
 * LINEAR function of `w`/`h`, the renderer can recompute the outline from the
 * (scaled) bounding box without the engine having to bake a polygon resize.
 */
export interface ShapePoint {
  x: number;
  y: number;
}

/** Scale + translate raw points so their bounding box exactly fills w × h. */
function normalizeToBox(
  raw: readonly ShapePoint[],
  w: number,
  h: number,
): ShapePoint[] {
  const xs = raw.map((p) => p.x);
  const ys = raw.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = maxX - minX || 1;
  const spanY = maxY - minY || 1;
  return raw.map((p) => ({
    x: ((p.x - minX) / spanX) * w,
    y: ((p.y - minY) / spanY) * h,
  }));
}

/** Right-pointing block arrow inscribed in a `w × h` box. */
export function arrowPoints(w: number, h: number): ShapePoint[] {
  // Unit arrow in [0,1] × [0,1]: shaft band 0.3–0.7, head over the right 42%.
  const raw: ShapePoint[] = [
    { x: 0, y: 0.3 },
    { x: 0.58, y: 0.3 },
    { x: 0.58, y: 0 },
    { x: 1, y: 0.5 },
    { x: 0.58, y: 1 },
    { x: 0.58, y: 0.7 },
    { x: 0, y: 0.7 },
  ];
  return normalizeToBox(raw, w, h);
}

/**
 * Classic five-point star inscribed in a `w × h` box, pointing up. Ten
 * vertices alternate the outer radius and an inner radius (0.382 of the
 * outer — the golden-ratio proportion of a regular pentagram), then the
 * outline is normalised to fill the box.
 */
export function starPoints(w: number, h: number): ShapePoint[] {
  const innerRatio = 0.382;
  const raw: ShapePoint[] = [];
  for (let i = 0; i < 10; i += 1) {
    const angle = (-90 + i * 36) * (Math.PI / 180);
    const r = i % 2 === 0 ? 1 : innerRatio;
    raw.push({ x: r * Math.cos(angle), y: r * Math.sin(angle) });
  }
  return normalizeToBox(raw, w, h);
}

/**
 * Points for a polygon-based shape kind (arrow / star) inscribed in a `w × h`
 * box, or `null` for the box/line primitives that are NOT polygons. The shared
 * dispatch both layers use.
 */
export function shapePolygonPoints(
  kind: ShapeKind,
  w: number,
  h: number,
): ShapePoint[] | null {
  switch (kind) {
    case 'arrow':
      return arrowPoints(w, h);
    case 'star':
      return starPoints(w, h);
    default:
      return null;
  }
}

/** Whether a shape kind is drawn as a `fabric.Polygon` / SVG `<polygon>`. */
export function isPolygonShape(kind: ShapeKind): boolean {
  return kind === 'arrow' || kind === 'star';
}
