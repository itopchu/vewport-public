import {
  AnimationCategory,
  type AnimationPresetId,
  type PresetAnimationSpec,
} from '@vewport/shared-types';

/**
 * Human-facing metadata for the designer's preset browser. Values are
 * intentionally hand-written (not derived) so copy can differ from the
 * underlying id — e.g. `fade-in` → "Fade in" — without a lookup table.
 */
export interface AnimationPresetMeta {
  id: AnimationPresetId;
  category: AnimationCategory;
  name: string;
  description: string;
}

/**
 * Full catalogue — keep order stable so the designer UI grid doesn't
 * shuffle between renders. Grouped by category for readability.
 */
export const ANIMATION_PRESETS: readonly AnimationPresetMeta[] = Object.freeze([
  // Entrance -----------------------------------------------------------
  {
    id: 'fade-in',
    category: AnimationCategory.ENTRANCE,
    name: 'Fade in',
    description: 'Soft opacity fade from 0 to 1.',
  },
  {
    id: 'slide-in-left',
    category: AnimationCategory.ENTRANCE,
    name: 'Slide in (left)',
    description: 'Translate in from the element\'s left edge.',
  },
  {
    id: 'slide-in-right',
    category: AnimationCategory.ENTRANCE,
    name: 'Slide in (right)',
    description: 'Translate in from the element\'s right edge.',
  },
  {
    id: 'slide-in-up',
    category: AnimationCategory.ENTRANCE,
    name: 'Slide in (up)',
    description: 'Translate in from below, settling upward.',
  },
  {
    id: 'slide-in-down',
    category: AnimationCategory.ENTRANCE,
    name: 'Slide in (down)',
    description: 'Translate in from above, settling downward.',
  },
  {
    id: 'zoom-in',
    category: AnimationCategory.ENTRANCE,
    name: 'Zoom in',
    description: 'Scale up from 50 percent while fading in.',
  },
  {
    id: 'rise-in',
    category: AnimationCategory.ENTRANCE,
    name: 'Rise in',
    description: 'Gentle lift into place while fading in.',
  },
  {
    id: 'blur-in',
    category: AnimationCategory.ENTRANCE,
    name: 'Blur in',
    description: 'Sharpens from a soft blur as it fades in.',
  },
  {
    id: 'pop-in',
    category: AnimationCategory.ENTRANCE,
    name: 'Pop in',
    description: 'Scales up with a slight overshoot, then settles.',
  },
  {
    id: 'flip-in',
    category: AnimationCategory.ENTRANCE,
    name: 'Flip in',
    description: '3D card flip in around its horizontal axis.',
  },
  // Exit ---------------------------------------------------------------
  {
    id: 'fade-out',
    category: AnimationCategory.EXIT,
    name: 'Fade out',
    description: 'Soft opacity fade from 1 to 0.',
  },
  {
    id: 'slide-out-left',
    category: AnimationCategory.EXIT,
    name: 'Slide out (left)',
    description: 'Translate out to the left edge.',
  },
  {
    id: 'slide-out-right',
    category: AnimationCategory.EXIT,
    name: 'Slide out (right)',
    description: 'Translate out to the right edge.',
  },
  {
    id: 'slide-out-up',
    category: AnimationCategory.EXIT,
    name: 'Slide out (up)',
    description: 'Translate up and fade out.',
  },
  {
    id: 'slide-out-down',
    category: AnimationCategory.EXIT,
    name: 'Slide out (down)',
    description: 'Translate down and fade out.',
  },
  {
    id: 'zoom-out',
    category: AnimationCategory.EXIT,
    name: 'Zoom out',
    description: 'Scale up to 150 percent while fading out.',
  },
  {
    id: 'sink-out',
    category: AnimationCategory.EXIT,
    name: 'Sink out',
    description: 'Settles down a short distance while fading out.',
  },
  {
    id: 'blur-out',
    category: AnimationCategory.EXIT,
    name: 'Blur out',
    description: 'Drifts out of focus as it fades out.',
  },
  {
    id: 'pop-out',
    category: AnimationCategory.EXIT,
    name: 'Pop out',
    description: 'A small pop, then shrinks away while fading out.',
  },
  {
    id: 'flip-out',
    category: AnimationCategory.EXIT,
    name: 'Flip out',
    description: '3D card flip out around its horizontal axis.',
  },
  // Emphasis -----------------------------------------------------------
  {
    id: 'pulse',
    category: AnimationCategory.EMPHASIS,
    name: 'Pulse',
    description: 'Gentle scale up then back to rest.',
  },
  {
    id: 'shake',
    category: AnimationCategory.EMPHASIS,
    name: 'Shake',
    description: 'Rapid horizontal shake to grab attention.',
  },
  {
    id: 'bounce',
    category: AnimationCategory.EMPHASIS,
    name: 'Bounce',
    description: 'Vertical hop that settles back to rest.',
  },
  {
    id: 'flash',
    category: AnimationCategory.EMPHASIS,
    name: 'Flash',
    description: 'Opacity pulse — peek-a-boo emphasis.',
  },
  {
    id: 'glow',
    category: AnimationCategory.EMPHASIS,
    name: 'Glow',
    description: 'Soft halo that swells and fades — a calm "look here" cue.',
  },
  {
    id: 'float',
    category: AnimationCategory.EMPHASIS,
    name: 'Float',
    description: 'Gentle vertical bob that settles back to rest.',
  },
  {
    id: 'wiggle',
    category: AnimationCategory.EMPHASIS,
    name: 'Wiggle',
    description: 'Small playful rotation wobble that returns upright.',
  },
  {
    id: 'tada',
    category: AnimationCategory.EMPHASIS,
    name: 'Tada',
    description: 'Celebratory wind-up and wobble — a festive "look here".',
  },
]);

/**
 * Fast lookup used by panels that render a grid for a single tab.
 */
export function getPresetsForCategory(
  category: AnimationCategory,
): AnimationPresetMeta[] {
  return ANIMATION_PRESETS.filter((p) => p.category === category);
}

/**
 * Lookup by id — returns `null` instead of throwing so callers can
 * degrade gracefully when hydrating stale design data that referenced
 * a preset we've since retired.
 */
export function getPresetMeta(id: AnimationPresetId): AnimationPresetMeta | null {
  return ANIMATION_PRESETS.find((p) => p.id === id) ?? null;
}

/**
 * Default spec applied when the user first picks a preset in the UI —
 * sane durations differ by category.
 */
export function defaultSpecFor(
  id: AnimationPresetId,
  category: AnimationCategory,
): PresetAnimationSpec {
  switch (category) {
    case AnimationCategory.ENTRANCE:
      return {
        kind: 'preset',
        preset: id,
        category,
        durationMs: 600,
        delayMs: 0,
        easing: 'ease-out',
      };
    case AnimationCategory.EXIT:
      return {
        kind: 'preset',
        preset: id,
        category,
        durationMs: 500,
        delayMs: 0,
        easing: 'ease-in',
      };
    case AnimationCategory.EMPHASIS:
      return {
        kind: 'preset',
        preset: id,
        category,
        durationMs: 800,
        delayMs: 0,
        easing: 'ease-in-out',
        iterationCount: 1,
      };
    default:
      return {
        kind: 'preset',
        preset: id,
        category,
        durationMs: 500,
        delayMs: 0,
        easing: 'ease-out',
      };
  }
}
