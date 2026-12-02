import type {
  KioskEventAck,
  PlayerConfig,
  PlayerWidgetPlugin,
  ScreenCommandPayload,
  ScreenContentPayload,
  ScreenInputEnvelope,
} from '@vewport/shared-types';
import { ScreenCommand, VIDEOWALL_TICK_EVENT } from '@vewport/shared-types';
import { registerOrgFonts, registerWidgetPlugins } from '@vewport/renderer';
import {
  ApiError,
  fetchConfigConditional,
  fetchTileConfigConditional,
  describeError,
} from '../utils/api';
import { contentRawKey, contentSignature } from './content-signature';
import { SnapshotCapturer } from './SnapshotCapturer';
import { setStoredConfig } from '../utils/storage';
import {
  clearWatchdogTripRecord,
  getWatchdogTripRecord,
  setWatchdogTripRecord,
  signatureKey,
  type WatchdogTripReason,
  type WatchdogTripReport,
} from '../utils/watchdog-storage';
import { isTileConfig } from '../utils/deviceKind';
import { isRecorderMode } from '../utils/constants';
import { env } from '../utils/env';
import { logger } from '../utils/logger';
import { AnalyticsReporter } from './AnalyticsReporter';
import {
  ContentRenderer,
  type ContentFailureListener,
  type ContentTransitionListener,
  type ContentTransitionSnapshot,
} from './ContentRenderer';
import { DiagnosticsReporter } from './DiagnosticsReporter';
import { LivePreviewReceiver } from './LivePreviewReceiver';
import { PLACEHOLDER_UNAVAILABLE } from './placeholder-card';
import type { PlaylistPlayheadSnapshot } from './PlaylistRunner';
import {
  SocketManager,
  type CommandEnvelope,
  type ConfigUpdatedEvent,
  type ContentUpdatedEvent,
  type PairingRevokedReason,
  type PlayerPlayheadSample,
} from './SocketManager';

/**
 * PlayerEngine — top-level orchestrator for the player runtime.
 *
 * Owns:
 *   - SocketManager: realtime channel to the API `/screens` namespace
 *   - ContentRenderer: DOM placeholder + overlays (Phase 3 will extend)
 *
 * Exposes a tiny typed event emitter so the React shell can surface
 * connection state, server-issued commands, and config changes without
 * reaching into the internals.
 */

export type PlayerStatus = 'connecting' | 'connected' | 'disconnected' | 'reconnecting';
const CONFIG_RESYNC_TIMEOUT_MS = 10_000;

export interface PlayerEngineEvents {
  status: (status: PlayerStatus) => void;
  command: (cmd: ScreenCommandPayload) => void;
  offline: (isOffline: boolean) => void;
  configUpdated: (config: PlayerConfig) => void;
  /**
   * Server told us the device's pairing has been revoked (admin unlocked
   * the screen, rotated the token, etc). React shell should wipe local
   * state and route back to the pairing screen immediately rather than
   * waiting for the next 401 on an HTTP poll.
   */
  unpaired: (event: { reason: PairingRevokedReason }) => void;
}

export interface PlayerEngineOptions {
  token: string;
  config: PlayerConfig;
  mount: HTMLElement;
}

type EventName = keyof PlayerEngineEvents;

type EventHandlerMap = {
  [K in EventName]: Set<PlayerEngineEvents[K]>;
};

/**
 * ADR 183 — use the canonical optional shared contract. Missing cached
 * catalogues clear the registry; legacy sandboxed delivery cannot execute.
 */
function orgWidgetPluginsOf(
  config: PlayerConfig,
): PlayerWidgetPlugin[] | undefined {
  return config.orgWidgetPlugins;
}

export class PlayerEngine {
  private readonly token: string;
  private config: PlayerConfig;
  /**
   * Video-wall full fork Phase 4 — true when this device paired as a wall TILE
   * (`config.screen.deviceKind === 'tile'`). Latched ONCE from the boot config:
   * a device's kind never changes across a session, and the discriminant is
   * intrinsic to the token (a tile token only ever authenticates tile
   * endpoints). It routes the config poll to `/player/tile/config` and gates OFF
   * the screen-scoped HTTP side-calls (snapshot upload/commit, diagnostics) that
   * a tile token would 401/404 on. A normal screen keeps the exact screen
   * hot-path unchanged.
   */
  private readonly isTile: boolean;
  private readonly mount: HTMLElement;
  private readonly renderer: ContentRenderer;
  private readonly socket: SocketManager;
  private readonly analytics: AnalyticsReporter;
  private readonly diagnostics: DiagnosticsReporter;
  private previewReceiver: LivePreviewReceiver | null = null;
  private readonly handlers: EventHandlerMap = {
    status: new Set(),
    command: new Set(),
    offline: new Set(),
    configUpdated: new Set(),
    unpaired: new Set(),
  };
  private readonly unsubs: Array<() => void> = [];
  private started = false;
  private stopped = false;
  /**
   * Latches true on the first heartbeat clock-offset so a video wall mounted
   * at cold-connect (when the offset was still 0) is re-seeded to the shared
   * clock exactly once. Ongoing drift is handled by `videowall:tick`s.
   */
  private clockReseeded = false;
  /**
   * Periodic refresh of /player/config. Server-issued media URLs are
   * presigned with a 12h TTL; the player must re-fetch *some* time
   * before expiry so it never tries to load a stale URL. The 6h
   * interval gives us at least one full cycle before any URL would
   * have expired and matches typical content-update cadence.
   */
  private urlRefreshTimer: ReturnType<typeof setInterval> | null = null;
  private static readonly URL_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;
  /**
   * One-shot timer armed at the server-announced schedule boundary
   * (`config.activeSchedule.nextBoundaryAt`, shifted by the heartbeat clock
   * offset) so the screen flips content the moment a schedule window opens or
   * closes instead of waiting for the server's 60s ScheduleTickerService
   * sweep. It fires the conditional-ETag config refetch, so a false boundary
   * costs a cheap 304 and the server ticker stays authoritative (the
   * contentSignature dedup absorbs duplicate applies). Re-armed on every
   * applied config; cleared on stop().
   */
  private scheduleBoundaryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Never arm closer than this — absorbs clock jitter right at a boundary. */
  private static readonly SCHEDULE_BOUNDARY_MIN_DELAY_MS = 1_000;
  /**
   * setTimeout delays above 2^31−1 ms overflow and fire ~immediately in
   * browsers, so a boundary further out than ~24.8 days is not armed at all —
   * the 6h url-refresh cycle re-applies config long before then and re-arms
   * the boundary timer on that refetch.
   */
  private static readonly SCHEDULE_BOUNDARY_MAX_DELAY_MS = 2 ** 31 - 1;
  private currentStatus: PlayerStatus = 'connecting';
  /**
   * Guards the one-shot config re-hydrate on the FIRST `connect`. The
   * engine boots from the cached `PlayerConfig` passed to the
   * constructor; content the operator changed during the cold-connect
   * window (between page load and the socket handshake) never reached us
   * via fan-out. We re-pull once on the initial connect to close that
   * gap. Subsequent reconnects are handled by the dedicated `reconnect`
   * handler — this flag stops the `connect` event (which also fires
   * after a reconnect on some transports) from double-fetching.
   */
  private coldConnectHydrated = false;

  /**
   * Last-seen `GET /player/config` ETag, sent back as `If-None-Match` so an
   * unchanged config is answered 304 (no ~MB re-download). Only effective in
   * token delivery mode; presign mode always returns a fresh 200.
   */
  private configEtag: string | null = null;
  private contentPushRevision = 0;
  private issuedConfigRequest = 0;
  private lastAppliedConfigRequest = 0;
  private supersededConfigReload: Promise<void> | null = null;
  private supersededConfigDirty = false;
  private supersededConfigController: AbortController | null = null;
  private supersededConfigDeadline: ReturnType<typeof setTimeout> | null = null;

  /**
   * Content-identity signature of what the renderer is currently showing
   * ({@link contentSignature}). Lets the engine skip a redundant re-render
   * (the cold-connect "flash", a duplicate `content:updated`) when the program
   * is unchanged. Reset to null while playback is locked so unlocking always
   * re-mounts the held content.
   */
  private lastContentSignature: string | null = null;

  /**
   * Raw byte-identity key of the applied payload ({@link contentRawKey} —
   * URLs verbatim, only `assignedAt` stripped). Sprint 4.3: lets a FORCED
   * refresh (6h url-refresh, reconnect) distinguish "byte-identical payload,
   * nothing rotated — skip entirely" from "same program, rotated signed URLs
   * — re-apply through per-kind reconciliation so the fresh URLs reach the
   * DOM before the old presigns expire". Kept in lockstep with
   * {@link lastContentSignature} everywhere the latter is written.
   */
  private lastContentRawKey: string | null = null;

  // ---- Playback watchdog (Sprint 4.1) --------------------------------------
  /**
   * Floor for the stall threshold. Short items (5–15s) would otherwise trip
   * on legitimate throttling (background-tab timer clamping, heavy decode
   * jank); five minutes of CONNECTED zero-progress on a bounded, timer-driven
   * item is far outside any throttle budget and matches the "visibly broken
   * to a passer-by" horizon.
   */
  private static readonly WATCHDOG_MIN_STALL_MS = 5 * 60 * 1000;
  /**
   * Stall threshold as a multiple of the current item's duration. The
   * PlaylistRunner carries two self-correction layers that each act within
   * about one slot (the epoch-grid seek plan and the clock-jump realign), so
   * 3× the slot means at least two whole boundaries were missed AFTER that
   * corrective machinery had every chance to run — a wedge, not jitter.
   */
  private static readonly WATCHDOG_STALL_MULTIPLIER = 3;
  /**
   * Cap on how much wall time a single heartbeat-to-heartbeat gap may add to
   * the observed-stall budget (1.5× the 30s heartbeat cadence). Heartbeats
   * do not fire while suspended or disconnected, so an OS sleep or a network
   * outage contributes at most ONE capped gap on resume: the budget counts
   * only live, connected observation — a wall-clock jump can never
   * fast-forward it into a spurious reload.
   */
  private static readonly WATCHDOG_MAX_GAP_CREDIT_MS = 45_000;
  /**
   * W1 — reload budget: how many watchdog reloads the SAME content (by
   * signature key) may consume within {@link WATCHDOG_BUDGET_WINDOW_MS}
   * before the watchdog DISARMS for that content. `location.reload()` wipes
   * all in-memory watchdog state, so without this persisted budget a
   * deterministically wedging asset (a corrupt video pushed org-wide)
   * reload-cycles every ~5.5 minutes forever. Three trips ≈ three honest
   * chances for a transient wedge to clear; a fourth within the hour is a
   * deterministic wedge — stop reloading and escalate visibility instead.
   */
  private static readonly WATCHDOG_TRIP_BUDGET = 3;
  /** Rolling window of the reload budget; also the "clean hour" that forgets it. */
  private static readonly WATCHDOG_BUDGET_WINDOW_MS = 60 * 60 * 1000;
  /** Identity of the observation window: `itemId + '@' + startedAtMs`. */
  private watchdogStallKey: string | null = null;
  /** Accumulated CONNECTED wall time with zero playhead progress, ms. */
  private watchdogObservedStallMs = 0;
  /** `Date.now()` of the previous watchdog sample (gap accounting). */
  private watchdogLastSampleAtMs = 0;
  /** Latches after the one reload request so the watchdog never double-fires. */
  private watchdogFired = false;
  /**
   * Signature key the watchdog is currently DISARMED for (trip budget
   * exhausted), or null while armed. Doubles as the log-once latch for the
   * loud disarm error. In-memory only — the persisted trip record is the
   * source of truth; this caches the verdict so the once-per-heartbeat
   * budget gate doesn't re-log, and a content change (new signature) or a
   * clean hour re-arms naturally.
   */
  private watchdogDisarmedSignature: string | null = null;

  private readonly snapshotCapturer: SnapshotCapturer;

  constructor(options: PlayerEngineOptions) {
    this.token = options.token;
    this.config = options.config;
    this.isTile = isTileConfig(options.config);
    this.mount = options.mount;
    this.analytics = new AnalyticsReporter({
      apiBaseUrl: env.apiUrl,
      screenToken: this.token,
      // A 401 on the analytics ingest path means this token is dead — route it
      // through the SAME unpair circuit-breaker as the realtime channel so the
      // reporter stops POSTing instead of 401-looping the server forever.
      onAuthRejected: (reason: string): void => {
        logger.warn('[sc-player] analytics auth rejected — unpairing: ' + reason);
        this.emit('unpaired', { reason: 'pairing_revoked' });
      },
    });
    this.diagnostics = new DiagnosticsReporter({
      screenId: this.config.screen.id,
      // A wall TILE must never POST `/screens/:id/diagnostics` — that
      // screen-scoped route would 401/404 a tile token. Disabling the reporter
      // makes every reportError / reportRecovery a no-op for a tile while
      // leaving a normal screen's diagnostics unchanged.
      enabled: !this.isTile,
    });
    const onContentChanged: ContentTransitionListener = (prev, next, reason): void => {
      this.analytics.onContentChanged(
        prev ? (prev as ContentTransitionSnapshot) : null,
        next,
        reason,
      );
    };
    // Route renderer asset-decode / render-pass failures into diagnostics.
    const onContentFailure: ContentFailureListener = (kind, error): void => {
      this.diagnostics.reportError({
        source: kind === 'asset' ? 'asset' : 'renderer',
        error,
      });
    };
    this.renderer = new ContentRenderer({
      mount: this.mount,
      screenId: this.config.screen.id,
      onContentChanged,
      onFailure: onContentFailure,
      // Camera-model clock sync reads the offset lazily — `this.socket` is
      // assigned just below, well before the renderer ever invokes this.
      getClockOffsetMs: (): number =>
        this.socket ? this.socket.getClockOffsetMs() : 0,
    });
    this.socket = new SocketManager({
      url: env.wsUrl,
      token: this.token,
      // Cold-start video-wall phase fix: the initial wall mount happens before
      // the first heartbeat ack, so it seeds zones from an offset of 0. The
      // first real offset re-seeds the wall ONCE to the shared-clock position;
      // subsequent `videowall:tick`s own ongoing drift correction.
      onClockOffset: (): void => {
        if (!this.clockReseeded) {
          this.clockReseeded = true;
          this.renderer.reseedVideoWall();
        }
        // Sprint 2.2: EVERY filtered-offset update is forwarded to a mounted
        // top-level playlist runner, which re-aligns to the shared epoch grid
        // only when the offset jumped past tolerance (ignore/ride bands are
        // applied inside the runner — a stable clock is a no-op).
        this.renderer.realignPlaylistClock();
      },
      // A definitive auth rejection on the realtime channel means this token is
      // dead (screen deleted/rotated, slug mismatch, token policy). Treat it
      // exactly like a server-pushed `pairing:revoked`: unpair to the pairing
      // screen rather than letting the socket reconnect-storm forever.
      onAuthRejected: (reason: string): void => {
        logger.warn('[sc-player] realtime auth rejected — unpairing: ' + reason);
        this.emit('unpaired', { reason: 'pairing_revoked' });
      },
      // Sprint 4.1 — playback watchdog + playhead telemetry. Sampled by the
      // SocketManager on every heartbeat (connected-only by construction;
      // recorder mode never starts the heartbeat at all): the sample rides
      // in deviceInfo.playhead, and the same tick drives the stall check
      // that self-heals a wedged render loop via the shared reload path.
      getPlayhead: (): PlayerPlayheadSample | null =>
        this.samplePlayheadForHeartbeat(),
      // Phase 3.3 — server-tunable cadence. The cached config seeds the
      // initial cadence (SocketManager clamps to 10..60s and falls back to
      // 30s when absent/invalid); reloadConfigFromServer retunes it when a
      // fresh config carries a different value.
      heartbeatIntervalMs: this.config.heartbeatIntervalSeconds * 1000,
    });
    this.snapshotCapturer = new SnapshotCapturer({
      screenId: this.config.screen.id,
      getContentRoot: () => this.renderer.getContentRoot(),
      getCurrentKind: () => this.renderer.getCurrentKind(),
    });
  }

  /**
   * Start the engine: render the placeholder, open the socket, wire handlers,
   * and begin the heartbeat. Idempotent — a second call is a logged no-op.
   */
  async start(): Promise<void> {
    if (this.started) {
      logger.warn('[sc-player] PlayerEngine.start called twice — ignoring');
      return;
    }
    if (this.stopped) {
      throw new Error('PlayerEngine has been stopped and cannot be restarted');
    }
    this.started = true;

    this.renderer.renderPlaceholder(this.config.screen);
    // ADR 179 — register the org's uploaded brand fonts BEFORE the first
    // design paint so text that names one of them renders in that face (and
    // is awaited by ensureFontsReady) instead of flashing a system fallback.
    // Fire-and-forget: registration never rejects and the family widens the
    // ensureFontsReady probe set the design render awaits.
    this.registerConfigFonts(this.config);
    // ADR 183 — publish the org's active widget plugins to the renderer registry
    // BEFORE the first design paint so a placed WIDGET_PLUGIN element resolves
    // its bundle URL/mode/size on first render.
    registerWidgetPlugins(orgWidgetPluginsOf(this.config));
    this.applyActiveDesign(this.config);

    // Recorder mode: render the current content for the capture and stop.
    // No realtime socket, analytics, snapshots, or live-preview receiver —
    // the recorder grant is HTTP-only (the WS gateway rejects it), and the
    // auth-reject circuit-breaker would otherwise unpair mid-capture and show
    // the pairing screen. The recording is a fixed snapshot, so none of the
    // live channels are needed.
    if (isRecorderMode()) {
      this.setStatus('connected');
      this.renderer.setOffline(false);
      return;
    }

    // W2 — replay persisted watchdog-trip evidence. A trip's own diagnostics
    // POST races the reload that follows it (a plain fetch the navigation
    // aborts), so the trip path persists the detail and THIS boot posts it
    // through the normal DiagnosticsReporter seam, then clears it. Placed
    // after the recorder early-return so a transient capture never consumes
    // the pending report.
    this.replayPersistedWatchdogTrip();

    this.setStatus('connecting');

    // Screen-only HTTP side-channels. A wall TILE authenticates ONLY on the
    // tile endpoints, so it must not start the analytics ingest
    // (`POST /analytics/events`, screen-token bound — a 401 there would even
    // trip the unpair circuit-breaker on a healthy tile) nor the snapshot
    // capturer (`POST /player/screens/:id/snapshot/*`, screen-scoped). Both stay
    // dark for a tile; the socket + heartbeat + config poll below are all a tile
    // needs. A normal screen keeps both exactly as before.
    if (!this.isTile) {
      this.analytics.start();
      this.snapshotCapturer.start();
      // Capture once after the cold-boot content lands so the dashboard
      // hero gets a frame without waiting a full interval.
      this.snapshotCapturer.captureNow('start');
    }

    this.socket.connect();

    // Phase 7 / Track B: live preview receiver. The receiver attaches its
    // own listeners to the underlying Socket — we instantiate it once the
    // SocketManager has dialed (`connect()` synchronously creates the
    // `Socket` instance even though the network handshake is async, so
    // `getSocket()` returns a usable handle here).
    const rawSocket = this.socket.getSocket();
    if (rawSocket) {
      this.previewReceiver = new LivePreviewReceiver({
        socket: rawSocket,
        iceServers: env.iceServers,
        mountTo: this.mount,
      });
    } else {
      logger.warn('[sc-player] LivePreviewReceiver init skipped — socket unavailable');
    }

    this.unsubs.push(
      this.socket.on('connect', () => {
        this.setStatus('connected');
        this.renderer.setOffline(false);
        this.emit('offline', false);
        // Healthy realtime channel — clear any prior error state.
        this.diagnostics.reportRecovery('Realtime channel connected');
        // Mode 29 — the link is proven usable again: re-send everything whose
        // POST failed while it was down (including reports spooled by the
        // PREVIOUS boot, e.g. across a watchdog self-heal reload).
        this.diagnostics.flushSpool();
        // Cold-connect re-hydrate (run exactly once). We rendered the
        // cached config at start(); the operator may have reassigned
        // content between page load and this handshake, and that fan-out
        // never reached us. Re-pull once so a content change during the
        // cold-connect window isn't missed. Reconnects re-hydrate via the
        // dedicated `reconnect` handler, so we skip those here.
        if (!this.coldConnectHydrated) {
          this.coldConnectHydrated = true;
          void this.reloadConfigFromServer('cold-connect');
        }
      }),
    );
    this.unsubs.push(
      this.socket.on('disconnect', ({ reason }) => {
        logger.warn('[sc-player] engine observed disconnect reason=' + reason);
        this.setStatus('disconnected');
        this.renderer.setOffline(true);
        this.renderer.emitCurrentEnded('screen_offline');
        this.emit('offline', true);
        // A dropped realtime channel is a NETWORK failure — report it so
        // the dashboard can explain why the screen went unhealthy. The
        // reporter dedupes, so a flapping link won't flood the endpoint.
        this.diagnostics.reportError({
          source: 'network',
          message: 'WebSocket disconnected: ' + reason,
        });
      }),
    );
    this.unsubs.push(
      this.socket.on('reconnect_attempt', ({ attempt }) => {
        logger.info('[sc-player] engine observed reconnect_attempt #' + attempt);
        this.setStatus('reconnecting');
      }),
    );
    this.unsubs.push(
      this.socket.on('reconnect', ({ attempt }) => {
        logger.info('[sc-player] engine observed reconnect after #' + attempt);
        this.setStatus('connected');
        this.renderer.setOffline(false);
        this.emit('offline', false);
        // Recovered from a disconnect — post a recovery row if we'd
        // previously reported the drop.
        this.diagnostics.reportRecovery(
          'Realtime channel reconnected after ' + String(attempt) + ' attempt(s)',
        );
        // Mode 29 — the outage just ended, so this is the moment the spooled
        // failures from it can finally reach the dashboard. Ownership of the
        // spool is taken inside flushSpool(), so this can never double-post.
        this.diagnostics.flushSpool();
        // Re-hydrate config — the admin may have changed content/schedule
        // while we were offline. Server fan-out never reached us during the
        // disconnect window, so refetch to catch up. `forceReRender`: a long
        // offline window may have outlived the presigned media URLs in the
        // DOM, so freshly-signed URLs must still be applied when the content
        // identity is unchanged. Sprint 4.3 makes the force smart: a
        // byte-identical payload (token mode) skips entirely, and a
        // rotation-only payload is patched in place through the per-kind
        // reconciliation instead of torn down (no flash).
        void this.reloadConfigFromServer('reconnect', { forceReRender: true });
      }),
    );

    this.unsubs.push(this.socket.on('command', (envelope) => this.handleCommand(envelope)));
    this.unsubs.push(
      this.socket.on('content:updated', (event) => this.handleContentUpdated(event)),
    );
    this.unsubs.push(
      this.socket.on('config:updated', (event) => {
        void this.handleConfigUpdated(event);
      }),
    );
    this.unsubs.push(
      this.socket.on('screen:status', (event) => {
        logger.info(
          '[sc-player] screen:status received screenId=' +
            event.screenId +
            ' status=' +
            event.status,
        );
      }),
    );

    // Phase 8 — video-wall camera-model clock sync. Additive: a wall with no
    // shared epoch never emits this event, and the renderer no-ops a tick
    // when no synced video wall is mounted. The handler must never throw.
    this.unsubs.push(
      this.socket.on(VIDEOWALL_TICK_EVENT, (tick) => {
        try {
          this.renderer.applyVideoWallTick(tick);
        } catch (error: unknown) {
          const err = error instanceof Error ? error : new Error(String(error));
          logger.warn(
            '[sc-player] videowall:tick handling failed: ' + err.message,
          );
        }
      }),
    );

    // Pairing revoked from the server side (admin unlocked, token rotated,
    // etc). The server emits this event immediately before closing the
    // socket; we don't wait for the disconnect handler to run so the UI
    // can route back to the pairing screen without flashing a
    // "reconnecting…" state. Emitting up to the React shell lets App.tsx
    // wipe localStorage in one place.
    this.unsubs.push(
      this.socket.on('pairing:revoked', (event) => {
        logger.warn(
          '[sc-player] pairing revoked by server reason=' + event.reason,
        );
        this.emit('unpaired', { reason: event.reason });
      }),
    );

    this.socket.startHeartbeat();

    // Refresh signed media URLs well before their 12h TTL elapses. The
    // socket already pushes content:updated whenever the operator
    // changes the program, but a screen sitting on a single design
    // for >12h would otherwise see its image/video URLs 403. setInterval
    // is safe here because we own the lifecycle: stop() clears the
    // timer.
    this.urlRefreshTimer = setInterval(() => {
      // `forceReRender`: this timer EXISTS to swap freshly-signed media URLs
      // into the DOM before the old presigns 403 — the content identity is
      // unchanged, so the plain dedup would otherwise skip exactly the apply
      // we need. Sprint 4.3 made the force smart instead of a blanket
      // teardown: a byte-identical payload (token mode — where the server
      // usually 304s this fetch anyway) skips entirely, and a rotation-only
      // payload is patched in place via the per-kind reconciliation.
      void this.reloadConfigFromServer('url-refresh', { forceReRender: true });
    }, PlayerEngine.URL_REFRESH_INTERVAL_MS);

    // Item 1.2 — client-armed schedule-boundary refetch for the boot config.
    // Subsequent applies re-arm inside reloadConfigFromServer.
    this.armScheduleBoundaryTimer(this.config);
  }

  /**
   * Stop the engine: disconnect the socket, unmount the renderer, clear all
   * registered event handlers. Safe to call without a prior start().
   */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.started = false;
    this.supersededConfigDirty = false;
    this.supersededConfigController?.abort();
    if (this.supersededConfigDeadline !== null) {
      clearTimeout(this.supersededConfigDeadline);
      this.supersededConfigDeadline = null;
    }
    if (this.urlRefreshTimer !== null) {
      clearInterval(this.urlRefreshTimer);
      this.urlRefreshTimer = null;
    }
    if (this.scheduleBoundaryTimer !== null) {
      clearTimeout(this.scheduleBoundaryTimer);
      this.scheduleBoundaryTimer = null;
    }

    for (const unsub of this.unsubs) {
      try {
        unsub();
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('[sc-player] engine unsub failed: ' + err.message);
      }
    }
    this.unsubs.length = 0;

    if (this.previewReceiver) {
      try {
        this.previewReceiver.destroy();
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.warn('[sc-player] preview receiver destroy failed: ' + err.message);
      }
      this.previewReceiver = null;
    }

    this.snapshotCapturer.stop();

    this.socket.disconnect();
    // Capture the last in-flight content as ended before stopping the reporter
    // so the buffer still has a chance to flush in stop().
    this.renderer.emitCurrentEnded('screen_offline');
    this.analytics.stop();
    this.diagnostics.dispose();
    this.renderer.unmount();

    (Object.keys(this.handlers) as EventName[]).forEach((key) => {
      this.handlers[key].clear();
    });
  }

  /**
   * Subscribe to an engine event. Returns an unsubscribe function.
   */
  on<K extends EventName>(event: K, handler: PlayerEngineEvents[K]): () => void {
    this.handlers[event].add(handler);
    return () => {
      this.handlers[event].delete(handler);
    };
  }

  /**
   * Manually trigger the identify overlay. Mirrors what the server's
   * `identify` command does — useful for local debugging and E2E tests.
   */
  showIdentify(): void {
    this.renderer.showIdentifyOverlay(this.config.screen);
  }

  /**
   * Report a runtime failure observed outside the renderer (e.g. a failed
   * engine bootstrap surfaced by the React shell). Classified as a RENDERER
   * failure unless the caller overrides the source. Never throws.
   */
  /**
   * Interactive-kiosk layer — forward an embedded kiosk app's interaction up to
   * the server over the socket and return the ack (queue number / order id), or
   * null when the emit fails (offline / timeout). The KioskOverlay calls this on
   * the user's behalf; never throws, so a flaky socket can't break the overlay.
   */
  async emitKioskEvent(
    envelope: ScreenInputEnvelope,
  ): Promise<KioskEventAck | null> {
    try {
      return await this.socket.emitKioskEvent(envelope);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.warn('[sc-player] kiosk:event emit failed: ' + err.message);
      return null;
    }
  }

  reportRuntimeError(error: unknown, message?: string): void {
    this.diagnostics.reportError({
      source: 'renderer',
      error: error instanceof Error ? error : undefined,
      message:
        message ?? (error instanceof Error ? error.message : String(error)),
    });
  }

  // ---------------- Private ----------------

  private handleCommand(envelope: CommandEnvelope): void {
    const cmd: ScreenCommandPayload = {
      command: envelope.command,
      issuedAt: envelope.issuedAt,
      issuedByUserId: envelope.issuedByUserId,
    };
    logger.info(
      '[sc-player] command received command=' + cmd.command + ' issuedBy=' + cmd.issuedByUserId,
    );
    this.emit('command', cmd);

    switch (cmd.command) {
      case ScreenCommand.IDENTIFY: {
        this.renderer.showIdentifyOverlay(this.config.screen);
        return;
      }
      case ScreenCommand.REFRESH: {
        this.reloadPlayer('refresh command');
        return;
      }
      case ScreenCommand.RESTART: {
        // No OS-level restart available in a browser; fall back to a full
        // reload. The platform wrappers (Android/Pi) will intercept this
        // command in the shell layer when they exist.
        this.reloadPlayer('restart command (no platform shell)');
        return;
      }
      case ScreenCommand.SCREENSHOT: {
        // On-demand capture: rasterize the current scene and upload it to
        // the per-screen snapshot slot so the dashboard reflects exactly
        // what is on the wall right now. captureNow() is debounced + reuses
        // the same hash-dedup/upload path the periodic capturer uses, so a
        // burst of SCREENSHOT commands won't spam uploads, and an unchanged
        // frame is a no-op PUT. No-ops safely if the capturer isn't started
        // (engine stopped) or the page is hidden/offline.
        logger.info('[sc-player] screenshot command — requesting capture');
        this.snapshotCapturer.captureNow('command:screenshot');
        return;
      }
      default: {
        const exhaustive: never = cmd.command;
        logger.warn(
          '[sc-player] unknown command received: ' + String(exhaustive as unknown),
        );
      }
    }
  }

  /**
   * The ONE internal full-reload path: the server REFRESH / RESTART commands
   * and the playback watchdog all route here, so recovery behaviour can
   * never fork. Kept as a seam (rather than inlined `location.reload()`
   * calls) so specs can observe the routing without fighting jsdom's
   * non-configurable `window.location`.
   */
  private reloadPlayer(reason: string): void {
    logger.info('[sc-player] reloading player (' + reason + ')');
    window.location.reload();
  }

  /**
   * Heartbeat-cadence playhead sample (Sprint 4.1). Invoked by the
   * SocketManager immediately before each beat — which only fires while the
   * socket is CONNECTED, so a stalled network can never masquerade as a
   * stalled renderer, and recorder mode (which never starts the heartbeat)
   * is never sampled. Returns the sample shipped in `deviceInfo.playhead`,
   * or null when no top-level playlist is mounted (design / livestream /
   * video wall / sleep / placeholder — states with no expected advance
   * cadence, which also disarms the watchdog). The same tick feeds the
   * self-heal stall check.
   */
  private samplePlayheadForHeartbeat(): PlayerPlayheadSample | null {
    const snap = this.renderer.getPlaylistPlayhead();
    if (
      !snap ||
      snap.itemId === null ||
      snap.startedAtMs === null ||
      snap.elapsedMs === null
    ) {
      // W3 — first-mount blind spot. A wedge during the INITIAL mount never
      // commits, so `itemId` stays null and the plain reset below would keep
      // the watchdog asleep forever while the screen sits black and
      // heartbeats ONLINE. The runner's `mounting` flag distinguishes that
      // pending first commit from genuinely idle states (sleep / design /
      // wall / placeholder — no snapshot at all, or no commit in flight).
      if (snap && snap.itemId === null && snap.mounting) {
        this.checkMountingStall(snap);
      } else {
        this.resetPlaybackWatchdog();
      }
      return null;
    }
    this.checkPlaybackStall(snap);
    return {
      itemId: snap.itemId,
      index: snap.index,
      elapsedMs: Math.round(snap.elapsedMs),
      lastAdvanceAtMs: snap.startedAtMs,
    };
  }

  /**
   * Self-heal stall check (Sprint 4.1). A wedged render loop (transition
   * promise that never settles, decode deadlock) leaves the JS runtime — and
   * therefore the 30s heartbeat — perfectly healthy while the screen sits
   * frozen, which today is invisible: the ErrorBoundary only catches React
   * render throws. This check trips ONLY when ALL of the following hold —
   * anything else resets (or simply doesn't grow) the observation window:
   *
   *   - the engine believes it is CONNECTED and the watchdog hasn't already
   *     fired (a dead network is the socket layer's problem, never ours);
   *   - recorder mode is off (belt-and-braces: recorder never heartbeats);
   *   - a MULTI-item playlist is on screen — a single-item playlist either
   *     re-commits in place or legitimately holds, so it has no reliable
   *     advance cadence to judge;
   *   - the current item is TIMER-driven with a bounded positive duration —
   *     end-based advance modes (`onEnd`/`replays`/`maxTimeOrReplays`) and
   *     unbounded holds (livestream / play-until-replaced) sit on one item
   *     by design;
   *   - the SAME commit (`itemId@startedAtMs`) has shown zero progress
   *     across enough consecutive CONNECTED heartbeats to accumulate
   *     max(3 × duration, 5 min) of OBSERVED wall time (see the WATCHDOG_*
   *     constant docblocks for the bounds), with per-gap credit capped so
   *     OS suspends / offline stretches can never fast-forward the budget.
   *
   * Every legitimate transition resets the window automatically: an advance,
   * a grid seek, a clock realign and a same-item re-commit all move
   * `startedAtMs` (changing the key), and content swaps / idle states null
   * the playhead entirely. Video-wall zones never reach here — only the
   * top-level playlist runner is sampled, and walls carry their own
   * tick-based correction.
   *
   * On trip: log loudly, file a diagnostics row (best-effort — the reload
   * races it), and reuse the SAME internal reload path the server REFRESH
   * command uses.
   */
  private checkPlaybackStall(snap: PlaylistPlayheadSnapshot): void {
    const eligible =
      !this.watchdogFired &&
      this.currentStatus === 'connected' &&
      !isRecorderMode() &&
      snap.itemCount >= 2 &&
      snap.timerDriven &&
      snap.durationMs !== null &&
      snap.durationMs > 0 &&
      snap.itemId !== null &&
      snap.startedAtMs !== null &&
      !this.isWatchdogBudgetExhausted();
    if (!eligible) {
      this.resetPlaybackWatchdog();
      return;
    }
    const key = String(snap.itemId) + '@' + String(snap.startedAtMs);
    const observedMs = this.growStallWindow(key);
    const thresholdMs = Math.max(
      PlayerEngine.WATCHDOG_STALL_MULTIPLIER * (snap.durationMs ?? 0),
      PlayerEngine.WATCHDOG_MIN_STALL_MS,
    );
    if (observedMs < thresholdMs) return;

    const detail =
      'item ' +
      String(snap.itemId) +
      ' (index ' +
      String(snap.index) +
      '/' +
      String(snap.itemCount) +
      ', duration ' +
      String(snap.durationMs) +
      'ms) has not advanced for ' +
      String(Math.round(observedMs)) +
      'ms of connected observation (threshold ' +
      String(Math.round(thresholdMs)) +
      'ms)';
    this.tripPlaybackWatchdog(
      'no-advance',
      snap.itemId,
      snap.elapsedMs ?? observedMs,
      detail,
    );
  }

  /**
   * W3 — mounting-stall check: the first-mount blind spot's twin of
   * {@link checkPlaybackStall}. `playItemAt` commits `itemId`/`startedAtMs`
   * only AFTER its awaited transition, so a wedge during the INITIAL mount
   * (a transition promise that never settles) leaves the snapshot's itemId
   * null forever — the screen is black while the heartbeat reports ONLINE.
   * The runner's `mountingStartedAtMs` anchors the observation window
   * instead; every other eligibility gate (connected, non-recorder,
   * multi-item, timer-driven — walls never reach here, only the top-level
   * runner is sampled) applies identically, the observed-connected-time
   * accounting is shared, the threshold is the same max(3×duration, 5-min
   * floor) — the floor dominating when the duration is unknown — and the W1
   * reload budget applies to these trips too.
   */
  private checkMountingStall(snap: PlaylistPlayheadSnapshot): void {
    const eligible =
      !this.watchdogFired &&
      this.currentStatus === 'connected' &&
      !isRecorderMode() &&
      snap.itemCount >= 2 &&
      snap.timerDriven &&
      snap.mounting &&
      snap.mountingStartedAtMs !== null &&
      !this.isWatchdogBudgetExhausted();
    if (!eligible) {
      this.resetPlaybackWatchdog();
      return;
    }
    const key = 'mounting@' + String(snap.mountingStartedAtMs);
    const observedMs = this.growStallWindow(key);
    const thresholdMs = Math.max(
      PlayerEngine.WATCHDOG_STALL_MULTIPLIER * (snap.durationMs ?? 0),
      PlayerEngine.WATCHDOG_MIN_STALL_MS,
    );
    if (observedMs < thresholdMs) return;

    const detail =
      'initial mount of item index ' +
      String(snap.index) +
      '/' +
      String(snap.itemCount) +
      ' has not committed for ' +
      String(Math.round(observedMs)) +
      'ms of connected observation (threshold ' +
      String(Math.round(thresholdMs)) +
      'ms) — the screen has shown no committed frame since ' +
      String(snap.mountingStartedAtMs);
    this.tripPlaybackWatchdog(
      'mount-stall',
      null,
      Date.now() - (snap.mountingStartedAtMs ?? Date.now()),
      detail,
    );
  }

  /**
   * Shared observed-connected-time accounting for both stall classes. Opens
   * a fresh window when `key` changes (any legitimate progress moves the
   * key) and otherwise grows it by the heartbeat gap, with per-gap credit
   * capped so OS suspends / offline stretches can never fast-forward the
   * budget. Returns the accumulated observed stall in ms (0 for a
   * just-opened window).
   */
  private growStallWindow(key: string): number {
    const now = Date.now();
    if (this.watchdogStallKey !== key) {
      this.watchdogStallKey = key;
      this.watchdogObservedStallMs = 0;
      this.watchdogLastSampleAtMs = now;
      return 0;
    }
    const gapMs = Math.max(0, now - this.watchdogLastSampleAtMs);
    this.watchdogLastSampleAtMs = now;
    this.watchdogObservedStallMs += Math.min(
      gapMs,
      PlayerEngine.WATCHDOG_MAX_GAP_CREDIT_MS,
    );
    return this.watchdogObservedStallMs;
  }

  /**
   * Shared trip tail for both stall classes. Registers the trip against the
   * persisted W1 budget FIRST: within budget, the trip's evidence is
   * persisted (W2 — the boot replay POSTs it, immune to the reload aborting
   * the in-flight fetch below) and the engine reloads through the SAME
   * internal path the server REFRESH command uses; budget exhausted, the
   * watchdog disarms for this content instead of reload-cycling.
   */
  private tripPlaybackWatchdog(
    reason: WatchdogTripReason,
    itemId: string | null,
    elapsedMs: number,
    detail: string,
  ): void {
    logger.error(
      '[sc-player] PLAYBACK WATCHDOG TRIPPED: ' +
        detail +
        ' — render loop presumed wedged, self-healing via reload',
    );
    if (this.registerWatchdogTrip(reason, itemId, elapsedMs) === 'disarmed') {
      // Budget exhausted mid-boot (belt-and-braces — the eligibility gate
      // normally disarms at arm time). No reload; the window is dropped so
      // the disarmed content can't re-trip every beat.
      this.resetPlaybackWatchdog();
      return;
    }
    this.watchdogFired = true;
    // Best-effort dashboard breadcrumb; the reload below may cut it off —
    // the persisted trip record replays the evidence on the next boot
    // regardless (W2).
    this.diagnostics.reportError({
      source: 'renderer',
      message: 'Playback watchdog tripped: ' + detail,
    });
    this.reloadPlayer('playback watchdog');
  }

  /**
   * W1 — record a trip against the persisted per-content budget. Counts
   * accumulate only for the SAME signature key within the rolling window; a
   * different signature or a clean hour restarts at 1. Within budget the
   * trip evidence is stored as the pending boot-replay report (W2); beyond
   * it the watchdog disarms.
   */
  private registerWatchdogTrip(
    reason: WatchdogTripReason,
    itemId: string | null,
    elapsedMs: number,
  ): 'reload' | 'disarmed' {
    const signature = this.currentContentSignatureKey();
    const now = Date.now();
    const prev = getWatchdogTripRecord();
    const withinWindow =
      prev !== null &&
      prev.signature === signature &&
      now - prev.lastTripAt <= PlayerEngine.WATCHDOG_BUDGET_WINDOW_MS;
    const count = withinWindow ? prev.count + 1 : 1;
    if (count > PlayerEngine.WATCHDOG_TRIP_BUDGET) {
      setWatchdogTripRecord({
        signature,
        count,
        lastTripAt: now,
        pendingReport: null,
      });
      this.disarmWatchdog(signature, count);
      return 'disarmed';
    }
    const report: WatchdogTripReport = {
      reason,
      itemId,
      elapsedMs: Math.round(elapsedMs),
      signature,
      tripCount: count,
      timestamp: new Date(now).toISOString(),
    };
    setWatchdogTripRecord({
      signature,
      count,
      lastTripAt: now,
      pendingReport: report,
    });
    return 'reload';
  }

  /**
   * W1 — the arm-time budget gate, evaluated inside both stall checks'
   * eligibility. Reads the persisted record: ≥{@link WATCHDOG_TRIP_BUDGET}
   * trips within the rolling window for the CURRENTLY mounted content
   * disarm the watchdog for that content (loud error + diagnostics
   * escalation, exactly once per disarm episode). A record for different
   * content, or one older than a clean hour, is forgotten — which is also
   * what re-arms a previously disarmed signature.
   */
  private isWatchdogBudgetExhausted(): boolean {
    const signature = this.currentContentSignatureKey();
    const record = getWatchdogTripRecord();
    if (
      !record ||
      record.signature !== signature ||
      Date.now() - record.lastTripAt > PlayerEngine.WATCHDOG_BUDGET_WINDOW_MS
    ) {
      // No budget history for this content (or it aged out / belongs to
      // other content) — forget it and (re-)arm.
      if (record) clearWatchdogTripRecord();
      this.watchdogDisarmedSignature = null;
      return false;
    }
    if (record.count >= PlayerEngine.WATCHDOG_TRIP_BUDGET) {
      this.disarmWatchdog(signature, record.count);
      return true;
    }
    return false;
  }

  /**
   * W1 — disarm the watchdog for `signature`: one loud error-level log, one
   * escalated diagnostics row, and one VISUAL state change per disarm episode
   * (the in-memory latch dedupes the once-per-heartbeat gate), then the
   * eligibility gates keep every stall check inert for this content until the
   * signature changes or a clean hour forgets the record.
   *
   * The anti-loop policy itself is deliberately unchanged — reload-cycling a
   * deterministically wedging program every ~5.5 minutes forever is worse than
   * stopping. What was missing is its VISUAL counterpart: the screen was left
   * frozen on whatever half-painted frame the wedge produced, indistinguishable
   * from a dead TV to anyone standing in front of it. On disarm the mount is
   * now swapped to the designed placeholder with a "Content unavailable"
   * sub-line, so a wedge reads as a known state that staff can act on. Normal
   * playback resumes by itself the moment different content is assigned (a new
   * signature re-arms the watchdog and repaints through `setContent`).
   */
  private disarmWatchdog(signature: string, count: number): void {
    if (this.watchdogDisarmedSignature === signature) return;
    this.watchdogDisarmedSignature = signature;
    logger.error(
      '[sc-player] PLAYBACK WATCHDOG DISARMED for content ' +
        signature +
        ': ' +
        String(count) +
        ' reload trips within the last hour on the SAME content — presumed a ' +
        'deterministically wedging asset; suppressing further self-heal ' +
        'reloads for this content and escalating to diagnostics',
    );
    this.diagnostics.reportError({
      source: 'renderer',
      message:
        'Playback watchdog DISARMED after ' +
        String(count) +
        ' reload trips within one hour for the same content (signature ' +
        signature +
        ') — the program appears to wedge deterministically; the player ' +
        'will not reload-cycle further. Replace or re-encode the assigned ' +
        'content, then playback self-heals.',
    });
    // Visual counterpart of the disarm. Reuses the SAME designed placeholder
    // the idle screen shows (clock + date + screen name), so the wedge reads
    // as a deliberate state rather than a frozen panel. `renderPlaceholder`
    // tears down every live renderer, which also stops the wedged one from
    // holding decode/network resources.
    this.renderer.renderPlaceholder(this.config.screen, {
      subline: PLACEHOLDER_UNAVAILABLE,
      detail: 'This screen is waiting for its content to be updated.',
    });
  }

  /**
   * W2 — boot replay of persisted trip evidence: the trip path wrote the
   * detail to localStorage BEFORE reloading (the reload aborts the trip's
   * own in-flight diagnostics fetch), so the next boot posts it through the
   * normal DiagnosticsReporter seam and clears ONLY the pending report —
   * the trip count/timestamps stay, they are the W1 budget.
   */
  private replayPersistedWatchdogTrip(): void {
    const record = getWatchdogTripRecord();
    const report = record?.pendingReport ?? null;
    if (!record || !report) return;
    this.diagnostics.reportError({
      source: 'renderer',
      message:
        'Playback watchdog tripped (evidence replayed after the self-heal ' +
        'reload): reason=' +
        report.reason +
        ' itemId=' +
        String(report.itemId) +
        ' elapsedMs=' +
        String(report.elapsedMs) +
        ' trip ' +
        String(report.tripCount) +
        '/' +
        String(PlayerEngine.WATCHDOG_TRIP_BUDGET) +
        ' for content ' +
        report.signature +
        ' at ' +
        report.timestamp,
    });
    setWatchdogTripRecord({ ...record, pendingReport: null });
  }

  /**
   * Budget/record key for the currently mounted program — the hashed
   * content signature ({@link signatureKey}; the raw signature is the full
   * normalised payload JSON, far too heavy for a localStorage record).
   * 'none' only in states where no content has been applied yet, which the
   * eligibility gates already exclude from tripping.
   */
  private currentContentSignatureKey(): string {
    return this.lastContentSignature === null
      ? 'none'
      : signatureKey(this.lastContentSignature);
  }

  /** Drop any in-progress stall-observation window (idle / progress / ineligible). */
  private resetPlaybackWatchdog(): void {
    this.watchdogStallKey = null;
    this.watchdogObservedStallMs = 0;
    this.watchdogLastSampleAtMs = 0;
  }

  private handleContentUpdated(event: ContentUpdatedEvent): void {
    // While playback is locked (free period lapsed) the screen shows the
    // branded holding card and must NOT start playing live content behind it.
    // `content:updated` carries no `playbackLock` (only config does), so we
    // gate on the renderer's current lock state. The held content is replayed
    // from the freshest config once the lock clears (`applyConfigContent`).
    if (this.config.playbackLock) {
      logger.info(
        '[sc-player] content:updated ignored — playback locked (free_expired)',
      );
      return;
    }
    const payload = event.payload;
    // A push can arrive immediately after pairing a blank screen. Persist its
    // exact winning content before rendering/dedup so a subsequent offline boot
    // cannot revive that older blank program. Authority and schedule metadata
    // still come from config; this payload does not replace either.
    this.contentPushRevision += 1;
    this.config = {
      ...this.config,
      activeDesign: null,
      activePlaylist: null,
      activeLivestreamUrl: null,
      activeVideoWall: null,
      lastContent: payload,
    };
    setStoredConfig(this.config);
    this.emit('configUpdated', this.config);
    // Realtime content carries no schedule boundary/catalog metadata. Refresh
    // it even for an identical programme so hot-created/edited timing is armed.
    this.queueConfigMetadataRefresh();
    const detail =
      payload.kind === 'design'
        ? 'designId=' + String(payload.designId)
        : payload.kind === 'livestream'
          ? 'url=' + String(payload.url)
          : payload.kind === 'videowall'
            ? 'videoWallId=' +
              String(payload.videoWall?.id ?? null) +
              ' zones=' +
              String(payload.videoWall?.zones.length ?? 0)
            : payload.kind === 'sleep'
              ? 'sleep (display blanked)'
              : 'playlistId=' +
                String(payload.playlistId) +
                ' items=' +
                String(payload.playlist?.items.length ?? 0);
    logger.info(
      '[sc-player] content:updated screenId=' +
        event.screenId +
        ' kind=' +
        payload.kind +
        ' reason=' +
        payload.reason +
        ' ' +
        detail,
    );
    // Dedup: an identical content:updated (same program, same URLs) must not
    // tear down + re-mount the renderer (the flash). Track the signature so a
    // following config resync with the same content is also skipped.
    const sig = contentSignature(event.payload);
    if (sig === this.lastContentSignature) {
      logger.info('[sc-player] content:updated identical — skip re-render');
      return;
    }
    this.lastContentSignature = sig;
    this.lastContentRawKey = contentRawKey(event.payload);
    this.renderer.setContent(event.payload);
    // Phase B — debounced capture after a content swap so the dashboard
    // hero reflects the new frame quickly. Reset per-swap sentinel state
    // so iframe/cors sentinels fire again for the new content.
    this.snapshotCapturer.onContentSwapped();
    this.snapshotCapturer.captureNow('content:updated');
  }

  private async handleConfigUpdated(event: ConfigUpdatedEvent): Promise<void> {
    // Per-screen emits carry screenId; the wall-room emit (F1 — the push path
    // that reaches wall tiles) carries videoWallId. Log whichever identifies
    // this delivery; the refetch below is identical for both.
    logger.info(
      '[sc-player] config:updated ' +
        (event.screenId !== undefined
          ? 'screenId=' + event.screenId
          : 'videoWallId=' + String(event.videoWallId)),
    );
    await this.reloadConfigFromServer('config:updated');
  }

  private async reloadConfigFromServer(
    source: string,
    opts: { forceReRender?: boolean; signal?: AbortSignal } = {},
  ): Promise<void> {
    const revision = this.contentPushRevision;
    const requestSeq = ++this.issuedConfigRequest;
    const etagSent = this.configEtag;
    try {
      // A wall TILE polls `/player/tile/config` (its token authenticates only
      // on the tile endpoints); a normal screen keeps polling `/player/config`.
      // Both fetches share the identical ETag / If-None-Match / 304 semantics.
      const fetcher = this.isTile ? fetchTileConfigConditional : fetchConfigConditional;
      const result = opts.signal
        ? await fetcher(etagSent, opts.signal)
        : await fetcher(etagSent);
      if (this.stopped) return;
      // Ignore only replies older than an already accepted HTTP request. A
      // younger request that hangs must not suppress an older valid lock.
      if (requestSeq < this.lastAppliedConfigRequest) return;
      const superseded = revision !== this.contentPushRevision;
      if (result.notModified) {
        // A 304 validates the ETag actually sent, not a config applied by an
        // intervening request or a newer realtime program.
        if (superseded || etagSent !== this.configEtag) {
          this.configEtag = null;
          this.queueConfigMetadataRefresh();
        } else {
          this.lastAppliedConfigRequest = requestSeq;
        }
        // Server says the content is byte-identical (token mode 304). Keep the
        // current config + DOM untouched — no re-download, no re-render.
        logger.info(
          '[sc-player] config unchanged (304) source=' + source + ' — keeping current',
        );
        return;
      }
      // A reply started before a live update may still carry important lock,
      // plugin or schedule metadata. Apply that authority immediately while
      // retaining the newer program, then coalesce one unconditional fresh read.
      const next: PlayerConfig = superseded
        ? {
            ...result.config,
            activeDesign: this.config.activeDesign,
            activePlaylist: this.config.activePlaylist,
            activeLivestreamUrl: this.config.activeLivestreamUrl,
            activeVideoWall: this.config.activeVideoWall,
            ...(this.config.lastContent ? { lastContent: this.config.lastContent } : {}),
          }
        : result.config;
      this.lastAppliedConfigRequest = requestSeq;
      this.config = next;
      this.configEtag = superseded ? null : result.etag;
      setStoredConfig(next);
      // A refreshed config may carry newly-added org fonts (ADR 179) — register
      // them before re-applying content so a design switched to a brand face
      // paints correctly. Idempotent: already-registered families are skipped.
      this.registerConfigFonts(next);
      // ADR 183 — a refreshed config may add/disable/remove plugins; re-publish
      // the active set so a newly-placed plugin resolves and a removed one falls
      // to the host placeholder on the next render.
      registerWidgetPlugins(orgWidgetPluginsOf(next));
      this.applyConfigContent(next, { force: opts.forceReRender ?? false });
      // Every applied config re-arms (or clears) the schedule-boundary timer:
      // the fresh payload carries the NEXT boundary, and the old timer — even
      // if it were still pending — targeted a boundary this apply supersedes.
      this.armScheduleBoundaryTimer(next);
      // Phase 3.3 — server-tunable heartbeat cadence: an unchanged value is
      // a strict no-op inside the manager; a changed one re-arms the beat
      // timer (clamped 10..60s, 30s fallback).
      this.socket.setHeartbeatIntervalSeconds(next.heartbeatIntervalSeconds);
      this.emit('configUpdated', next);
      if (superseded) this.queueConfigMetadataRefresh();
      logger.info('[sc-player] config resync ok source=' + source);
    } catch (error: unknown) {
      // A 401 here means this device's token is dead (screen deleted/rotated,
      // slug mismatch) — NOT a transient network blip. Unpair to the pairing
      // screen instead of logging it as "network" and leaving the engine to
      // retry forever (which, with the infinite socket reconnect, is the 401
      // refresh-loop). Mirrors PlayerView's initial-fetch 401 handling and the
      // realtime onAuthRejected path.
      if (error instanceof ApiError && error.status === 401) {
        logger.warn(
          '[sc-player] config resync got 401 (source=' + source + ') — token rejected, unpairing',
        );
        this.emit('unpaired', { reason: 'pairing_revoked' });
        return;
      }
      logger.warn('[sc-player] config resync failed source=' + source + ': ' + describeError(error));
      // A failed config refresh is otherwise a NETWORK failure — the screen may
      // now be showing stale content. Report it for the dashboard.
      this.diagnostics.reportError({
        source: 'network',
        message: 'Config refresh failed (' + source + '): ' + describeError(error),
        error: error instanceof Error ? error : undefined,
      });
    }
  }

  private queueConfigMetadataRefresh(): void {
    if (this.stopped) return;
    this.supersededConfigDirty = true;
    if (this.supersededConfigReload) return;
    const controller = new AbortController();
    this.supersededConfigController = controller;
    const deadline = setTimeout(() => controller.abort(), CONFIG_RESYNC_TIMEOUT_MS);
    this.supersededConfigDeadline = deadline;
    const pending = Promise.resolve().then(async (): Promise<void> => {
      try {
        // Refresh demand during a corrective read gets one pending slot. All
        // reads in this burst share the same deadline instead of renewing it.
        do {
          this.supersededConfigDirty = false;
          if (!this.stopped && !controller.signal.aborted) {
            await this.reloadConfigFromServer('superseded-config', { signal: controller.signal });
          }
        } while (this.supersededConfigDirty && !this.stopped && !controller.signal.aborted);
      } finally {
        // Clear in this continuation so another response cannot lose refresh
        // demand between the drain finishing and a separate promise callback.
        clearTimeout(deadline);
        if (this.supersededConfigController === controller) this.supersededConfigController = null;
        if (this.supersededConfigDeadline === deadline) this.supersededConfigDeadline = null;
        if (this.supersededConfigReload === pending) this.supersededConfigReload = null;
      }
    });
    this.supersededConfigReload = pending;
  }

  /**
   * Arm (or re-arm) the one-shot schedule-boundary refetch for the config
   * just applied. Always clears any pending timer first so at most ONE
   * boundary timer exists per engine. Leaves no timer when the config carries
   * no schedule / no boundary, the boundary is unparseable or already past,
   * or the boundary sits beyond the setTimeout cap (the 6h url-refresh cycle
   * re-arms on its refetch in that case).
   *
   * `nextBoundaryAt` is SERVER wall-clock; the heartbeat-measured offset
   * (offset = server − local) shifts it into this device's clock so a skewed
   * player still fires at the true boundary.
   */
  private armScheduleBoundaryTimer(config: PlayerConfig): void {
    if (this.scheduleBoundaryTimer !== null) {
      clearTimeout(this.scheduleBoundaryTimer);
      this.scheduleBoundaryTimer = null;
    }
    const nextBoundaryAt = config.activeSchedule?.nextBoundaryAt ?? null;
    if (!nextBoundaryAt) return;
    const boundaryMs = Date.parse(nextBoundaryAt);
    if (!Number.isFinite(boundaryMs)) {
      logger.warn(
        '[sc-player] schedule boundary unparseable — not arming: ' + nextBoundaryAt,
      );
      return;
    }
    const delayMs = boundaryMs - this.socket.getClockOffsetMs() - Date.now();
    if (delayMs <= 0) {
      logger.info(
        '[sc-player] schedule boundary already past — not arming (boundary=' +
          nextBoundaryAt +
          ')',
      );
      return;
    }
    if (delayMs > PlayerEngine.SCHEDULE_BOUNDARY_MAX_DELAY_MS) {
      logger.info(
        '[sc-player] schedule boundary beyond timer cap — deferring to the 6h refresh (boundary=' +
          nextBoundaryAt +
          ')',
      );
      return;
    }
    const armedDelayMs = Math.max(
      delayMs,
      PlayerEngine.SCHEDULE_BOUNDARY_MIN_DELAY_MS,
    );
    this.scheduleBoundaryTimer = setTimeout(() => {
      this.scheduleBoundaryTimer = null;
      logger.info(
        '[sc-player] schedule boundary reached — refetching config (boundary=' +
          nextBoundaryAt +
          ')',
      );
      void this.reloadConfigFromServer('schedule-boundary');
    }, armedDelayMs);
    logger.info(
      '[sc-player] schedule boundary timer armed in ' +
        String(Math.round(armedDelayMs)) +
        'ms (boundary=' +
        nextBoundaryAt +
        ')',
    );
  }

  /**
   * Apply the two plan-driven display flags from a fresh config:
   *   - `showWatermark` → the holographic FREE-plan mark in the corner.
   *   - `playbackLock`  → the free-expired holding screen.
   * Both are re-evaluated on every config update and default safely when the
   * fields are absent on an older payload (watermark off, no lock). When the
   * lock transitions away the holding card is removed; the caller
   * (`applyConfigContent`) then replays content so playback resumes.
   */
  private applyBranding(config: PlayerConfig): void {
    this.renderer.showWatermark(config.showWatermark ?? false);
    this.renderer.showHoldingScreen(config.playbackLock ?? null);
  }

  /**
   * Route the cold-boot / refresh config into the renderer. Synthesizes a
   * `ScreenContentPayload` (design or playlist arm) so bootstrap and
   * live `content:updated` events flow through the same codepath.
   *
   * PLAYBACK-LOCK SHORT-CIRCUIT: branding is applied FIRST. When
   * `config.playbackLock` is set, `applyBranding` mounts the holding card and
   * tears down every live renderer; we then return before synthesizing /
   * starting any content payload so no timer ticks and nothing advances
   * behind the card. When a later config poll clears the lock, the holding
   * card is removed by `applyBranding` and we fall through to (re)mount
   * content normally — fully restoring playback.
   */
  private applyConfigContent(
    config: PlayerConfig,
    opts: { force?: boolean } = {},
  ): void {
    this.applyBranding(config);
    if (config.playbackLock) {
      // Reset so clearing the lock later always re-mounts the held content.
      this.lastContentSignature = null;
      this.lastContentRawKey = null;
      return;
    }

    const payload = this.deriveContentPayload(config);
    // Skip a redundant re-render when the program is unchanged (kills the
    // cold-connect "flash" and avoids restarting a playlist on every nudge).
    const sig = payload
      ? contentSignature(payload)
      : 'placeholder:' + config.screen.id;
    const rawKey = payload
      ? contentRawKey(payload)
      : 'placeholder:' + config.screen.id;
    if (sig === this.lastContentSignature) {
      if (!opts.force) {
        logger.info('[sc-player] content unchanged — skip re-render');
        return;
      }
      // Sprint 4.3 — forced refresh (6h url-refresh / reconnect) of an
      // identity-unchanged program. `force` exists SOLELY so rotated signed
      // media URLs (presign `X-Amz-…` / player-hls capability params — both
      // normalised out of the signature) reach the DOM before the old ones
      // expire. Classify by the raw byte-identity key:
      if (rawKey === this.lastContentRawKey) {
        // Byte-identical payload (token mode: URLs stable). Nothing rotated
        // ⇒ nothing to renew ⇒ zero re-render, zero flash.
        logger.info(
          '[sc-player] forced refresh: payload byte-identical — skip re-render',
        );
        return;
      }
      // Same program, only rotated URL material differs. Fall through to
      // setContent as a NORMAL apply and let the per-kind reconciliation
      // patch in place instead of tearing down: the playlist runner keeps
      // the live layer and adopts the fresh URLs for every coming mount;
      // the design renderer patches sources element-by-element (re-mounting
      // only sources whose (hlsUrl|url) fingerprint actually changed, which
      // is exactly the presign renewal); a livestream URL that itself
      // rotated patches in place via the handle's same-transport update()
      // (the mounted <video>/iframe survives); a video wall with unchanged
      // geometry reconciles per zone — each zone runner adopts the rotated
      // URLs without a wall rebuild. The renewal is what the force flag
      // exists for.
      logger.info(
        '[sc-player] forced refresh: signed-URL rotation only — patching in place',
      );
    }
    this.lastContentSignature = sig;
    this.lastContentRawKey = rawKey;

    if (payload) {
      this.renderer.setContent(payload);
    } else {
      this.renderer.renderPlaceholder(config.screen);
    }
  }

  /**
   * Map a config's winning content slot to a {@link ScreenContentPayload}, or
   * null when nothing is assigned (→ placeholder). Mutex order matches the
   * server's resolver: video wall → livestream → playlist → design.
   */
  private deriveContentPayload(config: PlayerConfig): ScreenContentPayload | null {
    if (config.lastContent) return config.lastContent;
    if (config.activeVideoWall) {
      return {
        kind: 'videowall',
        videoWall: config.activeVideoWall,
        assignedAt: new Date().toISOString(),
        reason: 'assigned',
      };
    }
    if (config.activeLivestreamUrl) {
      return {
        kind: 'livestream',
        url: config.activeLivestreamUrl,
        assignedAt: new Date().toISOString(),
        reason: 'assigned',
      };
    }
    if (config.activePlaylist) {
      return {
        kind: 'playlist',
        playlist: config.activePlaylist,
        playlistId: config.activePlaylist.id,
        playlistName: config.activePlaylist.name,
        assignedAt: new Date().toISOString(),
        reason: 'assigned',
      };
    }
    if (config.activeDesign) {
      const active = config.activeDesign;
      return {
        kind: 'design',
        design: active.canvasData,
        designId: active.id,
        designName: active.name,
        assignedAt: new Date().toISOString(),
        reason: 'assigned',
      };
    }
    return null;
  }

  private applyActiveDesign(config: PlayerConfig): void {
    this.applyConfigContent(config);
  }

  /**
   * ADR 179 — register the org's uploaded brand fonts carried on the config
   * (`config.orgFonts`, optional for back-compat with configs cached before the
   * field existed) with the browser so text elements that name one of those
   * families render in the real face. Never throws — `registerOrgFonts`
   * swallows per-face fetch/CORS failures and the family degrades to a system
   * fallback.
   */
  private registerConfigFonts(config: PlayerConfig): void {
    const orgFonts = config.orgFonts;
    if (!Array.isArray(orgFonts) || orgFonts.length === 0) return;
    const faces = orgFonts
      .filter((f) => typeof f?.family === 'string' && typeof f?.url === 'string')
      .map((f) => ({ family: f.family, url: f.url }));
    if (faces.length === 0) return;
    void registerOrgFonts(faces).catch((error: unknown) => {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.warn('[sc-player] registerOrgFonts failed: ' + err.message);
    });
  }

  private setStatus(status: PlayerStatus): void {
    if (this.currentStatus === status) return;
    this.currentStatus = status;
    this.emit('status', status);
  }

  private emit<K extends EventName>(
    event: K,
    ...args: Parameters<PlayerEngineEvents[K]>
  ): void {
    const set = this.handlers[event];
    set.forEach((handler) => {
      try {
        (handler as (...a: Parameters<PlayerEngineEvents[K]>) => void)(...args);
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.error('[sc-player] engine handler for ' + event + ' threw: ' + err.message);
      }
    });
  }
}
