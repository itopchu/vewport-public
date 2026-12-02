export { PlayerEngine } from './PlayerEngine';
export type {
  PlayerEngineEvents,
  PlayerEngineOptions,
  PlayerStatus,
} from './PlayerEngine';

export { ContentRenderer } from './ContentRenderer';
export type {
  ContentFailureListener,
  ContentRendererOptions,
  ContentTransitionListener,
  ContentTransitionSnapshot,
} from './ContentRenderer';

export { DiagnosticsReporter, classifyFailure } from './DiagnosticsReporter';
export type {
  DiagnosticInput,
  DiagnosticSource,
  DiagnosticsReporterOptions,
} from './DiagnosticsReporter';

export { AnalyticsReporter } from './AnalyticsReporter';
export type {
  AnalyticsEventInput,
  AnalyticsReporterOptions,
} from './AnalyticsReporter';

export { SocketManager } from './SocketManager';
export type {
  CommandEnvelope,
  ConfigUpdatedEvent,
  ContentUpdatedEvent,
  ScreenStatusEvent,
  SocketEvent,
  SocketEventHandler,
  SocketEventPayloads,
  SocketLifecycleEvent,
  SocketManagerOptions,
  SocketServerEvent,
} from './SocketManager';

export { AnimationRunner } from './AnimationRunner';

export { CompositionRenderer } from './CompositionRenderer';
export type {
  CompositionRendererOptions,
  CompositionScreenResolution,
} from './CompositionRenderer';

export {
  MediaPlacementRenderer,
  fitModeToObjectFit,
} from './MediaPlacementRenderer';
export type {
  MediaPlacementFailureListener,
  MediaPlacementRendererOptions,
  MediaPlacementSpec,
} from './MediaPlacementRenderer';

// Schedule resolution moved server-side in Session 4.4 (Decision #79).
// Player receives schedule-resolved content via content:updated events.

