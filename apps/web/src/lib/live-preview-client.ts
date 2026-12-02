'use client';

import type { Socket } from 'socket.io-client';
import type {
  LivePreviewBounds,
  LivePreviewMessage,
} from '@vewport/shared-types';

/**
 * Lifecycle states for the designer-side live preview WebRTC initiator.
 *
 * Transitions:
 *   idle           → connecting     (start() invoked)
 *   connecting     → live           (ICE state == 'connected')
 *   live           → reconnecting   (ICE state == 'disconnected', grace timer armed)
 *   reconnecting   → live           (ICE recovers naturally inside grace window)
 *   reconnecting   → reconnecting   (grace expired → restartIce attempt fired)
 *   reconnecting   → error          (max-attempts cap exceeded)
 *   live           → disconnected   (ICE state == 'failed' with no grace pending)
 *   any            → error          (any thrown / rejected step in start)
 *   any            → idle           (stop() invoked, or 'closed' ICE)
 *
 * Session 7.1 Track C added the `'reconnecting'` arm so consumers can render
 * a distinct UI hint while a transient WiFi blip is being absorbed.
 */
export type LivePreviewState =
  | 'idle'
  | 'connecting'
  | 'live'
  | 'disconnected'
  | 'reconnecting'
  | 'error';

/**
 * How long we wait, after seeing `iceConnectionState === 'disconnected'`,
 * for the connection to recover naturally before kicking off an ICE restart.
 * Real-world WiFi blips are typically ≤ 3s; 5s gives that headroom plus a
 * margin for slow networks without making "permanent failure" feel slow.
 */
export const RECONNECT_GRACE_MS = 5_000;

/**
 * Maximum number of `pc.restartIce()` attempts per session before we give up
 * and surface `'error'` to the caller. Each attempt waits a fresh 5s grace
 * window before firing, so the worst-case time-to-error is roughly
 * `MAX_RECONNECT_ATTEMPTS * RECONNECT_GRACE_MS`.
 */
export const MAX_RECONNECT_ATTEMPTS = 3;

export interface LivePreviewClientOptions {
  /**
   * The shared `/dashboard` Socket.IO socket. The same socket the rest of the
   * dashboard uses for status events; we piggyback the WebRTC signaling
   * envelope on it. The api treats the socket as a transparent relay — no
   * media bytes flow through it.
   */
  socket: Socket;
  /**
   * Optional ICE server override. Defaults to a single Google STUN server
   * when unset. Production sets this via `NEXT_PUBLIC_WEBRTC_ICE_SERVERS`
   * (JSON-encoded `RTCIceServer[]`).
   */
  iceServers?: RTCIceServer[];
}

/**
 * Session 7.2 Track C — server-emitted error code surface. The api's
 * `preview:error` event uses these stable codes; consumers branch on
 * `code` to render targeted UX (e.g. "Already live by …" for BUSY).
 */
export type LivePreviewErrorCode =
  | 'PREVIEW_FORBIDDEN'
  | 'SCREEN_NOT_FOUND'
  | 'SCREEN_OFFLINE'
  | 'PREVIEW_BUSY'
  | 'PREVIEW_NO_SESSION'
  | 'PREVIEW_INVALID_PAYLOAD';

export interface LivePreviewServerError {
  code: LivePreviewErrorCode;
  message: string;
  /** Only set when `code === 'PREVIEW_BUSY'`. */
  busyDesigner?: { userId: string; name: string };
}

function isLivePreviewServerError(value: unknown): value is LivePreviewServerError {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  if (typeof r['code'] !== 'string') return false;
  if (typeof r['message'] !== 'string') return false;
  return true;
}

interface SignalEnvelope {
  screenId: string;
  sdp?: string;
  candidate?: RTCIceCandidateInit | null;
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
];

const FRAME_RATE = 30;

/**
 * Type-guard: is the value a well-formed signal envelope from the api?
 */
function isSignalEnvelope(value: unknown): value is SignalEnvelope {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (typeof record['screenId'] !== 'string') return false;
  return true;
}

// ---------------------------------------------------------------------------
// PeerSession — one RTCPeerConnection for ONE screen.
// ---------------------------------------------------------------------------

/**
 * Encapsulates a single peer connection targeting a single screen. The
 * `LivePreviewClient` owns a `Map<screenId, PeerSession>` and a single
 * shared captured `MediaStream`; each `PeerSession` adds those tracks to
 * its own `RTCPeerConnection` so one canvas-capture serves N peers.
 *
 * This class consolidates the per-peer behaviour from all three Session
 * 7.1 tracks:
 *  - Track A — fan-out lifecycle (start / teardown / state transitions).
 *  - Track B — `'collab'` data channel for cursor + selection broadcast.
 *  - Track C — ICE-restart resilience (grace timer + restart attempts).
 *
 * Public hooks `applyAnswer` / `applyIce` are called by the owning
 * `LivePreviewClient` after demuxing the shared socket listeners by
 * `screenId`.
 */
class PeerSession {
  pc: RTCPeerConnection | null = null;
  state: LivePreviewState = 'idle';

  // Track B — `'collab'` data channel for cursor + selection sync.
  // Created BEFORE `pc.createOffer()` so the channel ends up in the SDP.
  dataChannel: RTCDataChannel | null = null;

  // Track B — cursor coalescing scratch space. We collapse rapid
  // `mousemove` deliveries to one broadcast per animation frame.
  pendingCursor: { x: number; y: number } | null = null;
  cursorRafId: number | null = null;

  // Track C — ICE-restart resilience.
  reconnectAttempts: number = 0;
  reconnectGraceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    public readonly screenId: string,
    private readonly socket: Socket,
    private readonly iceServers: RTCIceServer[],
    private readonly stream: MediaStream,
    private readonly onStateChange: () => void,
  ) {}

  /**
   * Build the peer connection, attach every track from the shared stream,
   * open the `'collab'` data channel, wire ICE/connection-state handlers,
   * then send the SDP offer.
   */
  async start(): Promise<void> {
    if (this.state !== 'idle') {
      throw new Error(
        'PeerSession[' +
          this.screenId +
          ']: start() called while in state "' +
          this.state +
          '"',
      );
    }

    this.reconnectAttempts = 0;
    if (this.reconnectGraceTimer !== null) {
      clearTimeout(this.reconnectGraceTimer);
      this.reconnectGraceTimer = null;
    }
    this.setState('connecting');

    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    this.pc = pc;

    // Add every captured track to this peer connection. captureStream()
    // on a 2D canvas yields a single video track; future audio (e.g. video
    // widgets routed through the canvas) would land here too. Each
    // PeerSession iterates the SHARED stream and pins those same tracks
    // to its own RTCPeerConnection — one capture, N peers.
    for (const track of this.stream.getTracks()) {
      pc.addTrack(track, this.stream);
    }

    // Track B — open the `'collab'` data channel BEFORE `createOffer()`
    // so the channel ends up in the SDP. Ordered delivery is fine:
    // cursor messages are throttled to ~60Hz and selections are
    // infrequent. Errors are best-effort — collab is a non-essential
    // side channel; the video track is the real product.
    let collab: RTCDataChannel;
    try {
      collab = pc.createDataChannel('collab', { ordered: true });
    } catch (error: unknown) {
      this.setState('error');
      await this.teardown(false);
      throw new Error(
        'Failed to open collab data channel for ' +
          this.screenId +
          ': ' +
          (error instanceof Error ? error.message : String(error)),
      );
    }
    this.dataChannel = collab;
    collab.onopen = (): void => {
      // No-op: state transitions are already covered by the ICE
      // state-change handler; the data channel piggybacks on the
      // same connection lifecycle.
    };
    collab.onerror = (): void => {
      // Swallow — collab is best-effort. The video track is what we
      // really care about. The channel will fire `onclose` shortly
      // after a fatal error and we'll null the field there.
    };
    collab.onclose = (): void => {
      // Detach: subsequent broadcast attempts find a null channel and
      // become no-ops.
      this.dataChannel = null;
    };

    pc.onicecandidate = (event: RTCPeerConnectionIceEvent): void => {
      // Forward every candidate including the terminating null — the
      // player uses the null sentinel to know ICE gathering finished.
      this.socket.emit('preview:ice', {
        screenId: this.screenId,
        candidate: event.candidate ? event.candidate.toJSON() : null,
      });
    };

    pc.oniceconnectionstatechange = (): void => {
      const ice = pc.iceConnectionState;
      // Track C — `'disconnected'` is treated as a transient WiFi blip
      // and gets a 5s grace window before we kick off `restartIce()`.
      // `'failed'` is treated as a hard failure that goes straight to
      // a restart attempt (subject to the 3-attempt cap).
      if (ice === 'connected' || ice === 'completed') {
        if (this.reconnectGraceTimer !== null) {
          clearTimeout(this.reconnectGraceTimer);
          this.reconnectGraceTimer = null;
        }
        this.reconnectAttempts = 0;
        this.setState('live');
        return;
      }
      if (ice === 'disconnected') {
        if (this.reconnectGraceTimer === null) {
          this.setState('reconnecting');
          this.reconnectGraceTimer = setTimeout(() => {
            void this.attemptIceRestart();
          }, RECONNECT_GRACE_MS);
        }
        return;
      }
      if (ice === 'failed') {
        if (this.reconnectGraceTimer !== null) {
          clearTimeout(this.reconnectGraceTimer);
          this.reconnectGraceTimer = null;
        }
        this.setState('reconnecting');
        void this.attemptIceRestart();
        return;
      }
      if (ice === 'closed') {
        if (this.reconnectGraceTimer !== null) {
          clearTimeout(this.reconnectGraceTimer);
          this.reconnectGraceTimer = null;
        }
        this.setState('idle');
        return;
      }
      // 'new' / 'checking' — keep the current 'connecting' state.
    };

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const sdp = offer.sdp;
      if (typeof sdp !== 'string' || sdp.length === 0) {
        throw new Error('createOffer produced no SDP');
      }
      this.socket.emit('preview:offer', {
        screenId: this.screenId,
        sdp,
      });
    } catch (error: unknown) {
      this.setState('error');
      await this.teardown(false);
      throw error instanceof Error
        ? error
        : new Error('Failed to create or send offer: ' + String(error));
    }
  }

  /**
   * Track C — drive a single ICE-restart cycle. Called either from the
   * grace-period timer (after `'disconnected'` failed to recover on its
   * own) or directly from `'failed'`.
   *
   * Behaviour:
   *  - Increments `reconnectAttempts`; transitions to `'error'` once the
   *    cap is exceeded and tears down so the caller can recover.
   *  - Emits a fresh offer with `iceRestart: true` so the candidate pair
   *    gets re-gathered. Stays in `'reconnecting'` until ICE flips back
   *    to `'connected'`.
   *  - On any thrown step, transitions to `'error'` and tears down.
   */
  private async attemptIceRestart(): Promise<void> {
    this.reconnectGraceTimer = null;
    const pc = this.pc;
    if (!pc) return;

    this.reconnectAttempts += 1;
    if (this.reconnectAttempts > MAX_RECONNECT_ATTEMPTS) {
      this.setState('error');
      await this.teardownToError();
      return;
    }

    try {
      const offer = await pc.createOffer({ iceRestart: true });
      await pc.setLocalDescription(offer);
      const sdp = offer.sdp;
      if (typeof sdp !== 'string' || sdp.length === 0) {
        throw new Error('createOffer({ iceRestart: true }) produced no SDP');
      }
      this.socket.emit('preview:offer', { screenId: this.screenId, sdp });
    } catch {
      this.setState('error');
      await this.teardownToError();
    }
  }

  /**
   * Track C helper — tear down resources, but leave the publicly-observable
   * state as `'error'` rather than `'idle'`. Used only by the
   * `attemptIceRestart` cap-exceeded / failure branches.
   */
  private async teardownToError(): Promise<void> {
    await this.teardown(true);
    // teardown() ends with setState('idle'). Re-assert 'error' so the
    // terminal state is the one the caller cares about.
    this.state = 'error';
    this.onStateChange();
  }

  /**
   * Apply a remote SDP answer demuxed from the shared
   * `preview:answer-from-server` listener.
   */
  applyAnswer(sdp: string): void {
    const pc = this.pc;
    if (!pc) return;
    const remote: RTCSessionDescriptionInit = { type: 'answer', sdp };
    pc.setRemoteDescription(remote).catch((error: unknown) => {
      // eslint-disable-next-line no-console
      console.error(
        '[live-preview] setRemoteDescription failed for ' + this.screenId,
        error,
      );
      this.setState('error');
    });
  }

  /**
   * Apply a remote ICE candidate demuxed from the shared
   * `preview:ice-from-server` listener.
   */
  applyIce(candidate: RTCIceCandidateInit): void {
    const pc = this.pc;
    if (!pc) return;
    pc.addIceCandidate(candidate).catch((error: unknown) => {
      // eslint-disable-next-line no-console
      console.error(
        '[live-preview] addIceCandidate failed for ' + this.screenId,
        error,
      );
    });
  }

  /**
   * Tear down peer connection + data channel + grace timer + cursor RAF.
   * The shared MediaStream is owned by the LivePreviewClient and is NOT
   * touched here. `notifyPeer=true` emits `preview:end` for the player's
   * receiver to release. Idempotent.
   */
  async teardown(notifyPeer: boolean): Promise<void> {
    // Track C — always cancel a pending grace timer FIRST so a
    // late-firing `attemptIceRestart()` can never re-enter teardown
    // after we've already started cleaning up.
    if (this.reconnectGraceTimer !== null) {
      clearTimeout(this.reconnectGraceTimer);
      this.reconnectGraceTimer = null;
    }
    this.reconnectAttempts = 0;

    // Track B — flush the cursor throttle. `cancelAnimationFrame` exists
    // in jsdom (no-op fallback) and every real browser; we still guard
    // with `typeof` for the SSR-imported edge case.
    if (this.cursorRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.cursorRafId);
      }
      this.cursorRafId = null;
    }
    this.pendingCursor = null;

    if (notifyPeer) {
      try {
        this.socket.emit('preview:end', { screenId: this.screenId });
      } catch (error: unknown) {
        // eslint-disable-next-line no-console
        console.error(
          '[live-preview] failed to emit preview:end for ' + this.screenId,
          error,
        );
      }
    }

    // Track B — close the collab data channel before the peer connection.
    // pc.close() would close it implicitly, but doing it explicitly gives
    // a cleaner failure surface.
    if (this.dataChannel) {
      try {
        this.dataChannel.close();
      } catch (error: unknown) {
        // eslint-disable-next-line no-console
        console.error(
          '[live-preview] dataChannel.close failed for ' + this.screenId,
          error,
        );
      }
      this.dataChannel = null;
    }

    if (this.pc) {
      try {
        this.pc.onicecandidate = null;
        this.pc.oniceconnectionstatechange = null;
        this.pc.close();
      } catch (error: unknown) {
        // eslint-disable-next-line no-console
        console.error(
          '[live-preview] pc.close failed for ' + this.screenId,
          error,
        );
      }
      this.pc = null;
    }

    this.setState('idle');
    return Promise.resolve();
  }

  setState(next: LivePreviewState): void {
    if (this.state === next) return;
    this.state = next;
    this.onStateChange();
  }

  // -------------------------------------------------------------------------
  // Track B — per-peer collab data channel send helpers.
  // -------------------------------------------------------------------------

  /**
   * Stage a cursor position and schedule a one-per-rAF flush. Multiple
   * calls within a single frame collapse to the LATEST position only;
   * intermediate positions are intentionally dropped.
   */
  enqueueCursor(x: number, y: number): void {
    this.pendingCursor = { x, y };
    if (this.cursorRafId !== null) return;
    if (typeof requestAnimationFrame !== 'function') {
      // SSR / pre-DOM-ready: fire synchronously so the message isn't
      // lost — there's no rAF to schedule against.
      const pending = this.pendingCursor;
      this.pendingCursor = null;
      if (pending) {
        this.broadcast({ kind: 'cursor', x: pending.x, y: pending.y });
      }
      return;
    }
    this.cursorRafId = requestAnimationFrame((): void => {
      this.cursorRafId = null;
      const pending = this.pendingCursor;
      this.pendingCursor = null;
      if (pending) {
        this.broadcast({ kind: 'cursor', x: pending.x, y: pending.y });
      }
    });
  }

  /**
   * Send a `LivePreviewMessage` to this peer over its collab data
   * channel. Best-effort: silently no-ops when the channel is null or
   * not in `'open'` state.
   */
  broadcast(msg: LivePreviewMessage): void {
    const dc = this.dataChannel;
    if (!dc || dc.readyState !== 'open') return;
    let json: string;
    try {
      json = JSON.stringify(msg);
    } catch (error: unknown) {
      // eslint-disable-next-line no-console
      console.error(
        '[live-preview] failed to serialize collab message for ' +
          this.screenId,
        error,
      );
      return;
    }
    try {
      dc.send(json);
    } catch (error: unknown) {
      // Per-peer best-effort: a transient error on the data channel
      // doesn't abort the live-preview session. Logging only.
      // eslint-disable-next-line no-console
      console.error(
        '[live-preview] dataChannel.send failed for ' + this.screenId,
        error,
      );
    }
  }
}

// Re-exported so callers can reach the shared types through the same
// import surface they already use.
export type { LivePreviewBounds, LivePreviewMessage };

// ---------------------------------------------------------------------------
// LivePreviewClient — N PeerSessions, ONE shared captureStream.
// ---------------------------------------------------------------------------

/**
 * Designer-side WebRTC initiator. Captures the canvas ONCE per `start()`
 * call and fans the same `MediaStream` out to every requested screen via
 * a per-screen `RTCPeerConnection`. Signaling is relayed through the
 * supplied Socket.IO socket using the canonical `preview:*` event names;
 * media flows peer-to-peer and never touches the api.
 *
 * Concurrency model: a single client instance manages a `Map<screenId,
 * PeerSession>`. Calling `start([id])` while a peer for `id` is already
 * active is a programmer error and rejects. Calling `start` with a NEW
 * set of ids while old peers are still live ADDS the new peers — old
 * peers continue running until `stop()` is called.
 */
export class LivePreviewClient {
  private stream: MediaStream | null = null;
  private peers = new Map<string, PeerSession>();
  private listeners: Array<(s: LivePreviewState) => void> = [];

  // Cached aggregate state — listeners fire on every per-peer transition
  // (so consumers re-read perScreenState) but we keep this slot so a
  // synchronous `getState()` is O(1).
  private aggregateState: LivePreviewState = 'idle';

  // Shared socket listeners — installed lazily on the first start, removed
  // when the last peer ends. Each listener demuxes by `screenId` and
  // routes to the matching `PeerSession`.
  private onAnswer: ((payload: unknown) => void) | null = null;
  private onIce: ((payload: unknown) => void) | null = null;
  private onEnd: ((payload: unknown) => void) | null = null;
  private onErrorListener: ((payload: unknown) => void) | null = null;

  // Session 7.2 Track C — caller-supplied error subscribers. The
  // `preview:error` event from the api fans out to these once the
  // socket-level listener is installed. Multiple subscribers are
  // supported so the hook AND ad-hoc consumers (e.g. a toast handler)
  // can both observe.
  private errorSubscribers: Array<(err: LivePreviewServerError) => void> = [];

  constructor(private readonly opts: LivePreviewClientOptions) {}

  /**
   * Begin live-preview sessions for every screen in `screenIds`. Captures
   * the canvas ONCE at 30 fps and shares the resulting MediaStream across
   * every `PeerSession`. Resolves once every offer has been sent (or
   * rejected) — `Promise.allSettled` semantics, not all-or-nothing: a
   * single failed peer does not poison the others. Per-screen state is
   * available via `getPerScreenState()`.
   *
   * Backward-compat: passing a single string is supported at runtime and
   * is sugar for `start([id], canvas)`.
   */
  async start(
    screenIds: ReadonlyArray<string> | string,
    canvas: HTMLCanvasElement,
  ): Promise<void> {
    // Runtime guard for the legacy single-string call shape so existing
    // 7.0 callers keep working without a type-level overload.
    if (typeof screenIds === 'string') {
      return this.start([screenIds], canvas);
    }

    if (screenIds.length === 0) {
      throw new Error(
        'LivePreviewClient.start() requires at least one screenId',
      );
    }

    // Reject duplicates against currently active peers — the caller must
    // stop a screen before re-starting it on the same client.
    const conflicts: string[] = [];
    for (const id of screenIds) {
      if (this.peers.has(id)) conflicts.push(id);
    }
    if (conflicts.length > 0) {
      throw new Error(
        'LivePreviewClient: peers already active for ' +
          conflicts.join(', ') +
          '; call stop(id) first',
      );
    }

    // Capture the canvas ONCE per start call. If we already have an
    // active stream from a previous start (i.e. caller is adding peers
    // to an existing broadcast), reuse it so we don't double-capture.
    if (!this.stream) {
      try {
        this.stream = canvas.captureStream(FRAME_RATE);
      } catch (error: unknown) {
        throw new Error(
          'Failed to capture canvas stream: ' +
            (error instanceof Error ? error.message : String(error)),
        );
      }
    }
    const stream = this.stream;

    this.ensureSocketListenersInstalled();

    const iceServers = this.opts.iceServers ?? DEFAULT_ICE_SERVERS;
    const sessions: PeerSession[] = [];
    for (const id of screenIds) {
      const session = new PeerSession(
        id,
        this.opts.socket,
        iceServers,
        stream,
        () => this.recomputeAggregateState(),
      );
      this.peers.set(id, session);
      sessions.push(session);
    }
    // Recompute once now that the new peers are registered.
    this.recomputeAggregateState();

    const results = await Promise.allSettled(
      sessions.map((s) => s.start()),
    );

    // Drop peers whose start() rejected so the aggregate state isn't
    // permanently stuck for a screen that never connected.
    for (let i = 0; i < results.length; i += 1) {
      const result = results[i];
      const session = sessions[i];
      if (!session) continue;
      if (result?.status === 'rejected') {
        await session.teardown(false).catch(() => undefined);
        this.peers.delete(session.screenId);
      }
    }

    // If EVERY peer failed and there are no other live peers, tear down
    // the shared stream + listeners.
    if (this.peers.size === 0) {
      this.teardownSharedResources();
    }

    this.recomputeAggregateState();

    // If every peer in this start() call failed, surface the FIRST
    // rejection so the caller's await throws (matches single-screen 7.0
    // behaviour). If only some failed, resolve — per-screen state
    // surfaces the partial failure.
    const allRejected =
      results.length > 0 &&
      results.every((r) => r.status === 'rejected');
    if (allRejected) {
      const first = results[0];
      if (first && first.status === 'rejected') {
        throw first.reason instanceof Error
          ? first.reason
          : new Error(String(first.reason));
      }
    }
  }

  /**
   * End one specific peer (when `screenId` is given) or every active
   * peer (no arg). Idempotent. The shared captureStream tracks are only
   * stopped when the LAST peer ends — never pull the stream out from
   * under a still-live peer.
   */
  async stop(screenId?: string): Promise<void> {
    if (screenId !== undefined) {
      const peer = this.peers.get(screenId);
      if (!peer) return;
      this.peers.delete(screenId);
      await peer.teardown(true);
      if (this.peers.size === 0) {
        this.teardownSharedResources();
      }
      this.recomputeAggregateState();
      return;
    }

    if (this.peers.size === 0) return;
    const all = Array.from(this.peers.values());
    this.peers.clear();
    await Promise.allSettled(all.map((p) => p.teardown(true)));
    this.teardownSharedResources();
    this.recomputeAggregateState();
  }

  /**
   * Aggregated state across every active peer:
   *  - 0 peers          → 'idle'
   *  - any 'connecting' → 'connecting'  (initial handshake outranks all)
   *  - any 'live'       → 'live'        (preserve "live on N" UX even
   *                                      with mixed live/disconnected)
   *  - any 'reconnecting' (no live)     → 'reconnecting'
   *  - any 'error' (rest idle/disconnected) → 'error'
   *  - all 'disconnected' → 'disconnected'
   */
  getState(): LivePreviewState {
    return this.aggregateState;
  }

  /**
   * Snapshot of every active peer's individual state, indexed by
   * screenId. Returned as a fresh `ReadonlyMap` so callers can iterate
   * without worrying about concurrent mutation.
   */
  getPerScreenState(): ReadonlyMap<string, LivePreviewState> {
    const out = new Map<string, LivePreviewState>();
    for (const [id, peer] of this.peers) {
      out.set(id, peer.state);
    }
    return out;
  }

  /**
   * Active screen ids in insertion order. Empty when no broadcast is
   * running.
   */
  getTargetScreenIds(): ReadonlyArray<string> {
    return Array.from(this.peers.keys());
  }

  /**
   * Session 7.2 Track A — expose the shared captured `MediaStream` so
   * a `PreviewRecorder` can read the SAME stream the WebRTC peers
   * consume. Returns `null` while no broadcast is active. The caller
   * MUST NOT stop tracks on the returned stream — track lifetime is
   * owned by `LivePreviewClient.teardownSharedResources()`.
   */
  getCapturedStream(): MediaStream | null {
    return this.stream ?? null;
  }

  /**
   * Subscribe to AGGREGATE state changes. The callback fires on EVERY
   * per-peer transition (so consumers re-read `getPerScreenState()`)
   * even when the aggregate value itself is unchanged. The argument is
   * always the current aggregate. Returns an unsubscribe function.
   */
  onStateChange(cb: (s: LivePreviewState) => void): () => void {
    this.listeners.push(cb);
    return () => {
      this.listeners = this.listeners.filter((fn) => fn !== cb);
    };
  }

  /**
   * Session 7.2 Track C — subscribe to server-emitted `preview:error`
   * events. The listener fires for every well-formed error payload the
   * api sends on this socket; downstream code can branch on
   * `error.code` (e.g. PREVIEW_BUSY) to render targeted UX. Returns an
   * unsubscribe function. Installs the underlying socket listener on
   * first subscription so unauthenticated mounts pay nothing.
   */
  onError(cb: (err: LivePreviewServerError) => void): () => void {
    this.errorSubscribers.push(cb);
    this.ensureErrorListenerInstalled();
    return () => {
      this.errorSubscribers = this.errorSubscribers.filter((fn) => fn !== cb);
    };
  }

  private ensureErrorListenerInstalled(): void {
    if (this.onErrorListener) return;
    const socket = this.opts.socket;
    this.onErrorListener = (payload: unknown): void => {
      if (!isLivePreviewServerError(payload)) return;
      // Snapshot the subscribers list so an unsubscribe inside a callback
      // can't mutate the iteration mid-flight.
      for (const fn of this.errorSubscribers.slice()) {
        try {
          fn(payload);
        } catch (error: unknown) {
          // eslint-disable-next-line no-console
          console.error(
            '[live-preview] preview:error subscriber threw',
            error,
          );
        }
      }
    };
    socket.on('preview:error', this.onErrorListener);
  }

  // -------------------------------------------------------------------------
  // Track B — public collab API. Fans out to every active PeerSession.
  // -------------------------------------------------------------------------

  /**
   * Broadcast a cursor position to every connected player. `x` and `y`
   * are NORMALIZED canvas-space coordinates in [0, 1]. Throttled per
   * peer to one send per animation frame; safe to call from a
   * `mousemove` handler. No-op when no peers are active.
   */
  sendCursor(x: number, y: number): void {
    for (const peer of this.peers.values()) {
      peer.enqueueCursor(x, y);
    }
  }

  /**
   * Broadcast a selection update to every connected player. `bounds`
   * are NORMALIZED canvas-space rectangles in [0, 1]. Pass empty arrays
   * to clear the players' overlays. Sent immediately — no throttle.
   */
  sendSelection(
    elementIds: ReadonlyArray<string>,
    bounds: ReadonlyArray<LivePreviewBounds>,
  ): void {
    const msg: LivePreviewMessage = {
      kind: 'selection',
      elementIds,
      bounds,
    };
    for (const peer of this.peers.values()) {
      peer.broadcast(msg);
    }
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private computeAggregate(): LivePreviewState {
    if (this.peers.size === 0) return 'idle';
    let hasConnecting = false;
    let hasReconnecting = false;
    let hasLive = false;
    let hasDisconnected = false;
    let hasError = false;
    for (const peer of this.peers.values()) {
      switch (peer.state) {
        case 'connecting':
          hasConnecting = true;
          break;
        case 'reconnecting':
          hasReconnecting = true;
          break;
        case 'live':
          hasLive = true;
          break;
        case 'disconnected':
          hasDisconnected = true;
          break;
        case 'error':
          hasError = true;
          break;
        case 'idle':
          // Freshly-constructed peer awaiting start — bias toward
          // 'connecting' for a smoother UI.
          hasConnecting = true;
          break;
      }
    }
    if (hasConnecting) return 'connecting';
    if (hasLive) return 'live';
    if (hasReconnecting) return 'reconnecting';
    if (hasError) return 'error';
    if (hasDisconnected) return 'disconnected';
    return 'idle';
  }

  private recomputeAggregateState(): void {
    const next = this.computeAggregate();
    this.aggregateState = next;
    // Always notify — consumers binding to `perScreenState` need to
    // refresh even when the aggregate value is unchanged.
    for (const fn of this.listeners) fn(next);
  }

  private ensureSocketListenersInstalled(): void {
    if (this.onAnswer || this.onIce || this.onEnd) return;

    const socket = this.opts.socket;
    this.onAnswer = (payload: unknown): void => {
      if (!isSignalEnvelope(payload)) return;
      if (typeof payload.sdp !== 'string') return;
      const peer = this.peers.get(payload.screenId);
      if (!peer) return;
      peer.applyAnswer(payload.sdp);
    };
    this.onIce = (payload: unknown): void => {
      if (!isSignalEnvelope(payload)) return;
      if (!payload.candidate) return;
      const peer = this.peers.get(payload.screenId);
      if (!peer) return;
      peer.applyIce(payload.candidate);
    };
    this.onEnd = (payload: unknown): void => {
      if (!isSignalEnvelope(payload)) return;
      const peer = this.peers.get(payload.screenId);
      if (!peer) return;
      this.peers.delete(payload.screenId);
      void peer
        .teardown(false)
        .catch(() => undefined)
        .finally(() => {
          if (this.peers.size === 0) {
            this.teardownSharedResources();
          }
          this.recomputeAggregateState();
        });
    };

    socket.on('preview:answer-from-server', this.onAnswer);
    socket.on('preview:ice-from-server', this.onIce);
    socket.on('preview:end-from-server', this.onEnd);
  }

  private detachSocketListeners(): void {
    const socket = this.opts.socket;
    if (this.onAnswer) {
      socket.off('preview:answer-from-server', this.onAnswer);
      this.onAnswer = null;
    }
    if (this.onIce) {
      socket.off('preview:ice-from-server', this.onIce);
      this.onIce = null;
    }
    if (this.onEnd) {
      socket.off('preview:end-from-server', this.onEnd);
      this.onEnd = null;
    }
    // Track C — also drop the error listener so the socket isn't left
    // holding a reference into a torn-down client. The subscriber list
    // is intentionally left intact: the React hook's effect-cleanup
    // unsubscribes its own callback explicitly, and re-arming the
    // listener on a future subscription is handled by
    // `ensureErrorListenerInstalled`.
    if (this.onErrorListener) {
      socket.off('preview:error', this.onErrorListener);
      this.onErrorListener = null;
    }
  }

  /**
   * Stop every captured track and detach socket listeners. Only safe to
   * call when `peers.size === 0` — pulling tracks out from under a live
   * peer would kill its outbound media.
   */
  private teardownSharedResources(): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch (error: unknown) {
          // eslint-disable-next-line no-console
          console.error('[live-preview] track.stop failed', error);
        }
      }
      this.stream = null;
    }
    this.detachSocketListeners();
  }
}
