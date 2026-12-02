export { DesignEngine } from './DesignEngine';
export type {
  ElementPreviewBounds,
  ElementPreviewStyle,
} from './DesignEngine';
export {
  createWidgetPluginElement,
  seedWidgetPluginConfig,
  type CreateWidgetPluginElementParams,
} from './elements/WidgetPluginElement';
export { MediaUrlCache } from './MediaUrlCache';
export type {
  MediaUrlCacheOptions,
  SignedMediaUrlFetcher,
  SignedMediaUrlResult,
} from './MediaUrlCache';
export {
  DISPLAY_ZOOM_HEADROOM,
  displayTargetWidthPx,
  pickDisplayVariantUrl,
} from './media-variant-picker';
export type { Alignment, DistributeAxis } from './SelectionManager';
export {
  DEFAULT_BACKGROUND_COLOR,
  DEFAULT_GRID_SIZE,
  DEFAULT_HISTORY_DEBOUNCE_MS,
  DEFAULT_HISTORY_LIMIT,
  DESIGN_DATA_VERSION,
  DESIGN_ENGINE_VERSION,
  ElementType,
  type DesignData,
  type DesignDataMetadata,
  type DesignEngineEvent,
  type DesignEngineOptions,
  type ElementConfig,
  type ElementProperties,
  type LayerNode,
  type ShapeKind,
  type TextElementProperties,
  type ImageElementProperties,
  type VideoElementProperties,
  type ShapeElementProperties,
} from '@vewport/shared-types';

export {
  ANIMATION_PRESETS,
  defaultSpecFor,
  getPresetMeta,
  getPresetsForCategory,
  type AnimationPresetMeta,
} from './animations/catalogue';

// Re-export animation types so designer consumers can import one
// package and get both the engine and the types.
export {
  AnimationCategory,
  defaultCustomSpec,
  migrateLegacyAnimationSpec,
  type AnimationEasing,
  type AnimationPresetId,
  type AnimationSpec,
  type AnimationSlot,
  type CustomAnimationSpec,
  type CustomKeyframe,
  type DesignAnimations,
  type ElementAnimations,
  type PresetAnimationSpec,
} from '@vewport/shared-types';
