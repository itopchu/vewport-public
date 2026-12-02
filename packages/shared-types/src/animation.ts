/**
 * Per-element animation schema used by the Designer (authoring) and the
 * Player (execution). The shape is intentionally serialisable so it can
 * round-trip through `design.animation_data` JSONB and REST payloads.
 *
 * Session 5.5 Phase 5 — Custom Keyframes + Emphasis Loop.
 *
 * `AnimationSpec` is a discriminated union on `kind`:
 *   - `'preset'`: one of 16 built-in presets (Session 5.0 legacy surface).
 *   - `'custom'`: a hand-authored keyframe timeline (Session 5.5).
 *
 * The player executes entrance + exit + emphasis for both kinds. Emphasis
 * loops until teardown via `playEmphasisLoop` in `@vewport/animation-engine`.
 */

import { AnimationCategory } from './enums';

export { AnimationCategory };

/**
 * Closed list of built-in preset identifiers. 28 total:
 *   - 10 entrance
 *   - 10 exit
 *   - 8 emphasis
 */
export type AnimationPresetId =
  // Entrance (10)
  | 'fade-in'
  | 'slide-in-left'
  | 'slide-in-right'
  | 'slide-in-up'
  | 'slide-in-down'
  | 'zoom-in'
  | 'rise-in'
  | 'blur-in'
  | 'pop-in'
  | 'flip-in'
  // Exit (10)
  | 'fade-out'
  | 'slide-out-left'
  | 'slide-out-right'
  | 'slide-out-up'
  | 'slide-out-down'
  | 'zoom-out'
  | 'sink-out'
  | 'blur-out'
  | 'pop-out'
  | 'flip-out'
  // Emphasis (8)
  | 'pulse'
  | 'shake'
  | 'bounce'
  | 'flash'
  | 'glow'
  | 'float'
  | 'wiggle'
  | 'tada';

/**
 * CSS/WAAPI easing keyword. Keeping this as a closed union means the
 * designer's dropdown and the runner agree 1:1 on what is valid.
 */
export type AnimationEasing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out';

/**
 * A single keyframe in a custom timeline. `time` is a normalised 0..1
 * fraction of the owning spec's `durationMs` (matches WAAPI `offset`).
 * `properties` is a flat CSS map — e.g. `{ opacity: 0.5, transform: 'translateX(10px)' }`.
 *
 * `easing` is an optional per-keyframe override. When set it controls
 * the interpolation curve from THIS keyframe to the next. When omitted,
 * the segment inherits the spec-level `easing` supplied in the outer
 * `KeyframeAnimationOptions`. Mirrors WAAPI's native per-keyframe
 * `easing` field — set it on the source keyframe, not the destination.
 */
export interface CustomKeyframe {
  time: number;
  properties: Record<string, string | number>;
  easing?: AnimationEasing;
}

/**
 * Fields every spec carries regardless of `kind`. Iteration count applies
 * to emphasis loops; entrance / exit always play exactly once.
 *
 * Use `Infinity` (number) or the literal `'infinite'` for a never-ending
 * loop — both map to WAAPI's `'infinite'` at runtime. The string variant
 * is friendlier for serialisation and Designer dropdowns; the numeric
 * `Infinity` variant is preserved for backward compatibility with 5.5
 * call-sites.
 */
export interface AnimationSpecBase {
  category: AnimationCategory;
  durationMs: number;
  delayMs: number;
  easing: AnimationEasing;
  iterationCount?: number | 'infinite';
}

/**
 * Preset variant — references a built-in keyframe builder by id.
 */
export interface PresetAnimationSpec extends AnimationSpecBase {
  kind: 'preset';
  preset: AnimationPresetId;
}

/**
 * Custom variant — carries an explicit keyframe timeline the runner
 * feeds straight into WAAPI.
 */
export interface CustomAnimationSpec extends AnimationSpecBase {
  kind: 'custom';
  name: string;
  keyframes: CustomKeyframe[];
}

/**
 * Discriminated union of every supported animation authoring shape.
 */
export type AnimationSpec = PresetAnimationSpec | CustomAnimationSpec;

/**
 * All animations attached to a single design element.
 *
 * - `entrance`: at most one (or null/undefined = none).
 * - `exit`: at most one.
 * - `emphasis`: N in order. The player loops through the array and
 *   restarts once the last one finishes, until teardown cancels it.
 */
export interface ElementAnimations {
  entrance?: AnimationSpec | null;
  emphasis?: AnimationSpec[];
  exit?: AnimationSpec | null;
}

/**
 * The canonical shape persisted into `design.animation_data`. Keyed by
 * the element's engine id (same id renderer writes as `data-element-id`
 * in the DOM).
 */
export interface DesignAnimations {
  byElementId: Record<string, ElementAnimations>;
}

/**
 * Tuple of (category, spec) used when a caller only needs the minimal
 * slot identifier + spec (e.g. the designer's "selected preset" state).
 */
export interface AnimationSlot {
  category: AnimationCategory;
  spec: AnimationSpec;
}

/**
 * Promote a legacy Session-5.0-shape spec (no `kind` field) into the
 * 5.5 discriminated-union shape. Returns well-formed specs unchanged.
 *
 * Used on deserialize so designs authored before 5.5 continue to load.
 * Throws if the input is not a recognisable spec shape — the caller
 * decides whether to drop the entry or surface the error.
 */
export function migrateLegacyAnimationSpec(raw: unknown): AnimationSpec {
  if (!raw || typeof raw !== 'object') {
    throw new Error('migrateLegacyAnimationSpec: expected object, got ' + typeof raw);
  }
  const candidate = raw as Record<string, unknown>;
  const kind = candidate.kind;
  if (kind === 'preset' || kind === 'custom') {
    return candidate as unknown as AnimationSpec;
  }
  if (kind === undefined && typeof candidate.preset === 'string') {
    const rawIter = candidate.iterationCount;
    const iterationCount: number | 'infinite' | undefined =
      rawIter === 'infinite'
        ? 'infinite'
        : typeof rawIter === 'number'
          ? rawIter
          : undefined;
    return {
      kind: 'preset',
      preset: candidate.preset as AnimationPresetId,
      category: candidate.category as AnimationCategory,
      durationMs: typeof candidate.durationMs === 'number' ? candidate.durationMs : 0,
      delayMs: typeof candidate.delayMs === 'number' ? candidate.delayMs : 0,
      easing: (candidate.easing ?? 'ease-out') as AnimationEasing,
      iterationCount,
    };
  }
  throw new Error('migrateLegacyAnimationSpec: unrecognised spec shape');
}

/**
 * Convenience factory for the Designer when the operator toggles a
 * category into "custom" mode — seeds an empty timeline with sane
 * category-appropriate defaults.
 */
export function defaultCustomSpec(category: AnimationCategory): CustomAnimationSpec {
  return {
    kind: 'custom',
    name: 'Custom ' + category.toLowerCase(),
    category,
    durationMs: 1000,
    delayMs: 0,
    easing: 'ease-out',
    iterationCount: 1,
    keyframes: [],
  };
}
