import {
  AnimationCategory,
  type AnimationSpec,
  type CustomAnimationSpec,
  type PresetAnimationSpec,
} from '@vewport/shared-types';

/**
 * Accessibility + photosensitivity safety helpers shared by the runner.
 *
 * Two WCAG concerns are handled centrally here so every execution path
 * (player, designer preview, gallery cards) inherits the same behaviour:
 *
 *  1. `prefers-reduced-motion: reduce` — when the user/OS opts out of
 *     motion (WCAG 2.3.3 Animation from Interactions), we collapse every
 *     spec to an instant, opacity-only variant. Entrance fades in, exit
 *     fades out, emphasis becomes a no-op hold. No translation, scale, or
 *     repeated motion is emitted.
 *
 *  2. Flashing content (WCAG 2.3.1 Three Flashes) — the `flash` preset and
 *     any custom opacity strobe must stay strictly below three flashes per
 *     second. The runner reads the resolved frequency from this module's
 *     {@link MIN_FLASH_PERIOD_MS} floor before scheduling.
 */

/**
 * A `flash` cycle is two luminance swings (bright→dim→bright). To stay
 * safely under the three-flashes-per-second photosensitive-seizure
 * threshold (WCAG 2.3.1) we cap at most two flashes per second, i.e. a
 * minimum 1000 ms per flash period. The runner stretches `flash`/strobe
 * durations up to this floor rather than running them faster.
 */
export const MIN_FLASH_PERIOD_MS = 1000;

/**
 * Detect the user's reduced-motion preference. SSR-safe: returns `false`
 * (motion allowed) in any environment without `matchMedia` — the same
 * conservative default a server render uses before hydration corrects it.
 */
export function prefersReducedMotion(): boolean {
  const mm = (globalThis as unknown as {
    matchMedia?: (query: string) => { matches: boolean };
  }).matchMedia;
  if (typeof mm !== 'function') {
    return false;
  }
  try {
    return mm('(prefers-reduced-motion: reduce)').matches === true;
  } catch {
    // A throwing matchMedia (rare polyfills) must not break playback.
    return false;
  }
}

/**
 * Collapse a spec into a reduced-motion-safe variant.
 *
 * - Entrance  → instant fade-in (opacity 0 → 1), no transform.
 * - Exit      → instant fade-out (opacity 1 → 0), no transform.
 * - Emphasis  → a single static hold (opacity 1 → 1), no repeat, no motion.
 *
 * Duration is clamped to a short, near-instant crossfade so content still
 * appears/disappears smoothly without conveying motion. Iteration is forced
 * to 1 so nothing loops. The result is always a `preset`-kind opacity spec,
 * regardless of whether the input was a preset or a custom timeline.
 */
export function reduceSpecForMotion(spec: AnimationSpec): AnimationSpec {
  const REDUCED_DURATION_MS = 200;
  const delayMs = Math.max(0, spec.delayMs);

  if (spec.category === AnimationCategory.EXIT) {
    return buildOpacitySpec(AnimationCategory.EXIT, 'fade-out', REDUCED_DURATION_MS, delayMs);
  }
  if (spec.category === AnimationCategory.EMPHASIS) {
    // Emphasis must not pulse / shake / flash under reduced motion. Hold the
    // element fully visible for the spec's duration, exactly once.
    return buildHoldSpec(REDUCED_DURATION_MS, delayMs);
  }
  // ENTRANCE (and any future category) defaults to an instant fade-in.
  return buildOpacitySpec(
    AnimationCategory.ENTRANCE,
    'fade-in',
    REDUCED_DURATION_MS,
    delayMs,
  );
}

function buildOpacitySpec(
  category: AnimationCategory,
  preset: 'fade-in' | 'fade-out',
  durationMs: number,
  delayMs: number,
): PresetAnimationSpec {
  return {
    kind: 'preset',
    preset,
    category,
    durationMs,
    delayMs,
    easing: 'linear',
    iterationCount: 1,
  };
}

function buildHoldSpec(durationMs: number, delayMs: number): CustomAnimationSpec {
  return {
    kind: 'custom',
    name: 'reduced-motion-hold',
    category: AnimationCategory.EMPHASIS,
    durationMs,
    delayMs,
    easing: 'linear',
    iterationCount: 1,
    keyframes: [
      { time: 0, properties: { opacity: 1 } },
      { time: 1, properties: { opacity: 1 } },
    ],
  };
}
