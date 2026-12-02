/**
 * Fill resolution for the DOM player.
 *
 * Element renderers assign a Fabric object's `fill` straight into a CSS colour
 * slot (`background-color`, `color`, SVG `fill`). For a solid fill that is a
 * plain CSS colour string and works as-is. But Fabric can ALSO serialise a
 * gradient fill as an OBJECT — `{ type: 'linear' | 'radial', colorStops: [...],
 * coords: {...} }`. If such an object reached a renderer it would stringify to
 * `'[object Object]'` and paint nothing (invisible/garbage).
 *
 * The renderer's `FabricObjectBase.fill` is typed `string | undefined`, but
 * that is the narrow consumed-shape — the real serialised value can be a
 * gradient object at runtime, so this helper accepts the broader `RendererFill`
 * union and always returns a usable CSS string.
 *
 * Solid string fills pass through unchanged so existing output is byte-identical.
 */

/** A single Fabric gradient colour stop. */
interface FabricColorStop {
  /** 0..1 position along the gradient. */
  offset?: number;
  /** CSS colour for this stop. */
  color?: string;
}

/** A serialised Fabric gradient fill (the object form of `fill`). */
interface FabricGradientFill {
  type?: 'linear' | 'radial';
  colorStops?: FabricColorStop[];
  /**
   * Linear gradient endpoints (Fabric serialises these). The ANGLE is derived
   * from the direction `(x2-x1, y2-y1)` — unit-independent, so it works whether
   * Fabric stored pixels or percentages. Absent on legacy gradients → the old
   * "to right" default. (Radial gradients ignore these — always centred.)
   */
  coords?: { x1?: number; y1?: number; x2?: number; y2?: number };
}

/**
 * CSS `<angle>` for a linear gradient's direction, derived from its endpoints.
 * CSS measures clockwise from "to top" (0deg = upward); for a flow vector
 * `(dx, dy)` in screen space (y points DOWN) that is `atan2(dx, -dy)`. Falls
 * back to `to right` when the gradient carries no usable coords (legacy data).
 */
function linearGradientDirection(grad: FabricGradientFill): string {
  const c = grad.coords;
  // No coords at all → the legacy default (pre-gradient-authoring designs).
  if (!c) return 'to right';
  // Per-field defaults, IDENTICAL to the engine's getElementFill decoder
  // (x1=0,y1=0,x2=1,y2=0 ⇒ left→right). Using the same defaults on both
  // sides keeps the editor's authored angle and the player's rendered angle
  // in lockstep even for a partially-specified coords object.
  const x1 = typeof c.x1 === 'number' ? c.x1 : 0;
  const y1 = typeof c.y1 === 'number' ? c.y1 : 0;
  const x2 = typeof c.x2 === 'number' ? c.x2 : 1;
  const y2 = typeof c.y2 === 'number' ? c.y2 : 0;
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) return 'to right';
  const deg = (Math.atan2(dx, -dy) * 180) / Math.PI;
  const norm = ((deg % 360) + 360) % 360;
  return `${Math.round(norm * 100) / 100}deg`;
}

/**
 * The runtime shape of a Fabric object's `fill`: usually a CSS colour string,
 * occasionally a serialised gradient object, sometimes absent.
 */
export type RendererFill = string | FabricGradientFill | null | undefined;

function isGradientFill(fill: unknown): fill is FabricGradientFill {
  return (
    typeof fill === 'object' &&
    fill !== null &&
    Array.isArray((fill as FabricGradientFill).colorStops)
  );
}

/**
 * Builds a CSS `linear-gradient()` / `radial-gradient()` from a Fabric gradient
 * object, ordered by stop offset. Falls back to the first stop's colour (a safe
 * solid) when there are not enough stops to form a gradient, and to `fallback`
 * when the object carries no usable colour at all.
 */
function gradientToCss(grad: FabricGradientFill, fallback: string): string {
  const stops = (grad.colorStops ?? [])
    .filter(
      (s): s is { offset: number; color: string } => typeof s?.color === 'string',
    )
    .map((s) => ({ offset: s.offset ?? 0, color: s.color }))
    .sort((a, b) => a.offset - b.offset);

  const first = stops[0];
  if (!first) return fallback;
  if (stops.length === 1) return first.color;

  const segments = stops
    .map((s) => `${s.color} ${Math.round(s.offset * 100)}%`)
    .join(', ');

  return grad.type === 'radial'
    ? `radial-gradient(circle, ${segments})`
    : `linear-gradient(${linearGradientDirection(grad)}, ${segments})`;
}

/**
 * Resolves a Fabric `fill` to a CSS-safe value:
 * - a string passes through unchanged (solid fills stay identical);
 * - a gradient object becomes a real CSS gradient (or its first stop colour);
 * - an absent/unusable fill returns `fallback` (the renderer's existing default).
 *
 * NOTE: the gradient form is a CSS `linear-/radial-gradient()` function, which
 * is only valid on the `background`/`background-image` shorthand — NOT on
 * `background-color` and NOT on an SVG `fill` attribute. Callers that paint a
 * `<div>` must route a gradient result onto `background-image` (see
 * `applyDivFill` in shape.ts); SVG/text callers must use `resolveSvgFill`
 * instead, which collapses a gradient to a solid colour.
 */
export function resolveFill(fill: RendererFill, fallback = 'transparent'): string {
  if (typeof fill === 'string') return fill;
  if (isGradientFill(fill)) return gradientToCss(fill, fallback);
  return fallback;
}

/**
 * SVG-safe fill resolution for SVG presentation attributes (`fill`/`stroke` on
 * `<polygon>`, `<line>`, …). Unlike CSS, an SVG `fill` attribute does NOT accept
 * a CSS `linear-gradient()` function — it needs a `url(#paintServer)` reference.
 * Rather than emit `<defs>` paint servers for the rare triangle/line gradient,
 * we collapse a gradient to its first stop's solid colour, which paints
 * correctly instead of being dropped. Solid string fills pass through unchanged.
 */
export function resolveSvgFill(fill: RendererFill, fallback = 'transparent'): string {
  if (typeof fill === 'string') return fill;
  if (isGradientFill(fill)) {
    const firstWithColor = (fill.colorStops ?? []).find(
      (s): s is FabricColorStop => typeof s?.color === 'string',
    );
    return firstWithColor?.color ?? fallback;
  }
  return fallback;
}
