import type { AnimationPresetId } from '@vewport/shared-types';

/**
 * WAAPI keyframe builders for every preset in the design system.
 *
 * A preset is a pure function from `Element` → `Keyframe[]`. The element
 * is passed so presets can read dimensions when needed; most presets are
 * dimension-agnostic and just emit percentage-based transforms.
 *
 * All keyframes assume the element is painted at its "resting" state
 * before the animation plays (what the player / designer already do).
 * Entrance presets therefore start OFF-SCREEN / INVISIBLE and end AT
 * REST; exit presets start AT REST and end OFF-SCREEN / INVISIBLE;
 * emphasis presets start and end at the same visual state.
 */
export type PresetKeyframes = Keyframe[];
export type PresetBuilder = (el: Element) => PresetKeyframes;

function fadeIn(): PresetKeyframes {
  return [{ opacity: 0 }, { opacity: 1 }];
}

function fadeOut(): PresetKeyframes {
  return [{ opacity: 1 }, { opacity: 0 }];
}

function slideIn(dx: string, dy: string): PresetKeyframes {
  return [
    { transform: `translate(${dx}, ${dy})`, opacity: 0 },
    { transform: 'translate(0, 0)', opacity: 1 },
  ];
}

function slideOut(dx: string, dy: string): PresetKeyframes {
  return [
    { transform: 'translate(0, 0)', opacity: 1 },
    { transform: `translate(${dx}, ${dy})`, opacity: 0 },
  ];
}

function zoomIn(): PresetKeyframes {
  return [
    { transform: 'scale(0.5)', opacity: 0 },
    { transform: 'scale(1)', opacity: 1 },
  ];
}

function zoomOut(): PresetKeyframes {
  return [
    { transform: 'scale(1)', opacity: 1 },
    { transform: 'scale(1.5)', opacity: 0 },
  ];
}

function pulse(): PresetKeyframes {
  return [
    { transform: 'scale(1)', offset: 0 },
    { transform: 'scale(1.08)', offset: 0.5 },
    { transform: 'scale(1)', offset: 1 },
  ];
}

function shake(): PresetKeyframes {
  return [
    { transform: 'translateX(0)', offset: 0 },
    { transform: 'translateX(-6px)', offset: 0.1 },
    { transform: 'translateX(6px)', offset: 0.2 },
    { transform: 'translateX(-6px)', offset: 0.3 },
    { transform: 'translateX(6px)', offset: 0.4 },
    { transform: 'translateX(-6px)', offset: 0.5 },
    { transform: 'translateX(6px)', offset: 0.6 },
    { transform: 'translateX(-6px)', offset: 0.7 },
    { transform: 'translateX(6px)', offset: 0.8 },
    { transform: 'translateX(-4px)', offset: 0.9 },
    { transform: 'translateX(0)', offset: 1 },
  ];
}

function bounce(): PresetKeyframes {
  return [
    { transform: 'translateY(0)', offset: 0 },
    { transform: 'translateY(-16px)', offset: 0.25 },
    { transform: 'translateY(0)', offset: 0.5 },
    { transform: 'translateY(-8px)', offset: 0.75 },
    { transform: 'translateY(0)', offset: 1 },
  ];
}

/**
 * Two-cycle opacity strobe. The luminance swing is intentionally shallow
 * (1 → 0.2, never to fully black) to keep contrast change modest, but the
 * dominant photosensitivity safeguard is FREQUENCY, not depth: this preset
 * emits two flashes over the spec's `durationMs`, so the runner clamps that
 * duration up to {@link MIN_FLASH_PERIOD_MS} (and skips it entirely under
 * reduced motion) to stay below the WCAG 2.3.1 three-flashes-per-second
 * seizure threshold. See `runner.ts`.
 */
function flash(): PresetKeyframes {
  return [
    { opacity: 1, offset: 0 },
    { opacity: 0.2, offset: 0.25 },
    { opacity: 1, offset: 0.5 },
    { opacity: 0.2, offset: 0.75 },
    { opacity: 1, offset: 1 },
  ];
}

/**
 * Soft halo that swells and recedes. Pure box-shadow (no opacity strobe,
 * no transform) so it never moves or flashes — a calm "look here" cue that
 * loops cleanly (start == end). The shadow is a translucent white so it
 * reads on any element colour without clashing with the brand palette.
 */
function glow(): PresetKeyframes {
  return [
    { boxShadow: '0 0 0 0 rgba(255,255,255,0)', offset: 0 },
    { boxShadow: '0 0 24px 6px rgba(255,255,255,0.55)', offset: 0.5 },
    { boxShadow: '0 0 0 0 rgba(255,255,255,0)', offset: 1 },
  ];
}

/** Gentle vertical bob — a slow, smooth hover that settles back to rest. */
function float(): PresetKeyframes {
  return [
    { transform: 'translateY(0)', offset: 0 },
    { transform: 'translateY(-8px)', offset: 0.5 },
    { transform: 'translateY(0)', offset: 1 },
  ];
}

/** Small playful rotation wobble that returns to upright. */
function wiggle(): PresetKeyframes {
  return [
    { transform: 'rotate(0deg)', offset: 0 },
    { transform: 'rotate(-3deg)', offset: 0.25 },
    { transform: 'rotate(3deg)', offset: 0.75 },
    { transform: 'rotate(0deg)', offset: 1 },
  ];
}

/**
 * Gentle lift + fade — a subtle, premium "appear" that travels only a short
 * fixed distance (vs the full-height `slide-in-up`). Starts slightly below its
 * resting spot and rises into place.
 */
function riseIn(): PresetKeyframes {
  return [
    { transform: 'translateY(40px)', opacity: 0 },
    { transform: 'translateY(0)', opacity: 1 },
  ];
}

/** Mirror of {@link riseIn}: settles down a short distance while fading out. */
function sinkOut(): PresetKeyframes {
  return [
    { transform: 'translateY(0)', opacity: 1 },
    { transform: 'translateY(40px)', opacity: 0 },
  ];
}

/** Soft-focus reveal — fades up from a blur into sharp focus. */
function blurIn(): PresetKeyframes {
  return [
    { filter: 'blur(12px)', opacity: 0 },
    { filter: 'blur(0px)', opacity: 1 },
  ];
}

/** Mirror of {@link blurIn}: drifts out of focus while fading out. */
function blurOut(): PresetKeyframes {
  return [
    { filter: 'blur(0px)', opacity: 1 },
    { filter: 'blur(12px)', opacity: 0 },
  ];
}

/** Energetic scale-up with an overshoot that settles to rest. */
function popIn(): PresetKeyframes {
  return [
    { transform: 'scale(0.8)', opacity: 0, offset: 0 },
    { transform: 'scale(1.08)', opacity: 1, offset: 0.7 },
    { transform: 'scale(1)', opacity: 1, offset: 1 },
  ];
}

/** Mirror of {@link popIn}: a pop then shrinks away. */
function popOut(): PresetKeyframes {
  return [
    { transform: 'scale(1)', opacity: 1, offset: 0 },
    { transform: 'scale(1.08)', opacity: 1, offset: 0.3 },
    { transform: 'scale(0.8)', opacity: 0, offset: 1 },
  ];
}

/**
 * 3D flip in, hinged on the element's TOP edge — a departure-board "flap down"
 * reveal. The renderer paints elements with `transform-origin: 0 0`, and
 * `rotateX` pivots about the horizontal axis through that origin, so the flip
 * is origin-AGNOSTIC like every other transform preset (no `transformOrigin`
 * override that would persist via `fill: both` and mis-pivot the element). The
 * held final frame is `rotateX(0deg)` — an identity transform — so it rests
 * flat. NOTE: like all transform presets, an element with a design ROTATION
 * loses it for the animation's duration (WAAPI replaces the base transform);
 * fine for the common, unrotated case.
 */
function flipIn(): PresetKeyframes {
  return [
    { transform: 'perspective(800px) rotateX(-90deg)', opacity: 0 },
    { transform: 'perspective(800px) rotateX(0deg)', opacity: 1 },
  ];
}

/** Mirror of {@link flipIn}: flaps away on its top-edge hinge while fading. */
function flipOut(): PresetKeyframes {
  return [
    { transform: 'perspective(800px) rotateX(0deg)', opacity: 1 },
    { transform: 'perspective(800px) rotateX(90deg)', opacity: 0 },
  ];
}

/**
 * Celebratory "tada" — a wind-up, then a scaled side-to-side wobble that
 * settles back to rest. Combines scale + rotation (distinct from `pulse`'s
 * pure scale and `wiggle`'s pure rotation). Starts and ends at rest, so it
 * loops cleanly as an emphasis beat.
 */
function tada(): PresetKeyframes {
  return [
    { transform: 'scale(1) rotate(0deg)', offset: 0 },
    { transform: 'scale(0.93) rotate(-3deg)', offset: 0.1 },
    { transform: 'scale(1.06) rotate(3deg)', offset: 0.3 },
    { transform: 'scale(1.06) rotate(-3deg)', offset: 0.5 },
    { transform: 'scale(1.06) rotate(3deg)', offset: 0.7 },
    { transform: 'scale(1) rotate(0deg)', offset: 1 },
  ];
}

/**
 * Static builder map — O(1) preset lookup and exhaustive by construction.
 */
const BUILDERS: Record<AnimationPresetId, PresetBuilder> = {
  // Entrance
  'fade-in': () => fadeIn(),
  'slide-in-left': () => slideIn('-100%', '0'),
  'slide-in-right': () => slideIn('100%', '0'),
  'slide-in-up': () => slideIn('0', '100%'),
  'slide-in-down': () => slideIn('0', '-100%'),
  'zoom-in': () => zoomIn(),
  'rise-in': () => riseIn(),
  'blur-in': () => blurIn(),
  'pop-in': () => popIn(),
  'flip-in': () => flipIn(),
  // Exit
  'fade-out': () => fadeOut(),
  'slide-out-left': () => slideOut('-100%', '0'),
  'slide-out-right': () => slideOut('100%', '0'),
  'slide-out-up': () => slideOut('0', '-100%'),
  'slide-out-down': () => slideOut('0', '100%'),
  'zoom-out': () => zoomOut(),
  'sink-out': () => sinkOut(),
  'blur-out': () => blurOut(),
  'pop-out': () => popOut(),
  'flip-out': () => flipOut(),
  // Emphasis
  pulse: () => pulse(),
  shake: () => shake(),
  bounce: () => bounce(),
  flash: () => flash(),
  glow: () => glow(),
  float: () => float(),
  wiggle: () => wiggle(),
  tada: () => tada(),
};

/**
 * Resolve a preset id into WAAPI keyframes. Returns a fresh array each
 * call so callers can safely mutate (e.g. inject offset overrides).
 *
 * Throws if the preset id is not one we built — which is unreachable at
 * runtime if callers respect the `AnimationPresetId` union, but we
 * surface a clear error for anything that bypasses typing.
 */
export function getKeyframesForPreset(
  preset: AnimationPresetId,
  el: Element,
): PresetKeyframes {
  const builder = BUILDERS[preset];
  if (!builder) {
    throw new Error(`getKeyframesForPreset: unknown preset "${preset}"`);
  }
  return builder(el);
}

/**
 * Enumerated list of every preset id in the catalogue. Useful for UI
 * code that wants to iterate over the full set.
 */
export const ALL_PRESET_IDS: readonly AnimationPresetId[] = Object.freeze([
  'fade-in',
  'slide-in-left',
  'slide-in-right',
  'slide-in-up',
  'slide-in-down',
  'zoom-in',
  'rise-in',
  'blur-in',
  'pop-in',
  'flip-in',
  'fade-out',
  'slide-out-left',
  'slide-out-right',
  'slide-out-up',
  'slide-out-down',
  'zoom-out',
  'sink-out',
  'blur-out',
  'pop-out',
  'flip-out',
  'pulse',
  'shake',
  'bounce',
  'flash',
  'glow',
  'float',
  'wiggle',
  'tada',
] as const);
