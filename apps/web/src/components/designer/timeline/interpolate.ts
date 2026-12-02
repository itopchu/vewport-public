/**
 * Session 6.4 Track B — playhead-time keyframe interpolation.
 *
 * Given a `CustomAnimationSpec` and a `[0, 1]` time, compute the CSS-
 * style properties that represent the element's visual state at that
 * moment. Feeds `DesignEngine.previewElementStyle` so the designer
 * canvas reflects the timeline's intent while the user scrubs.
 *
 * Per-lane linear interpolation:
 *   - numeric lanes: straight lerp on the value
 *   - color lane:    lerp in sRGB space (approximate but cheap)
 *   - shadow lane:   lerp numeric fields (y, blur); color borrowed
 *                    from the "prev" keyframe (color lerp on shadows
 *                    out of scope for 6.4)
 *
 * Per-keyframe easing (Track A) is intentionally NOT applied here —
 * the playhead preview is a WYSIWYG snapshot tool, not the final WAAPI
 * runtime. Using linear keeps scrubbing predictable and cheap, and the
 * spec-level + keyframe-level easing curves only kick in during actual
 * playback rendered by the animation runner.
 */

import type { CustomAnimationSpec, CustomKeyframe } from '@vewport/shared-types';
import {
  LANE_KEYS,
  LANE_META,
  buildFilterString,
  buildShadowString,
  buildTransformString,
  extractLaneValue,
  type LaneKey,
  type ShadowValue,
} from './utils';

export interface PreviewStyle {
  opacity?: number;
  transform?: string;
  backgroundColor?: string;
  filter?: string;
  boxShadow?: string;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Parse a CSS color string into an `[r, g, b, a]` tuple in [0, 255] /
 * [0, 1] space. Handles:
 *   - `#rgb`, `#rrggbb`, `#rrggbbaa`
 *   - `rgb(r, g, b)` / `rgba(r, g, b, a)`
 * Anything else resolves to fully-opaque black so the lerp has a
 * defined output rather than NaNs leaking to the DOM.
 */
function parseColor(css: string): [number, number, number, number] {
  const fallback: [number, number, number, number] = [0, 0, 0, 1];
  if (typeof css !== 'string') return fallback;
  const trimmed = css.trim();
  if (trimmed.length === 0) return fallback;

  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0]! + hex[0]!, 16);
      const g = parseInt(hex[1]! + hex[1]!, 16);
      const b = parseInt(hex[2]! + hex[2]!, 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return [r, g, b, 1];
      }
      return fallback;
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b) && !Number.isNaN(a)) {
        return [r, g, b, a];
      }
      return fallback;
    }
    return fallback;
  }

  const rgbMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(
    trimmed,
  );
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    const aRaw = rgbMatch[4];
    const a = aRaw === undefined ? 1 : Number(aRaw);
    if (
      Number.isFinite(r) &&
      Number.isFinite(g) &&
      Number.isFinite(b) &&
      Number.isFinite(a)
    ) {
      return [r, g, b, a];
    }
  }
  return fallback;
}

function formatColor(rgba: [number, number, number, number]): string {
  const [r, g, b, a] = rgba;
  const rr = Math.round(Math.max(0, Math.min(255, r)));
  const gg = Math.round(Math.max(0, Math.min(255, g)));
  const bb = Math.round(Math.max(0, Math.min(255, b)));
  const aa = Math.max(0, Math.min(1, a));
  if (aa >= 1) {
    return 'rgb(' + rr + ', ' + gg + ', ' + bb + ')';
  }
  return 'rgba(' + rr + ', ' + gg + ', ' + bb + ', ' + aa + ')';
}

function lerpColor(a: string, b: string, t: number): string {
  const ca = parseColor(a);
  const cb = parseColor(b);
  return formatColor([
    lerp(ca[0], cb[0], t),
    lerp(ca[1], cb[1], t),
    lerp(ca[2], cb[2], t),
    lerp(ca[3], cb[3], t),
  ]);
}

/**
 * Given the keyframes sorted by `time`, return the two straddling
 * `playhead`: `{ prev, next, localT }` where `localT` is in `[0, 1]`
 * for interpolation between them. If `playhead <= first.time`, both
 * are the first keyframe. If `playhead >= last.time`, both are the
 * last. `null` when the list is empty.
 */
function findBracket(
  keyframes: readonly CustomKeyframe[],
  playhead: number,
): { prev: CustomKeyframe; next: CustomKeyframe; localT: number } | null {
  if (keyframes.length === 0) return null;
  const first = keyframes[0]!;
  if (playhead <= first.time) {
    return { prev: first, next: first, localT: 0 };
  }
  const last = keyframes[keyframes.length - 1]!;
  if (playhead >= last.time) {
    return { prev: last, next: last, localT: 0 };
  }
  for (let i = 0; i < keyframes.length - 1; i += 1) {
    const a = keyframes[i]!;
    const b = keyframes[i + 1]!;
    if (playhead >= a.time && playhead <= b.time) {
      const span = b.time - a.time;
      const localT = span === 0 ? 0 : clamp01((playhead - a.time) / span);
      return { prev: a, next: b, localT };
    }
  }
  // Unreachable if the array is sorted — fall back to the last pair.
  const a = keyframes[keyframes.length - 2]!;
  const b = keyframes[keyframes.length - 1]!;
  const span = b.time - a.time;
  const localT = span === 0 ? 0 : clamp01((playhead - a.time) / span);
  return { prev: a, next: b, localT };
}

/**
 * Filter out keyframes that do not carry any value for `lane`. Lanes
 * that were never authored on a keyframe should fall through to the
 * lane's identity default, not drag in a neighbour's keyframe value.
 */
function keyframesWithLane(
  keyframes: readonly CustomKeyframe[],
  lane: LaneKey,
): CustomKeyframe[] {
  const props = keyframeLaneHasValue(lane);
  return keyframes.filter((kf) => props(kf));
}

function keyframeLaneHasValue(lane: LaneKey): (kf: CustomKeyframe) => boolean {
  if (lane === 'opacity') {
    return (kf): boolean => kf.properties.opacity !== undefined;
  }
  if (
    lane === 'translateX' ||
    lane === 'translateY' ||
    lane === 'rotate' ||
    lane === 'scale'
  ) {
    return (kf): boolean =>
      typeof kf.properties.transform === 'string' &&
      kf.properties.transform.length > 0;
  }
  if (lane === 'color') {
    return (kf): boolean =>
      typeof kf.properties.backgroundColor === 'string' &&
      kf.properties.backgroundColor.length > 0;
  }
  if (lane === 'filterBlur') {
    return (kf): boolean =>
      typeof kf.properties.filter === 'string' &&
      kf.properties.filter.length > 0;
  }
  // shadow
  return (kf): boolean =>
    typeof kf.properties.boxShadow === 'string' &&
    kf.properties.boxShadow.length > 0;
}

/**
 * Interpolate every lane's value at `playhead` and compose the result
 * into a `PreviewStyle` object ready to ship to
 * `DesignEngine.previewElementStyle`. Missing lanes stay absent so the
 * sidecar doesn't overwrite the element's baseline for channels the
 * user never animated.
 */
export function interpolateKeyframesAt(
  spec: CustomAnimationSpec,
  playhead: number,
): PreviewStyle {
  const t = clamp01(playhead);
  const sorted = [...spec.keyframes].sort((a, b) => a.time - b.time);
  const out: PreviewStyle = {};

  // Collect transform sublanes so we can recompose a single CSS
  // transform string at the end.
  const transformParts: Partial<{
    translateX: number;
    translateY: number;
    rotate: number;
    scale: number;
  }> = {};
  let hasTransform = false;

  for (const lane of LANE_KEYS) {
    const contributing = keyframesWithLane(sorted, lane);
    const bracket = findBracket(contributing, t);
    if (!bracket) continue;
    const { prev, next, localT } = bracket;
    const meta = LANE_META[lane];

    if (meta.kind === 'number') {
      const a = extractLaneValue(prev, lane);
      const b = extractLaneValue(next, lane);
      if (typeof a !== 'number' || typeof b !== 'number') continue;
      const value = lerp(a, b, localT);
      if (lane === 'opacity') {
        out.opacity = value;
      } else if (lane === 'filterBlur') {
        out.filter = buildFilterString({ blur: value });
      } else if (
        lane === 'translateX' ||
        lane === 'translateY' ||
        lane === 'rotate' ||
        lane === 'scale'
      ) {
        transformParts[lane] = value;
        hasTransform = true;
      }
      continue;
    }

    if (meta.kind === 'color') {
      const a = extractLaneValue(prev, lane);
      const b = extractLaneValue(next, lane);
      if (typeof a !== 'string' || typeof b !== 'string') continue;
      out.backgroundColor = lerpColor(a, b, localT);
      continue;
    }

    // shadow
    const a = extractLaneValue(prev, lane);
    const b = extractLaneValue(next, lane);
    if (!isShadowValue(a) || !isShadowValue(b)) continue;
    const shadow: ShadowValue = {
      y: lerp(a.y, b.y, localT),
      blur: lerp(a.blur, b.blur, localT),
      color: prev.properties.boxShadow !== undefined ? a.color : b.color,
    };
    out.boxShadow = buildShadowString(shadow);
  }

  if (hasTransform) {
    out.transform = buildTransformString(transformParts);
  }

  return out;
}

function isShadowValue(v: unknown): v is ShadowValue {
  if (v === null || typeof v !== 'object') return false;
  const rec = v as Record<string, unknown>;
  return (
    typeof rec.y === 'number' &&
    typeof rec.blur === 'number' &&
    typeof rec.color === 'string'
  );
}
