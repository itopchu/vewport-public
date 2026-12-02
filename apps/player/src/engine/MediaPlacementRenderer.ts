/**
 * `MediaPlacementRenderer` moved into `@vewport/renderer` so the player (live
 * screens) and the dashboard preview share ONE media-placement implementation.
 * This module is a thin re-export shim that preserves the player's existing
 * import path (`./MediaPlacementRenderer`) for the engine and its tests; the
 * shared class takes the leveled logger as an injected option (defaulting to a
 * console-backed no-op) instead of importing the player's.
 */
export {
  MediaPlacementRenderer,
  fitModeToObjectFit,
} from '@vewport/renderer';
export type {
  MediaPlacementSpec,
  MediaPlacementRendererOptions,
  MediaPlacementFailureListener,
} from '@vewport/renderer';
