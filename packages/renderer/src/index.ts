export { renderDesignToDOM } from './render';
export {
  ensureFontsReady,
  registerOrgFonts,
  __resetFontsReadyForTests,
} from './fonts';
export type { OrgFontRegistration } from './fonts';
// Third-party widget plugins (ADR 183 / SW2) — the process registry the player
// feeds from PlayerConfig, plus the shared host-side postMessage bridge helper
// (the kiosk consumes the SAME helper — never fork it) and the locked-down
// iframe security constants.
export {
  registerWidgetPlugins,
  getRegisteredWidgetPlugin,
  __resetWidgetPluginsForTests,
} from './widget-plugin-registry';
export {
  createWidgetPluginHostBridge,
} from './widget-plugin-bridge';
export type {
  WidgetPluginHostBridge,
  WidgetPluginHostBridgeOptions,
} from './widget-plugin-bridge';
export {
  WIDGET_PLUGIN_IFRAME_SANDBOX,
  WIDGET_PLUGIN_NO_EGRESS_CSP,
} from './elements/widget-plugin';
export {
  renderLivestreamToDOM,
  isHlsUrl,
  toEmbedUrl,
} from './elements/livestream';
export type { LivestreamRenderHandle } from './elements/livestream';
export { renderEmbedToDOM } from './elements/embed';
export type { EmbedRenderHandle } from './elements/embed';
export { renderStreamToDOM } from './elements/stream';
export type {
  StreamRenderHandle,
  StreamRenderInput,
  StreamProtocolLite,
} from './elements/stream';
export type { StreamSourceAuth } from './elements/video';
export type {
  FabricCanvasJson,
  FabricElementData,
  FabricObject,
  FabricObjectBase,
  RenderHandle,
  RenderOptions,
} from './types';
// Lets a consumer tell "this slot is a hole" from "this video is visible but
// paused" — both arrive through onAssetError with an `unknown` payload.
export { AUTOPLAY_BLOCKED, autoplayBlockedError, isAutoplayBlockedError } from './types';
export {
  fadeIn,
  fadeOut,
  slideIn,
  slideOut,
  wipeIn,
  wipeOut,
  runTransition,
} from './transitions';

// Composition rendering — the single full-composition DOM renderer shared by
// the player (live screens) and the dashboard preview. Renders every placement
// kind (design / media / video / embed / livestream / stream) instead of just
// the primary design, so a media/video/embed item is never a black frame.
export { renderCompositionToDOM } from './composition/render-composition';
export {
  MediaPlacementRenderer,
  fitModeToObjectFit,
} from './composition/media-placement';
export type {
  MediaPlacementSpec,
  MediaPlacementRendererOptions,
  MediaPlacementFailureListener,
} from './composition/media-placement';
export { noopLogger } from './composition/types';
export type {
  CompositionRenderHandle,
  CompositionRenderOptions,
  CompositionScreenResolution,
  RendererLogger,
} from './composition/types';
