import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import type { Socket } from 'socket.io-client';
import {
  LivePreviewClient,
  MAX_RECONNECT_ATTEMPTS,
  RECONNECT_GRACE_MS,
} from '../live-preview-client';

/**
 * Session 7.1 Track C — designer-side reconnect / ICE-restart resilience.
 *
 * Strategy:
 *  - Mock `RTCPeerConnection` with full state-machine control. `setIceState`
 *    flips `iceConnectionState` and synchronously fires the bound listener,
 *    which is exactly how a real browser delivers the event (microtasks
 *    aren't involved in the dispatch itself).
 *  - Mock `HTMLCanvasElement.captureStream` to return a real-shaped object
 *    so `LivePreviewClient.start()` sails past its capture-stream block
 *    without touching jsdom's missing impl.
 *  - Drive timers with `vi.useFakeTimers()` so the 5s grace window can be
 *    advanced deterministically.
 *  - The test socket is a hand-rolled stub that records `emit` calls and
 *    fans `__fire(event, payload)` out to listeners — same pattern as the
 *    player-side `LivePreviewReceiver.spec.ts` harness.
 */

const SCREEN_A = 'a1111111-1111-4111-8111-111111111111';
const SCREEN_B = 'b2222222-2222-4222-8222-222222222222';
const OFFER_SDP_BASE = 'v=0\r\no=- 1 1 IN IP4 0.0.0.0\r\ns=-\r\nm=video 9 RTP/SAVPF 100';

// ---- MediaStream / Track stubs -------------------------------------------

class MockMediaStreamTrack {
  kind = 'video';
  stopped = false;
  stop(): void {
    this.stopped = true;
  }
}

class MockMediaStream {
  private readonly tracks: MockMediaStreamTrack[];
  constructor(tracks: MockMediaStreamTrack[] = []) {
    this.tracks = tracks;
  }
  getTracks(): MockMediaStreamTrack[] {
    return this.tracks.slice();
  }
}

// ---- DataChannel stub ----------------------------------------------------
//
// LivePreviewClient calls `pc.createDataChannel('collab', { ordered: true })`
// before issuing the offer. The stub just records the calls and exposes a
// minimal RTCDataChannel-shaped surface so the client's `onopen`/`onclose`
// hooks attach without throwing.

class MockDataChannel {
  onopen: (() => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  readyState: RTCDataChannelState = 'connecting';
  send: Mock = vi.fn();
  close: Mock = vi.fn();
}

// ---- RTCPeerConnection stub ----------------------------------------------

interface RecordedPc {
  pc: MockPC;
  setIceState: (state: RTCIceConnectionState) => void;
  createOffer: Mock;
  setLocalDescription: Mock;
  setRemoteDescription: Mock;
  close: Mock;
  createDataChannel: Mock;
  config: RTCConfiguration | undefined;
}

const allPcs: RecordedPc[] = [];

class MockPC {
  iceConnectionState: RTCIceConnectionState = 'new';
  connectionState: RTCPeerConnectionState = 'new';
  signalingState: RTCSignalingState = 'stable';
  onicecandidate: ((event: RTCPeerConnectionIceEvent) => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  ontrack: ((event: RTCTrackEvent) => void) | null = null;
  ondatachannel: ((event: RTCDataChannelEvent) => void) | null = null;
  config: RTCConfiguration | undefined;

  addTrack: Mock = vi.fn(() => ({}) as RTCRtpSender);
  // `createOffer` is parameterless OR takes RTCOfferOptions ({ iceRestart }).
  // Capture the option so tests can assert iceRestart === true.
  createOffer: Mock = vi.fn(
    async (opts?: RTCOfferOptions): Promise<RTCSessionDescriptionInit> => ({
      type: 'offer',
      sdp: opts?.iceRestart ? OFFER_SDP_BASE + '\r\na=ice-restart' : OFFER_SDP_BASE,
    }),
  );
  setLocalDescription: Mock = vi.fn(async (): Promise<void> => undefined);
  setRemoteDescription: Mock = vi.fn(async (): Promise<void> => undefined);
  addIceCandidate: Mock = vi.fn(async (): Promise<void> => undefined);
  close: Mock = vi.fn();
  createDataChannel: Mock = vi.fn(
    (_label: string, _init?: RTCDataChannelInit): MockDataChannel => new MockDataChannel(),
  );

  constructor(config?: RTCConfiguration) {
    this.config = config;
    allPcs.push({
      pc: this,
      setIceState: (state: RTCIceConnectionState) => {
        this.iceConnectionState = state;
        this.oniceconnectionstatechange?.();
      },
      createOffer: this.createOffer,
      setLocalDescription: this.setLocalDescription,
      setRemoteDescription: this.setRemoteDescription,
      close: this.close,
      createDataChannel: this.createDataChannel,
      config,
    });
  }
}

// ---- Socket stub ---------------------------------------------------------

type Listener = (payload: unknown) => void;

interface FakeSocket {
  on(event: string, cb: Listener): FakeSocket;
  off(event: string, cb: Listener): FakeSocket;
  emit(event: string, payload: unknown): void;
  __fire(event: string, payload: unknown): void;
  __emits: Array<{ event: string; payload: unknown }>;
}

function makeSocket(): FakeSocket {
  const listeners = new Map<string, Set<Listener>>();
  const emits: Array<{ event: string; payload: unknown }> = [];
  const sock: FakeSocket = {
    on(event: string, cb: Listener): FakeSocket {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(cb);
      return sock;
    },
    off(event: string, cb: Listener): FakeSocket {
      listeners.get(event)?.delete(cb);
      return sock;
    },
    emit(event: string, payload: unknown): void {
      emits.push({ event, payload });
    },
    __fire(event: string, payload: unknown): void {
      const set = listeners.get(event);
      if (!set) return;
      for (const cb of [...set]) cb(payload);
    },
    __emits: emits,
  };
  return sock;
}

// ---- Canvas stub ---------------------------------------------------------

function makeCanvas(): HTMLCanvasElement {
  // jsdom ships an HTMLCanvasElement but doesn't implement captureStream.
  // We patch a typed shim for the duration of the test.
  const canvas = document.createElement('canvas');
  (canvas as HTMLCanvasElement & {
    captureStream: (frameRate?: number) => MediaStream;
  }).captureStream = (_frameRate?: number): MediaStream => {
    return new MockMediaStream([new MockMediaStreamTrack()]) as unknown as MediaStream;
  };
  return canvas;
}

// ---- Lifecycle -----------------------------------------------------------

beforeEach(() => {
  allPcs.length = 0;
  vi.useFakeTimers();
  vi.stubGlobal('RTCPeerConnection', MockPC);
  vi.stubGlobal('MediaStream', MockMediaStream);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/**
 * Spin off a started session. Awaits microtasks so that `start()`'s
 * `await pc.createOffer()` chain has fully resolved by the time we return.
 */
async function startSession(
  client: LivePreviewClient,
  screenId: string,
  canvas: HTMLCanvasElement,
): Promise<void> {
  const startPromise = client.start(screenId, canvas);
  // Allow all microtasks queued by `start()` to drain.
  await vi.advanceTimersByTimeAsync(0);
  await startPromise;
}

describe('LivePreviewClient — Session 7.1 Track C reconnect grace', () => {
  it('1. grace-period cancels on early recovery — restartIce is NOT called', async () => {
    const socket = makeSocket();
    const client = new LivePreviewClient({
      socket: socket as unknown as Socket,
    });
    const canvas = makeCanvas();

    await startSession(client, SCREEN_A, canvas);

    expect(allPcs).toHaveLength(1);
    const rec = allPcs[0]!;
    // The initial offer (no `iceRestart`) was issued during start().
    expect(rec.createOffer).toHaveBeenCalledTimes(1);
    const initialOpts = rec.createOffer.mock.calls[0]?.[0];
    expect(initialOpts?.iceRestart ?? false).toBe(false);

    // Drive the connection to live.
    rec.setIceState('connected');
    expect(client.getState()).toBe('live');

    // Now simulate a transient blip.
    rec.setIceState('disconnected');
    expect(client.getState()).toBe('reconnecting');

    // Advance only 2s — well within the grace window.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(client.getState()).toBe('reconnecting');

    // Connection recovers naturally.
    rec.setIceState('connected');
    expect(client.getState()).toBe('live');

    // Push past the original grace deadline to prove the timer was cancelled.
    await vi.advanceTimersByTimeAsync(RECONNECT_GRACE_MS);
    // Still exactly one `createOffer` (the initial one) — no restart fired.
    expect(rec.createOffer).toHaveBeenCalledTimes(1);
    // No iceRestart-flagged offer was emitted to the socket.
    const offerEmits = socket.__emits.filter((e) => e.event === 'preview:offer');
    expect(offerEmits).toHaveLength(1);

    await client.stop();
  });

  it('2. grace-period elapses → restartIce called, fresh offer emitted', async () => {
    const socket = makeSocket();
    const client = new LivePreviewClient({
      socket: socket as unknown as Socket,
    });
    const canvas = makeCanvas();

    await startSession(client, SCREEN_A, canvas);
    const rec = allPcs[0]!;
    rec.setIceState('connected');
    expect(client.getState()).toBe('live');

    // Trigger disconnect; grace timer is now armed.
    rec.setIceState('disconnected');
    expect(client.getState()).toBe('reconnecting');

    // Advance past the full grace window. This fires the timer callback
    // synchronously, which triggers `attemptIceRestart()`. The async parts
    // (`createOffer`, `setLocalDescription`) drain on the same tick because
    // they're already-resolved promises.
    await vi.advanceTimersByTimeAsync(RECONNECT_GRACE_MS);

    // Two `createOffer` calls now: the initial one + the restart.
    expect(rec.createOffer).toHaveBeenCalledTimes(2);
    const restartOpts = rec.createOffer.mock.calls[1]?.[0];
    expect(restartOpts?.iceRestart).toBe(true);

    // The fresh offer was emitted on the socket.
    const offerEmits = socket.__emits.filter((e) => e.event === 'preview:offer');
    expect(offerEmits).toHaveLength(2);
    const restartEmit = offerEmits[1]!;
    expect((restartEmit.payload as { screenId: string }).screenId).toBe(SCREEN_A);
    expect((restartEmit.payload as { sdp: string }).sdp).toContain('a=ice-restart');

    // State is still `'reconnecting'` until ICE flips back to `connected`.
    expect(client.getState()).toBe('reconnecting');

    await client.stop();
  });

  it('3. max-3-attempts → state transitions to "error" and session is stopped', async () => {
    const socket = makeSocket();
    const client = new LivePreviewClient({
      socket: socket as unknown as Socket,
    });
    const canvas = makeCanvas();

    const observed: string[] = [];
    client.onStateChange((s) => {
      observed.push(s);
    });

    await startSession(client, SCREEN_A, canvas);
    const rec = allPcs[0]!;
    rec.setIceState('connected');
    expect(client.getState()).toBe('live');

    // Attempt #1 — disconnect, advance past grace.
    rec.setIceState('disconnected');
    await vi.advanceTimersByTimeAsync(RECONNECT_GRACE_MS);
    // Restart fired; createOffer call count is now 2 (1 initial + 1 restart).
    expect(rec.createOffer).toHaveBeenCalledTimes(2);

    // Attempt #2.
    rec.setIceState('disconnected');
    await vi.advanceTimersByTimeAsync(RECONNECT_GRACE_MS);
    expect(rec.createOffer).toHaveBeenCalledTimes(3);

    // Attempt #3 — last allowed.
    rec.setIceState('disconnected');
    await vi.advanceTimersByTimeAsync(RECONNECT_GRACE_MS);
    expect(rec.createOffer).toHaveBeenCalledTimes(4);

    // Attempt #4 — exceeds the cap. Now the timer callback should refuse
    // to fire a fresh restart and instead transition to `'error'`.
    rec.setIceState('disconnected');
    await vi.advanceTimersByTimeAsync(RECONNECT_GRACE_MS);
    // No new createOffer beyond the third restart.
    expect(rec.createOffer).toHaveBeenCalledTimes(4);
    // Drain teardown microtasks so the close() call settles.
    await vi.advanceTimersByTimeAsync(0);

    expect(client.getState()).toBe('error');
    // Peer connection was closed during teardown.
    expect(rec.close).toHaveBeenCalled();
    // The state stream contains a transition into 'error' near the end.
    expect(observed).toContain('error');
    // We hit the documented cap exactly.
    expect(MAX_RECONNECT_ATTEMPTS).toBe(3);
  });

  it('4. "reconnecting" is reported distinctly per session for outer consumers', async () => {
    // Track A's eventual `Map<screenId, PeerSession>` refactor will add
    // `client.getPerScreenState()` and aggregate `'reconnecting'` to
    // `'connecting'` in `getState()`. Until that lands, the contract we can
    // verify here is per-peer: `'reconnecting'` is OBSERVABLE — it isn't
    // collapsed to anything else by the single-session `LivePreviewClient`.
    // When Track A merges, this case is upgraded to multi-peer aggregation.
    const socket = makeSocket();
    const clientA = new LivePreviewClient({
      socket: socket as unknown as Socket,
    });
    const clientB = new LivePreviewClient({
      socket: socket as unknown as Socket,
    });
    const canvasA = makeCanvas();
    const canvasB = makeCanvas();

    await startSession(clientA, SCREEN_A, canvasA);
    await startSession(clientB, SCREEN_B, canvasB);

    expect(allPcs).toHaveLength(2);
    const recA = allPcs[0]!;
    const recB = allPcs[1]!;

    recA.setIceState('connected');
    recB.setIceState('connected');
    expect(clientA.getState()).toBe('live');
    expect(clientB.getState()).toBe('live');

    // Trip A into reconnecting; B stays live.
    recA.setIceState('disconnected');
    expect(clientA.getState()).toBe('reconnecting');
    expect(clientB.getState()).toBe('live');

    // The 'reconnecting' state is observable — the union exposes it
    // distinctly from 'connecting' so consumers can render a
    // "Reconnecting…" affordance.
    const state: ReturnType<typeof clientA.getState> = clientA.getState();
    expect(state).toBe('reconnecting');
    // Type-level: the union must include 'reconnecting'. This assignment
    // would fail to compile if the union narrowed it out.
    const _typeCheck: 'idle' | 'connecting' | 'live' | 'disconnected' | 'reconnecting' | 'error' =
      state;
    expect(_typeCheck).toBe('reconnecting');

    await clientA.stop();
    await clientB.stop();
  });
});
