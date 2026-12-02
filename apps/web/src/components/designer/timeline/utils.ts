/**
 * Timeline authoring utilities for custom-keyframe specs.
 *
 * Session 5.5 — Track B introduced the five numeric lanes (opacity +
 * four transform sublanes) and the pure helpers below.
 *
 * Session 6.4 Track A extends the set with three non-numeric lanes:
 *   - `color` — animates `backgroundColor` (a CSS color string).
 *   - `filterBlur` — animates `filter` with a single `blur(Npx)` segment.
 *   - `shadow` — animates `boxShadow` with a composite `{ y, blur, color }`.
 *
 * Helpers are pure (no React / no engine imports) so they can be unit-
 * tested standalone and imported by the timeline panel components.
 */

import {
  AnimationCategory,
  type AnimationEasing,
  type AnimationSpec,
  type CustomAnimationSpec,
  type CustomKeyframe,
  type ElementAnimations,
} from '@vewport/shared-types';

/**
 * Per-lane kind. Drives the value editor choice in
 * `KeyframePropertyEditor` and the value dispatch in `setLaneValue` /
 * `extractLaneValue`.
 */
export type LaneKind = 'number' | 'color' | 'shadow';

/**
 * The lanes shown in the timeline grid. Order matters: this is the
 * row order the `TimelinePanel` stacks them in.
 */
export const LANE_KEYS = [
  'opacity',
  'translateX',
  'translateY',
  'rotate',
  'scale',
  'color',
  'filterBlur',
  'shadow',
] as const;

export type LaneKey = (typeof LANE_KEYS)[number];

/**
 * Shadow composite value. Signage shadows are almost always centred
 * horizontally, so we intentionally fix `x = 0` and only expose `y`,
 * `blur`, and `color` in the editor.
 */
export interface ShadowValue {
  y: number;
  blur: number;
  color: string;
}

interface LaneMetaNumber {
  label: string;
  kind: 'number';
  unit: string;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
}

interface LaneMetaColor {
  label: string;
  kind: 'color';
  defaultValue: string;
}

interface LaneMetaShadow {
  label: string;
  kind: 'shadow';
  defaultValue: ShadowValue;
}

export type LaneMeta = LaneMetaNumber | LaneMetaColor | LaneMetaShadow;

/** Per-lane UI bounds + defaults. */
export const LANE_META: Record<LaneKey, LaneMeta> = {
  opacity: {
    label: 'Opacity',
    kind: 'number',
    unit: '',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 1,
  },
  translateX: {
    label: 'Translate X',
    kind: 'number',
    unit: 'px',
    min: -500,
    max: 500,
    step: 1,
    defaultValue: 0,
  },
  translateY: {
    label: 'Translate Y',
    kind: 'number',
    unit: 'px',
    min: -500,
    max: 500,
    step: 1,
    defaultValue: 0,
  },
  rotate: {
    label: 'Rotate',
    kind: 'number',
    unit: 'deg',
    min: -360,
    max: 360,
    step: 1,
    defaultValue: 0,
  },
  scale: {
    label: 'Scale',
    kind: 'number',
    unit: '×',
    min: 0.1,
    max: 3,
    step: 0.05,
    defaultValue: 1,
  },
  color: {
    label: 'Background color',
    kind: 'color',
    defaultValue: '#000000',
  },
  filterBlur: {
    label: 'Blur',
    kind: 'number',
    unit: 'px',
    min: 0,
    max: 20,
    step: 0.5,
    defaultValue: 0,
  },
  shadow: {
    label: 'Shadow',
    kind: 'shadow',
    defaultValue: { y: 0, blur: 0, color: 'rgba(0,0,0,0.5)' },
  },
};

/**
 * Defaults for the four transform lanes. Any missing segment in a
 * transform string falls back to these — matches the CSS baseline.
 */
export interface TransformLanes {
  translateX: number;
  translateY: number;
  rotate: number;
  scale: number;
}

const TRANSFORM_DEFAULTS: TransformLanes = {
  translateX: 0,
  translateY: 0,
  rotate: 0,
  scale: 1,
};

/**
 * Build a CSS `transform` string from per-lane numeric values. Omits
 * segments that equal the identity default so the serialised spec stays
 * compact.
 */
export function buildTransformString(values: Partial<TransformLanes>): string {
  const tx = values.translateX ?? TRANSFORM_DEFAULTS.translateX;
  const ty = values.translateY ?? TRANSFORM_DEFAULTS.translateY;
  const rot = values.rotate ?? TRANSFORM_DEFAULTS.rotate;
  const sc = values.scale ?? TRANSFORM_DEFAULTS.scale;
  const parts: string[] = [];
  if (tx !== 0 || ty !== 0) {
    parts.push('translate(' + tx + 'px, ' + ty + 'px)');
  }
  if (rot !== 0) {
    parts.push('rotate(' + rot + 'deg)');
  }
  if (sc !== 1) {
    parts.push('scale(' + sc + ')');
  }
  if (parts.length === 0) {
    // Return an identity transform rather than '' so WAAPI doesn't skip
    // the property (the runner feeds it straight to element.animate).
    return 'translate(0px, 0px)';
  }
  return parts.join(' ');
}

const TRANSLATE_RE = /translate\(\s*(-?\d+(?:\.\d+)?)px\s*,\s*(-?\d+(?:\.\d+)?)px\s*\)/;
const ROTATE_RE = /rotate\(\s*(-?\d+(?:\.\d+)?)deg\s*\)/;
const SCALE_RE = /scale\(\s*(-?\d+(?:\.\d+)?)\s*\)/;

/**
 * Split a CSS `transform` string into its four lane values. Absent
 * segments fall back to the identity defaults.
 */
export function parseTransformLanes(
  transform: string | undefined,
): TransformLanes {
  if (!transform || typeof transform !== 'string') {
    return { ...TRANSFORM_DEFAULTS };
  }
  const t = TRANSLATE_RE.exec(transform);
  const r = ROTATE_RE.exec(transform);
  const s = SCALE_RE.exec(transform);
  return {
    translateX: t ? Number(t[1]) : TRANSFORM_DEFAULTS.translateX,
    translateY: t ? Number(t[2]) : TRANSFORM_DEFAULTS.translateY,
    rotate: r ? Number(r[1]) : TRANSFORM_DEFAULTS.rotate,
    scale: s ? Number(s[1]) : TRANSFORM_DEFAULTS.scale,
  };
}

/**
 * Build a CSS `filter` string for the blur lane. Zero blur returns an
 * empty string — the runner skips empty values so the property stays
 * at its DOM baseline. Any positive value emits a single `blur(Npx)`.
 */
export function buildFilterString(value: { blur: number }): string {
  if (value.blur === 0) return '';
  return 'blur(' + value.blur + 'px)';
}

const BLUR_RE = /blur\(\s*([\d.]+)px\s*\)/;

/**
 * Extract the blur radius from a CSS `filter` string. Non-blur filters
 * or absent filter input resolve to 0 (the lane default).
 */
export function parseFilterBlur(css: string | undefined): number {
  if (!css || typeof css !== 'string') return 0;
  const m = BLUR_RE.exec(css);
  if (!m) return 0;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Build a CSS `boxShadow` string from the shadow composite. `x` is
 * intentionally fixed at 0 — see `ShadowValue` rationale above.
 */
export function buildShadowString(value: ShadowValue): string {
  return '0 ' + value.y + 'px ' + value.blur + 'px ' + value.color;
}

const SHADOW_RE = /^0\s+(-?[\d.]+)px\s+([\d.]+)px\s+(.+)$/;

/**
 * Inverse of `buildShadowString`. Falls back to the shadow lane default
 * if the input is missing or does not match the 3-segment grammar.
 */
export function parseShadowString(css: string | undefined): ShadowValue {
  const fallback: ShadowValue = { y: 0, blur: 0, color: 'rgba(0,0,0,0.5)' };
  if (!css || typeof css !== 'string') return fallback;
  const m = SHADOW_RE.exec(css.trim());
  if (!m) return fallback;
  const yRaw = m[1];
  const blurRaw = m[2];
  const colorRaw = m[3];
  if (yRaw === undefined || blurRaw === undefined || colorRaw === undefined) {
    return fallback;
  }
  const y = Number(yRaw);
  const blur = Number(blurRaw);
  if (!Number.isFinite(y) || !Number.isFinite(blur)) return fallback;
  return { y, blur, color: colorRaw.trim() };
}

/** Opacity is coerced to a number; non-numeric input falls back to 1. */
function parseOpacity(raw: string | number | undefined): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const n = Number(raw);
    if (Number.isFinite(n)) return n;
  }
  return 1;
}

/**
 * Value returned by `extractLaneValue`. The discriminator is the lane's
 * `LaneKind`, not a runtime field — callers already know which lane
 * they're reading so they cast at the call site.
 */
export type LaneValue = number | string | ShadowValue;

/**
 * Read a single lane's current value out of a keyframe, or return the
 * lane default if the property is not present on this keyframe.
 *
 * Return type depends on the lane's `kind`:
 *   - `'number'` lanes → `number`
 *   - `'color'` lane   → `string`
 *   - `'shadow'` lane  → `ShadowValue`
 */
export function extractLaneValue(
  keyframe: CustomKeyframe,
  lane: LaneKey,
): LaneValue {
  const props = keyframe.properties;
  if (lane === 'opacity') {
    if (props.opacity === undefined) {
      return (LANE_META.opacity as LaneMetaNumber).defaultValue;
    }
    return parseOpacity(props.opacity);
  }
  if (lane === 'translateX' || lane === 'translateY' || lane === 'rotate' || lane === 'scale') {
    const transformValue = props.transform;
    const transformString =
      typeof transformValue === 'string' ? transformValue : undefined;
    const lanes = parseTransformLanes(transformString);
    return lanes[lane];
  }
  if (lane === 'filterBlur') {
    const raw = props.filter;
    const str = typeof raw === 'string' ? raw : undefined;
    return parseFilterBlur(str);
  }
  if (lane === 'color') {
    const raw = props.backgroundColor;
    if (typeof raw === 'string' && raw.length > 0) return raw;
    return (LANE_META.color as LaneMetaColor).defaultValue;
  }
  // shadow
  const raw = props.boxShadow;
  const str = typeof raw === 'string' ? raw : undefined;
  return parseShadowString(str);
}

/**
 * Produce a new keyframe with `lane` overwritten to `value`. Dispatch is
 * driven by `LANE_META[lane].kind`:
 *
 *   - `'number'` numeric lanes — opacity writes `properties.opacity`;
 *     transform sublanes recompose `properties.transform`; filterBlur
 *     writes `properties.filter`.
 *   - `'color'` — writes `properties.backgroundColor`.
 *   - `'shadow'` — writes `properties.boxShadow` via `buildShadowString`.
 *
 * A value whose runtime type does not match the lane's kind returns the
 * keyframe unchanged (defensive — callers should pass the right shape).
 */
export function setLaneValue(
  keyframe: CustomKeyframe,
  lane: LaneKey,
  value: number | string | ShadowValue,
): CustomKeyframe {
  const nextProps: Record<string, string | number> = { ...keyframe.properties };
  const copyBase = (props: Record<string, string | number>): CustomKeyframe => {
    const out: CustomKeyframe = { time: keyframe.time, properties: props };
    if (keyframe.easing !== undefined) out.easing = keyframe.easing;
    return out;
  };

  if (lane === 'opacity') {
    if (typeof value !== 'number') return keyframe;
    nextProps.opacity = value;
    return copyBase(nextProps);
  }
  if (lane === 'translateX' || lane === 'translateY' || lane === 'rotate' || lane === 'scale') {
    if (typeof value !== 'number') return keyframe;
    const transformValue = nextProps.transform;
    const transformString =
      typeof transformValue === 'string' ? transformValue : undefined;
    const lanes = parseTransformLanes(transformString);
    const patched: TransformLanes = { ...lanes, [lane]: value };
    nextProps.transform = buildTransformString(patched);
    return copyBase(nextProps);
  }
  if (lane === 'filterBlur') {
    if (typeof value !== 'number') return keyframe;
    const css = buildFilterString({ blur: value });
    if (css === '') {
      // Remove the property entirely so WAAPI doesn't try to animate an
      // empty string (which some engines reject).
      delete nextProps.filter;
    } else {
      nextProps.filter = css;
    }
    return copyBase(nextProps);
  }
  if (lane === 'color') {
    if (typeof value !== 'string') return keyframe;
    nextProps.backgroundColor = value;
    return copyBase(nextProps);
  }
  // lane === 'shadow'
  if (typeof value !== 'object' || value === null || !('y' in value)) {
    return keyframe;
  }
  nextProps.boxShadow = buildShadowString(value);
  return copyBase(nextProps);
}

function sortKeyframes(list: CustomKeyframe[]): CustomKeyframe[] {
  return [...list].sort((a, b) => a.time - b.time);
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

/**
 * Insert a keyframe at `time` (clamped to [0, 1]) with identity lane
 * defaults and return a new spec with the keyframes array re-sorted.
 */
export function insertKeyframe(
  spec: CustomAnimationSpec,
  time: number,
): CustomAnimationSpec {
  const clamped = clamp01(time);
  const fresh: CustomKeyframe = {
    time: clamped,
    properties: {
      opacity: (LANE_META.opacity as LaneMetaNumber).defaultValue,
      transform: buildTransformString({}),
    },
  };
  const next = sortKeyframes([...spec.keyframes, fresh]);
  return { ...spec, keyframes: next };
}

/**
 * Remove a keyframe by index. Out-of-range indices return the spec
 * unchanged so callers don't need to pre-validate.
 */
export function removeKeyframe(
  spec: CustomAnimationSpec,
  index: number,
): CustomAnimationSpec {
  if (index < 0 || index >= spec.keyframes.length) return spec;
  const next = spec.keyframes.filter((_, i) => i !== index);
  return { ...spec, keyframes: sortKeyframes(next) };
}

/**
 * Move a keyframe's `time` to `newTime` (clamped to [0, 1]) and return
 * a fresh spec with the keyframes re-sorted.
 */
export function moveKeyframe(
  spec: CustomAnimationSpec,
  index: number,
  newTime: number,
): CustomAnimationSpec {
  if (index < 0 || index >= spec.keyframes.length) return spec;
  const clamped = clamp01(newTime);
  const next = spec.keyframes.map((kf, i) =>
    i === index ? { ...kf, time: clamped } : kf,
  );
  return { ...spec, keyframes: sortKeyframes(next) };
}

/**
 * Replace the keyframe at `index` with `replacement`. Used when the
 * property editor edits both time AND a property in a single commit.
 * Preserves `replacement.easing` so per-keyframe easing survives the
 * round-trip through the editor.
 */
export function replaceKeyframe(
  spec: CustomAnimationSpec,
  index: number,
  replacement: CustomKeyframe,
): CustomAnimationSpec {
  if (index < 0 || index >= spec.keyframes.length) return spec;
  const clamped = clamp01(replacement.time);
  const withClampedTime: CustomKeyframe = {
    time: clamped,
    properties: { ...replacement.properties },
  };
  if (replacement.easing !== undefined) {
    withClampedTime.easing = replacement.easing;
  }
  const next = spec.keyframes.map((kf, i) =>
    i === index ? withClampedTime : kf,
  );
  return { ...spec, keyframes: sortKeyframes(next) };
}

/**
 * Re-export for consumers that want to construct synthetic keyframes in
 * tests; NOT used by the core panel (which imports the union type
 * directly from `@vewport/shared-types`).
 */
export type { AnimationEasing };

// ======================================================================
// Session 6.5 Track B — multi-element keyframe display
// ======================================================================

/**
 * Stable per-element palette used by the multi-element keyframe display.
 * Indices map to "first-selected, second-selected, …" so the diamond
 * fill colour and the legend dot stay in lockstep.
 *
 * Cycles after the 7th element — large multi-selects will reuse colours
 * but the legend always shows the element name next to its dot, so
 * collisions are unambiguous in practice.
 */
export const ELEMENT_COLORS: readonly string[] = [
  '#6366f1', // indigo-500
  '#06b6d4', // cyan-500
  '#10b981', // emerald-500
  '#f59e0b', // amber-500
  '#ef4444', // red-500
  '#a855f7', // purple-500
  '#ec4899', // pink-500
];

/**
 * Resolve a stable colour for `elementId` given an ordered selection
 * set. Index-based (not hash-based) so the colours map deterministically
 * to selection order — the first-selected element is always indigo, the
 * second cyan, etc., regardless of element id.
 */
export function getColorForElementId(
  elementId: string,
  orderedIds: readonly string[],
): string {
  const fallback = ELEMENT_COLORS[0] ?? '#6366f1';
  const idx = orderedIds.indexOf(elementId);
  if (idx < 0) return fallback;
  const color = ELEMENT_COLORS[idx % ELEMENT_COLORS.length];
  return color ?? fallback;
}

/**
 * Per-keyframe render entry used by `PropertyLane` when rendering the
 * union of multiple elements' keyframes on a single lane track. The
 * `kfIndex` is the element-local index inside its own custom spec
 * (so editor writes can target the correct keyframe), and `color` is
 * the diamond fill resolved via `getColorForElementId`.
 */
export interface KeyframeRenderEntry {
  elementId: string;
  kfIndex: number;
  time: number;
  color: string;
}

/**
 * Minimal read surface needed by `collectKeyframesForLane`. Matches the
 * `getElementAnimations` signature exposed by `DesignEngine` so callers
 * can pass the engine instance directly without wrapping it.
 */
export interface SpecReader {
  getElementAnimations(elementId: string): ElementAnimations;
}

/**
 * Walk every active element's spec for the given category + lane and
 * return a flat list of render entries — used by `PropertyLane` to
 * draw diamonds for the union of selected elements.
 *
 * Notes:
 *   - The lane key is accepted for symmetry with the call site but is
 *     not used to filter keyframes here: every keyframe in a custom
 *     spec is renderable on every lane (the lane is just a view onto
 *     the shared keyframe set, identical to the single-element case).
 *   - Only `kind: 'custom'` specs contribute. Preset specs aren't
 *     editable on the timeline grid so they're skipped silently.
 *   - For EMPHASIS we flatten to the first custom spec (matching the
 *     6.4 single-spec-per-category behaviour).
 */
export function collectKeyframesForLane(
  category: AnimationCategory,
  _laneKey: LaneKey,
  activeElementIds: readonly string[],
  reader: SpecReader,
): KeyframeRenderEntry[] {
  const out: KeyframeRenderEntry[] = [];
  for (const id of activeElementIds) {
    const animations = reader.getElementAnimations(id);
    const spec = readCustomSpecForCategory(animations, category);
    if (!spec) continue;
    const color = getColorForElementId(id, activeElementIds);
    spec.keyframes.forEach((kf, i) => {
      out.push({
        elementId: id,
        kfIndex: i,
        time: kf.time,
        color,
      });
    });
  }
  return out;
}

/**
 * Read the active custom spec for a category off an
 * `ElementAnimations` snapshot. Returns `null` if the slot is empty
 * or the slot holds a preset (presets aren't editable on the grid).
 */
export function readCustomSpecForCategory(
  animations: ElementAnimations,
  category: AnimationCategory,
): CustomAnimationSpec | null {
  if (category === AnimationCategory.ENTRANCE) {
    const entrance: AnimationSpec | null | undefined = animations.entrance;
    if (entrance && entrance.kind === 'custom') return entrance;
    return null;
  }
  if (category === AnimationCategory.EXIT) {
    const exit: AnimationSpec | null | undefined = animations.exit;
    if (exit && exit.kind === 'custom') return exit;
    return null;
  }
  // EMPHASIS — flatten to the first custom entry to match 6.4 behaviour.
  const list: AnimationSpec[] = animations.emphasis ?? [];
  for (const candidate of list) {
    if (candidate.kind === 'custom') return candidate;
  }
  return null;
}
