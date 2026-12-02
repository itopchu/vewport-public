import { io, type Socket } from 'socket.io-client';
import {
  KIOSK_EVENT,
  ScreenStatus,
  VIDEOWALL_TICK_EVENT,
} from '@vewport/shared-types';
import type {
  KioskEventAck,
  PlayerPlayheadSample,
  ScreenCommandPayload,
  ScreenContentPayload,
  ScreenInputEnvelope,
  VideoWallTick,
} from '@vewport/shared-types';
import { SCREEN_SLUG_AUTH_FIELD } from '@vewport/shared-types';
import {
  HEARTBEAT_INTERVAL_MAX_MS,
  HEARTBEAT_INTERVAL_MIN_MS,
  HEARTBEAT_INTERVAL_MS,
  RECONNECT_MAX_MS,
  RECONNECT_MIN_MS,
  RECONNECT_RANDOMIZATION_FACTOR,
  WS_NAMESPACE,
} from '../utils/constants';
import { getEffectiveScreenSlug } from '../utils/storage';
import { collectDeviceInfo } from '../utils/device-info';
import { logger } from '../utils/logger';

/**
 * Typed wrapper around `socket.io-client` for the `/screens` namespace.
 *
 * Responsibilities:
 *   - Manage the lifecycle of the underlying Socket (connect / disconnect).
 *   - Emit heartbeats with `emitWithAck('heartbeat', ...)` on a fixed cadence,
 *     wrapped in a 5s timeout so a stalled server doesn't hang the interval.
 *   - Expose a small, typed `on(event, handler)` API to upstream consumers.
 *
 * Socket.IO's own reconnection machinery is used — we don't schedule
 * reconnect timers ourselves. Policy comes from utils/constants.ts.
 */

const HEARTBEAT_ACK_TIMEOUT_MS = 5_000;
const KIOSK_EVENT_ACK_TIMEOUT_MS = 8_000;

export type SocketLifecycleEvent =
  | 'connect'
  | 'disconnect'
  | 'reconnect'
  | 'reconnect_attempt';

export type SocketServerEvent =
  | 'command'
  | 'content:updated'
  | 'config:updated'
  | 'screen:status'
  | 'pairing:revoked'
  | typeof VIDEOWALL_TICK_EVENT;

/**
 * Reason flag sent with `pairing:revoked` so the player UI can pick an
 * appropriate notice before clearing local state. `unlocked` and `rotated`
 * are admin-initiated; `pairing_revoked` is a generic catch-all for future
 * server-initiated revokes (e.g. token expiry sweep).
 */
export type PairingRevokedReason = 'unlocked' | 'rotated' | 'pairing_revoked';

export interface PairingRevokedEvent {
  screenId: string;
  reason: PairingRevokedReason;
}

export type SocketEvent = SocketLifecycleEvent | SocketServerEvent;

export interface CommandEnvelope extends ScreenCommandPayload {
  screenId: string;
}

export interface ContentUpdatedEvent {
  screenId: string;
  payload: ScreenContentPayload;
}

/**
 * Server push telling this device its config changed. Two shapes share the
 * event name: the per-screen emit carries `screenId`; the video-wall ROOM
 * emit (fork follow-up F1 — how wall-native tiles, and until the P7 cutover
 * also legacy wall-bound screens, hear about wall edits) carries
 * `videoWallId`. Either way the payload is only a refetch trigger — the
 * device's own token routes the follow-up config fetch (tile → tile config
 * endpoint, screen → screen config endpoint), and the conditional ETag/304
 * fetch makes a duplicate delivery a cheap no-op.
 */
export interface ConfigUpdatedEvent {
  screenId?: string;
  videoWallId?: string;
}

export interface ScreenStatusEvent {
  screenId: string;
  status: ScreenStatus;
  lastSeenAt: string | null;
}

export interface SocketEventPayloads {
  connect: void;
  disconnect: { reason: string };
  reconnect: { attempt: number };
  reconnect_attempt: { attempt: number };
  command: CommandEnvelope;
  'content:updated': ContentUpdatedEvent;
  'config:updated': ConfigUpdatedEvent;
  'screen:status': ScreenStatusEvent;
  'pairing:revoked': PairingRevokedEvent;
  [VIDEOWALL_TICK_EVENT]: VideoWallTick;
}

export type SocketEventHandler<K extends SocketEvent> = (
  payload: SocketEventPayloads[K],
) => void;

/**
 * Playhead telemetry sample (Sprint 4.1). The definition moved to
 * `@vewport/shared-types` (screens.ts) once the API's now-playing resolver
 * started reading it back out of `screen.metadata` — a cross-boundary wire
 * shape can't live player-local (Rule 3). Re-exported here (type-only) so
 * existing player imports (`PlayerEngine`, the playhead/watchdog specs)
 * keep compiling unchanged. Send-path behaviour is byte-identical.
 */
export type { PlayerPlayheadSample };

export interface SocketManagerOptions {
  url: string;
  token: string;
  /**
   * Invoked on every successful heartbeat ack with the freshly-FILTERED
   * clock offset (serverTime − localTime, ms — the min-RTT sample of the
   * recent-beat window, not necessarily this beat's raw sample). The
   * video-wall camera model uses this to align playback to the server clock.
   * Optional — when absent the offset is still tracked internally and
   * readable via {@link SocketManager.getClockOffsetMs}.
   */
  onClockOffset?: (offsetMs: number) => void;
  /**
   * Invoked ONCE when the server rejects the handshake for an AUTH reason
   * (the gateway tags such `connect_error`s with `data.code === 'unauthorized'`
   * — invalid/expired token, screen-slug mismatch, screen deleted, token
   * policy). Such a token will NEVER authenticate, so the manager stops its
   * (otherwise infinite) reconnect loop and the engine unpairs to the pairing
   * screen instead of hammering the server forever. A plain network outage is
   * NOT tagged, so it still retries indefinitely as before.
   */
  onAuthRejected?: (reason: string) => void;
  /**
   * Sampled immediately before each heartbeat emit; a non-null return rides
   * inside the beat's `deviceInfo` under the `playhead` key. Heartbeats only
   * fire while the socket is CONNECTED, so the sampler doubles as the
   * engine's playback-watchdog tick — a disconnected player (and recorder
   * mode, which never starts the heartbeat) is structurally never sampled.
   * Best-effort: a throwing sampler is logged and the beat proceeds without
   * a playhead.
   */
  getPlayhead?: () => PlayerPlayheadSample | null;
  /**
   * Initial heartbeat cadence in milliseconds (Phase 3.3 — server-tunable
   * cadence). Sanitized through the same clamp as
   * {@link SocketManager.setHeartbeatIntervalSeconds}; when absent or
   * invalid, `HEARTBEAT_INTERVAL_MS` (30s) applies — the pre-config
   * fallback.
   */
  heartbeatIntervalMs?: number;
}

/** Shape of the `data` socket.io attaches to a tagged middleware error. */
interface ConnectErrorData {
  code?: string;
}

interface HeartbeatAck {
  accepted: true;
  serverTime: string;
}

/** One heartbeat round-trip's clock measurement (see {@link SocketManager.emitHeartbeat}). */
interface ClockSample {
  /** serverTime − local round-trip midpoint, ms. */
  offset: number;
  /** Measured heartbeat round-trip time (emit → ack), ms. */
  rtt: number;
}

/**
 * How many heartbeat clock samples the min-RTT filter looks back over.
 * 8 beats × 30s cadence = a 4-minute horizon: long enough that a transient
 * congestion spike can't dominate, short enough to track real clock drift.
 */
const CLOCK_SAMPLE_WINDOW = 8;

/**
 * Sanitize a candidate heartbeat cadence (ms): non-finite / non-positive
 * values fall back to null (caller applies {@link HEARTBEAT_INTERVAL_MS});
 * finite values are clamped to [HEARTBEAT_INTERVAL_MIN_MS,
 * HEARTBEAT_INTERVAL_MAX_MS]. The 60s HARD CAP is load-bearing — the
 * server's offline grace, the dashboard playhead window, and the clock
 * filter's 8-beat horizon are all sized for it (see constants.ts).
 */
function sanitizeHeartbeatIntervalMs(candidate: number | undefined): number | null {
  if (candidate === undefined || !Number.isFinite(candidate) || candidate <= 0) {
    return null;
  }
  return Math.min(
    HEARTBEAT_INTERVAL_MAX_MS,
    Math.max(HEARTBEAT_INTERVAL_MIN_MS, Math.round(candidate)),
  );
}

export class SocketManager {
  private readonly url: string;
  private readonly token: string;
  private readonly onClockOffset: ((offsetMs: number) => void) | null;
  private readonly onAuthRejected: ((reason: string) => void) | null;
  private readonly getPlayhead: (() => PlayerPlayheadSample | null) | null;
  /** Latches true on the first auth rejection so we unpair exactly once. */
  private authRejected = false;
  private socket: Socket | null = null;
  private heartbeatTimer: number | null = null;
  private heartbeatInFlight = false;
  /**
   * Active heartbeat cadence (ms). Seeded from the constructor option (or
   * the 30s fallback) and retuned via {@link setHeartbeatIntervalSeconds}
   * when an applied config carries a different `heartbeatIntervalSeconds`.
   */
  private heartbeatIntervalMs: number;
  /**
   * Sliding window of the last {@link CLOCK_SAMPLE_WINDOW} heartbeat clock
   * samples. {@link getClockOffsetMs} reports the offset of the minimum-RTT
   * sample in this window — see the estimator comment in `emitHeartbeat`.
   */
  private clockSamples: ClockSample[] = [];
  /**
   * Filtered clock offset (serverTime − localTime) in ms — the offset of the
   * min-RTT sample in {@link clockSamples}. 0 until the first ack lands.
   */
  private clockOffsetMs = 0;

  constructor(options: SocketManagerOptions) {
    this.url = options.url;
    this.token = options.token;
    this.onClockOffset = options.onClockOffset ?? null;
    this.onAuthRejected = options.onAuthRejected ?? null;
    this.getPlayhead = options.getPlayhead ?? null;
    this.heartbeatIntervalMs =
      sanitizeHeartbeatIntervalMs(options.heartbeatIntervalMs) ??
      HEARTBEAT_INTERVAL_MS;
  }

  /**
   * Filtered estimate of the clock offset (serverTime − localTime, ms). Add
   * this to `Date.now()` to estimate the server's current wall-clock. The
   * value is the offset of the minimum-RTT sample among the last
   * {@link CLOCK_SAMPLE_WINDOW} heartbeat acks (NTP-style spike immunity).
   * Returns 0 until the first heartbeat ack has landed.
   */
  getClockOffsetMs(): number {
    return this.clockOffsetMs;
  }

  /**
   * Open the connection. Subsequent calls are no-ops (you must `disconnect()`
   * first to reconnect with a different token).
   */
  connect(): void {
    if (this.socket) return;
    const namespace = this.url.replace(/\/+$/, '') + WS_NAMESPACE;
    // Bind the realtime channel to the screen this device was CLAIMED for (not
    // the address bar), so the handshake is slug-bound even on the generic
    // player URL. The server rejects the handshake when the token's screen slug
    // doesn't match. Omitted only when neither a claimed nor a URL slug exists.
    const screenSlug = getEffectiveScreenSlug();
    const auth: Record<string, string> = { token: this.token };
    if (screenSlug) {
      auth[SCREEN_SLUG_AUTH_FIELD] = screenSlug;
    }
    const socket = io(namespace, {
      auth,
      transports: ['websocket'],
      reconnection: true,
      reconnectionDelay: RECONNECT_MIN_MS,
      reconnectionDelayMax: RECONNECT_MAX_MS,
      randomizationFactor: RECONNECT_RANDOMIZATION_FACTOR,
      reconnectionAttempts: Number.POSITIVE_INFINITY,
      timeout: 10_000,
      autoConnect: true,
    });

    socket.on('connect', () => {
      logger.info('[sc-player] socket connected id=' + socket.id);
    });
    socket.on('disconnect', (reason) => {
      logger.warn('[sc-player] socket disconnected reason=' + String(reason));
    });
    socket.on('connect_error', (error: Error) => {
      logger.warn('[sc-player] socket connect_error: ' + error.message);
      // The gateway tags AUTH rejections (bad/expired token, slug mismatch,
      // deleted screen, token policy) with `data.code === 'unauthorized'`. Such
      // a token can never authenticate, so retrying forever just hammers the
      // server and floods the screen with errors. Stop the reconnect loop and
      // tell the engine to unpair (→ pairing screen). An UNtagged connect_error
      // is a transient network problem — leave socket.io to keep retrying.
      const data = (error as Error & { data?: ConnectErrorData }).data;
      if (data?.code === 'unauthorized' && !this.authRejected) {
        this.authRejected = true;
        logger.error(
          '[sc-player] socket auth rejected (' +
            error.message +
            ') — halting reconnect and unpairing',
        );
        try {
          socket.io.opts.reconnection = false;
          socket.disconnect();
        } catch {
          /* best-effort — the unpair below is what matters */
        }
        if (this.onAuthRejected) {
          this.onAuthRejected(error.message || 'unauthorized');
        }
      }
    });
    socket.io.on('reconnect_attempt', (attempt: number) => {
      logger.info('[sc-player] socket reconnect_attempt #' + attempt);
    });
    socket.io.on('reconnect', (attempt: number) => {
      logger.info('[sc-player] socket reconnected after attempt #' + attempt);
    });
    socket.io.on('reconnect_error', (error: Error) => {
      logger.warn('[sc-player] socket reconnect_error: ' + error.message);
    });
    socket.io.on('reconnect_failed', () => {
      logger.error('[sc-player] socket reconnect_failed (should never happen with infinite attempts)');
    });

    this.socket = socket;
  }

  /**
   * Close the connection and stop the heartbeat. Safe to call if never connected.
   */
  disconnect(): void {
    this.stopHeartbeat();
    const socket = this.socket;
    if (!socket) return;
    this.socket = null;
    try {
      socket.removeAllListeners();
      socket.disconnect();
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.warn('[sc-player] socket disconnect failed: ' + err.message);
    }
  }

  /**
   * Subscribe to a lifecycle or server event. Returns an unsubscribe function.
   */
  on<K extends SocketEvent>(event: K, handler: SocketEventHandler<K>): () => void {
    const socket = this.requireSocket();

    // Lifecycle events are emitted by the Manager, not the Socket, for
    // reconnect_*; other lifecycle events come from the Socket itself.
    if (event === 'reconnect' || event === 'reconnect_attempt') {
      const mgrHandler = (attempt: number): void => {
        (handler as SocketEventHandler<'reconnect'>)({ attempt });
      };
      socket.io.on(event, mgrHandler);
      return () => {
        socket.io.off(event, mgrHandler);
      };
    }

    if (event === 'connect') {
      const h = (): void => {
        (handler as SocketEventHandler<'connect'>)(undefined);
      };
      socket.on('connect', h);
      return () => {
        socket.off('connect', h);
      };
    }

    if (event === 'disconnect') {
      const h = (reason: string): void => {
        (handler as SocketEventHandler<'disconnect'>)({ reason });
      };
      socket.on('disconnect', h);
      return () => {
        socket.off('disconnect', h);
      };
    }

    // Server events: forward the payload verbatim. socket.io-client's
    // untyped-listener fallback requires (...args: any[]) => void, so we cast
    // through `never` to satisfy the library without propagating `any`.
    const h = (payload: SocketEventPayloads[K]): void => {
      handler(payload);
    };
    const libHandler = h as never;
    socket.on(event, libHandler);
    return () => {
      socket.off(event, libHandler);
    };
  }

  /**
   * Begin emitting heartbeats on the active cadence (30s unless the server
   * config retuned it). The first beat fires on the next tick so the caller
   * has a chance to wire handlers first.
   */
  startHeartbeat(): void {
    if (this.heartbeatTimer !== null) return;
    // Fire once ~immediately, then on the interval.
    this.heartbeatTimer = window.setTimeout(() => {
      void this.emitHeartbeat();
      this.heartbeatTimer = window.setInterval(() => {
        void this.emitHeartbeat();
      }, this.heartbeatIntervalMs);
    }, 0);
  }

  /**
   * Retune the heartbeat cadence from a server-carried
   * `config.heartbeatIntervalSeconds` (Phase 3.3). Invalid/absent input
   * falls back to the 30s default; valid input is clamped to the 10..60s
   * bounds (see {@link sanitizeHeartbeatIntervalMs} — the 60s cap is
   * load-bearing). An unchanged value is a strict no-op; a changed value
   * re-arms the interval WITHOUT firing an immediate beat (the next beat is
   * at most one new interval away, well inside the server's 3-missed-beat
   * offline grace), and clock samples / in-flight state carry over — the
   * min-RTT filter is beat-count based, so a cadence change never resets it.
   */
  setHeartbeatIntervalSeconds(seconds: number | undefined): void {
    const nextMs =
      sanitizeHeartbeatIntervalMs(
        seconds === undefined ? undefined : seconds * 1000,
      ) ?? HEARTBEAT_INTERVAL_MS;
    if (nextMs === this.heartbeatIntervalMs) return;
    const previousMs = this.heartbeatIntervalMs;
    this.heartbeatIntervalMs = nextMs;
    if (this.heartbeatTimer === null) {
      // Not beating yet (recorder mode / pre-start) — the new cadence takes
      // effect when startHeartbeat() runs.
      return;
    }
    // Re-arm: the stored id may be the initial setTimeout or the interval,
    // so clear both ways (mirrors stopHeartbeat) before arming the new
    // interval.
    window.clearInterval(this.heartbeatTimer);
    window.clearTimeout(this.heartbeatTimer);
    this.heartbeatTimer = window.setInterval(() => {
      void this.emitHeartbeat();
    }, this.heartbeatIntervalMs);
    logger.info(
      '[sc-player] heartbeat cadence retuned ' +
        String(previousMs) +
        'ms -> ' +
        String(this.heartbeatIntervalMs) +
        'ms (server config)',
    );
  }

  /**
   * Stop the heartbeat loop. Does not disconnect the socket.
   */
  stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      window.clearTimeout(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private async emitHeartbeat(): Promise<void> {
    const socket = this.socket;
    if (!socket || !socket.connected) {
      logger.info('[sc-player] heartbeat skipped — socket not connected');
      return;
    }
    if (this.heartbeatInFlight) {
      logger.info('[sc-player] heartbeat skipped — previous beat still in flight');
      return;
    }
    this.heartbeatInFlight = true;
    const deviceInfo = collectDeviceInfo();
    // Sprint 4.1 — playhead telemetry. The sample rides in the free-form
    // metadata bag (no API change: the gateway merges deviceInfo verbatim
    // into the screen's jsonb metadata). Sampling here also drives the
    // engine's playback-watchdog tick — and because this method returns
    // early when the socket is not connected, a stalled NETWORK can never
    // be sampled as a stalled renderer.
    if (this.getPlayhead) {
      // Sprint 4.5 (W4) — the key ALWAYS ships once a sampler is configured:
      // a null sample is an explicit `playhead: null` TOMBSTONE, never an
      // omitted key. The gateway spread-merges deviceInfo into the screen's
      // jsonb metadata, so an omitted key would leave the LAST playlist
      // sample fossilised after the screen switches to design/wall/idle —
      // making "stale" indistinguishable from "stalled" during triage. The
      // explicit null overwrites it. A throwing sampler also tombstones:
      // its state is unknown, which must not read as the old sample either.
      let playhead: PlayerPlayheadSample | null = null;
      try {
        playhead = this.getPlayhead();
      } catch (sampleError: unknown) {
        const sampleErr =
          sampleError instanceof Error
            ? sampleError
            : new Error(String(sampleError));
        logger.warn(
          '[sc-player] playhead sampler threw — beat continues without it: ' +
            sampleErr.message,
        );
      }
      deviceInfo['playhead'] = playhead ?? null;
    }
    const payload = {
      status: ScreenStatus.ONLINE,
      deviceInfo,
    };

    // t0/t1 bracket the round trip so each beat yields an RTT-compensated
    // clock sample (see the estimator comment below).
    const t0 = Date.now();
    try {
      const ack = await raceWithTimeout<HeartbeatAck>(
        socket.emitWithAck('heartbeat', payload) as Promise<HeartbeatAck>,
        HEARTBEAT_ACK_TIMEOUT_MS,
      );
      const t1 = Date.now();
      logger.info('[sc-player] heartbeat ack serverTime=' + ack.serverTime);
      // NTP-style filtered clock estimator. The old raw sample
      // (serverTime − localTimeAtAck) was skewed by the FULL return leg of
      // whichever beat happened to be last, so one congested beat could yank
      // the estimate by hundreds of ms. Each beat now contributes a midpoint
      // sample — offset = serverTime − (t0+t1)/2 — which is exact on a
      // symmetric path and bounded by ±rtt/2 on an asymmetric one. We keep
      // the last CLOCK_SAMPLE_WINDOW samples and report the offset of the
      // MINIMUM-RTT sample: the tightest round trip carries the least
      // queueing delay, so its midpoint is the most trustworthy — a latency
      // spike lands in the window but never wins it. The first sample is a
      // window of one, so the offset still propagates immediately on the
      // first ack (PlayerEngine's one-shot video-wall reseed relies on that).
      const serverMs = Date.parse(ack.serverTime);
      if (Number.isFinite(serverMs)) {
        const rtt = t1 - t0;
        const sampleOffset = Math.round(serverMs - (t0 + t1) / 2);
        this.clockSamples.push({ offset: sampleOffset, rtt });
        if (this.clockSamples.length > CLOCK_SAMPLE_WINDOW) {
          this.clockSamples.shift();
        }
        // Min-RTT selection; `<=` makes ties prefer the NEWER sample, which
        // tracks real clock drift more closely at equal trustworthiness.
        let best = this.clockSamples[0]!;
        for (const sample of this.clockSamples) {
          if (sample.rtt <= best.rtt) {
            best = sample;
          }
        }
        this.clockOffsetMs = best.offset;
        if (this.onClockOffset) {
          try {
            this.onClockOffset(this.clockOffsetMs);
          } catch (cbError: unknown) {
            const cbErr =
              cbError instanceof Error ? cbError : new Error(String(cbError));
            logger.warn(
              '[sc-player] clock-offset listener threw: ' + cbErr.message,
            );
          }
        }
      }
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      if (err.message === 'HEARTBEAT_TIMEOUT') {
        logger.warn('[sc-player] heartbeat ack timed out after ' + HEARTBEAT_ACK_TIMEOUT_MS + 'ms');
      } else {
        logger.warn('[sc-player] heartbeat failed: ' + err.message);
      }
    } finally {
      this.heartbeatInFlight = false;
    }
  }

  private requireSocket(): Socket {
    if (!this.socket) {
      throw new Error('SocketManager: call connect() before on()');
    }
    return this.socket;
  }

  /**
   * Expose the underlying socket for components that need to attach
   * raw event listeners (e.g. the LivePreviewReceiver, which subscribes
   * to the WebRTC signaling events on the same `/screens` namespace).
   * Returns `null` until `connect()` has run so callers can defer wiring.
   */
  getSocket(): Socket | null {
    return this.socket;
  }

  /**
   * Interactive-kiosk layer — forward an embedded-app interaction up to the
   * server as a `kiosk:event`, returning the server ack (queue number / order
   * id). Wrapped in a timeout so a stalled server never hangs the bridge.
   * Rejects when the socket isn't connected or the ack times out.
   */
  async emitKioskEvent(envelope: ScreenInputEnvelope): Promise<KioskEventAck> {
    const socket = this.socket;
    if (!socket || !socket.connected) {
      throw new Error('kiosk:event skipped — socket not connected');
    }
    return await raceWithTimeout<KioskEventAck>(
      socket.emitWithAck(KIOSK_EVENT, envelope) as Promise<KioskEventAck>,
      KIOSK_EVENT_ACK_TIMEOUT_MS,
    );
  }
}

function raceWithTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: number | null = null;
  const timeout = new Promise<T>((_, reject) => {
    timer = window.setTimeout(() => {
      reject(new Error('HEARTBEAT_TIMEOUT'));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== null) {
      window.clearTimeout(timer);
    }
  });
}
