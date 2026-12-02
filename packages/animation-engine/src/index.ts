export {
  ALL_PRESET_IDS,
  getKeyframesForPreset,
  type PresetBuilder,
  type PresetKeyframes,
} from './presets';
export {
  playAnimation,
  playAnimationsParallel,
  playAnimationsSequential,
  playDesignAnimations,
  playEmphasisLoop,
  type AnimationTarget,
  type ElementResolver,
  type PlayDesignAnimationsOptions,
} from './runner';
export {
  setAnimationEngineLogger,
  type AnimationEngineLogger,
} from './logger';
export {
  MIN_FLASH_PERIOD_MS,
  prefersReducedMotion,
  reduceSpecForMotion,
} from './reduced-motion';

// Re-export the shared-types animation surface so consumers can import
// one package and get everything they need to author + execute.
export type {
  AnimationEasing,
  AnimationPresetId,
  AnimationSlot,
  AnimationSpec,
  CustomAnimationSpec,
  CustomKeyframe,
  DesignAnimations,
  ElementAnimations,
  PresetAnimationSpec,
} from '@vewport/shared-types';
export {
  AnimationCategory,
  defaultCustomSpec,
  migrateLegacyAnimationSpec,
} from '@vewport/shared-types';
