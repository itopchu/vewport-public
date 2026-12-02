import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { Socket } from 'socket.io-client';
import { LivePreviewReceiver } from '../LivePreviewReceiver';

/**
 * Phase 7 / Track B — player-side live preview receiver tests.
 *
 * jsdom does not ship a `RTCPeerConnection` polyfill, and `MediaStream`
 * is missing too. We replace both globally with hand-rolled stubs that
 * record every method invocation so the assertions can compare exact
 * call sequences. The socket is a tiny `EventEmitter`-shaped stub —
 * just `on`, `off`, and `emit` — to mirror `socket.io-client`'s
 * surface area without dragging the real library into a unit test.
 */

const SCREEN_ID = '33333333-3333-4333-8333-333333333333';
const SESSION_ID = 'session-test-1';
const REMOTE_OFFER_SDP = 'v=0\r\no=- 1 1 IN IP4 0.0.0.0\r\ns=-\r\nm=video 9 RTP/SAVPF 100';
const LOCAL_ANSWER_SDP = 'v=0\r\no=- 2 2 IN IP4 0.0.0.0\r\ns=-\r\nm=video 9 RTP/SAVPF 100';

// ---- Track / Stream stubs ----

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

// ---- Peer connection stub ----

interface RecordedPc {
  setRemoteDescription: Mock<(...args: [RTCSessionDescriptionInit]) => Promise<undefined>>;
  setLocalDescription: Mock<(...args: [RTCSessionDescriptionInit]) => Promise<undefined>>;
  createAnswer: Mock<(...args: []) => Promise<RTCSessionDescriptionInit>>;
  addIceCandidate: Mock<(...args: [RTCIceCandidateInit]) => Promise<undefined>>;
  close: Mock<(...args: []) => undefined>;
  config: RTCConfiguration | undefined;
  fireTrack: (stream: MockMediaStream) => void;
  fireIceState: (state: RTCIceConnectionState) => void;
  // Track B — synthesize a `datachannel` event with the given mock
  // channel; mirrors how a real browser surfaces the designer's
  // `pc.createDataChannel('collab')` to the answerer.
  fireDataChannel: (channel: MockRTCDataChannel) => void;
}

let lastPc: RecordedPc | null = null;

// ---- Track B — RTCDataChannel stub ----

class MockRTCDataChannel {
  readyState: RTCDataChannelState = 'open';
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  send: Mock = vi.fn((_data: string): undefined => undefined);
  close: Mock = vi.fn((): undefined => {
    this.readyState = 'closed';
    this.onclose?.();
    return undefined;
  });

  /** Test helper: deliver a synthetic `MessageEvent` to `onmessage`. */
  fireMessage(data: string): void {
    if (!this.onmessage) return;
    const event = { data } as unknown as MessageEvent;
    this.onmessage(event);
  }
}

class MockRTCPeerConnection {
  iceConnectionState: RTCIceConnectionState = 'new';
  connectionState: RTCPeerConnectionState = 'new';
  onicecandidate: ((event: RTCPeerConnectionIceEvent) => void) | null = null;
  ontrack: ((event: RTCTrackEvent) => void) | null = null;
  ondatachannel: ((ev: RTCDataChannelEvent) => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  setRemoteDescription: Mock<(...args: [RTCSessionDescriptionInit]) => Promise<undefined>> = vi.fn(
    async (_desc: RTCSessionDescriptionInit) => undefined,
  );
  setLocalDescription: Mock<(...args: [RTCSessionDescriptionInit]) => Promise<undefined>> = vi.fn(
    async (_desc: RTCSessionDescriptionInit) => undefined,
  );
  createAnswer: Mock<(...args: []) => Promise<RTCSessionDescriptionInit>> = vi.fn(
    async (): Promise<RTCSessionDescriptionInit> => ({
      type: 'answer',
      sdp: LOCAL_ANSWER_SDP,
    }),
  );
  addIceCandidate: Mock<(...args: [RTCIceCandidateInit]) => Promise<undefined>> = vi.fn(
    async (_init: RTCIceCandidateInit) => undefined,
  );
  close: Mock<(...args: []) => undefined> = vi.fn(() => undefined);
  config: RTCConfiguration | undefined;

  constructor(config?: RTCConfiguration) {
    this.config = config;
    lastPc = {
      setRemoteDescription: this.setRemoteDescription,
      setLocalDescription: this.setLocalDescription,
      createAnswer: this.createAnswer,
      addIceCandidate: this.addIceCandidate,
      close: this.close,
      config,
      fireTrack: (stream: MockMediaStream) => {
        const track = stream.getTracks()[0];
        const event = {
          streams: [stream],
          track,
        } as unknown as RTCTrackEvent;
        this.ontrack?.(event);
      },
      fireIceState: (state: RTCIceConnectionState) => {
        this.iceConnectionState = state;
        this.oniceconnectionstatechange?.();
      },
      fireDataChannel: (channel: MockRTCDataChannel) => {
        const event = { channel } as unknown as RTCDataChannelEvent;
        this.ondatachannel?.(event);
      },
    };
  }
}

// ---- Socket stub ----

type Listener = (payload: unknown) => void;

interface FakeSocket {
  on(event: string, cb: Listener): FakeSocket;
  off(event: string, cb: Listener): FakeSocket;
  emit(event: string, payload: unknown): void;
  // Test-side helpers:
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

beforeEach(() => {
  lastPc = null;
  vi.stubGlobal('RTCPeerConnection', MockRTCPeerConnection);
  vi.stubGlobal('MediaStream', MockMediaStream);
  // jsdom does not implement HTMLMediaElement.play(); the receiver calls
  // it unconditionally after attaching a stream. Stub it so the code
  // under test can run without spurious "Not implemented" warnings.
  // eslint-disable-next-line @typescript-eslint/unbound-method
  HTMLMediaElement.prototype.play = function play(): Promise<void> {
    return Promise.resolve();
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  // Strip any DOM nodes the receiver appended.
  while (document.body.firstChild) {
    document.body.removeChild(document.body.firstChild);
  }
});

/**
 * Helper: wait for any queued microtasks/macrotasks to run. The receiver's
 * offer handler awaits `setRemoteDescription` → `createAnswer` →
 * `setLocalDescription` before emitting; flushing the microtask queue
 * a few times catches all of these without leaning on real timers.
 */
async function flush(): Promise<void> {
  // The offer handler chains four awaits (setRemote → createAnswer →
  // setLocal → emit). Each `await` on a resolved promise consumes one
  // microtask, so we need at least four turns; we run a few more to be
  // resilient against future awaits being added.
  for (let i = 0; i < 16; i += 1) {
    await Promise.resolve();
  }
}

describe('LivePreviewReceiver', () => {
  it('1. on offer arrives → setRemoteDescription + createAnswer + emit preview:answer', async () => {
    const socket = makeSocket();
    const mount = document.body;
    const receiver = new LivePreviewReceiver({
      socket: socket as unknown as Socket,
      mountTo: mount,
    });

    socket.__fire('preview:offer-from-server', {
      screenId: SCREEN_ID,
      sdp: REMOTE_OFFER_SDP,
      sessionId: SESSION_ID,
    });

    await flush();

    expect(lastPc).not.toBeNull();
    const pc = lastPc!;
    expect(pc.setRemoteDescription).toHaveBeenCalledTimes(1);
    expect(pc.setRemoteDescription.mock.calls[0]![0]).toMatchObject({
      type: 'offer',
      sdp: REMOTE_OFFER_SDP,
    });
    expect(pc.createAnswer).toHaveBeenCalledTimes(1);
    expect(pc.setLocalDescription).toHaveBeenCalledTimes(1);

    const answers = socket.__emits.filter((e) => e.event === 'preview:answer');
    expect(answers).toHaveLength(1);
    expect(answers[0]!.payload).toMatchObject({
      screenId: SCREEN_ID,
      sdp: LOCAL_ANSWER_SDP,
    });

    receiver.destroy();
  });

  it('2. ontrack attaches a <video> element wired to the incoming MediaStream', async () => {
    const socket = makeSocket();
    const receiver = new LivePreviewReceiver({
      socket: socket as unknown as Socket,
      mountTo: document.body,
    });
    socket.__fire('preview:offer-from-server', {
      screenId: SCREEN_ID,
      sdp: REMOTE_OFFER_SDP,
      sessionId: SESSION_ID,
    });
    await flush();
    expect(lastPc).not.toBeNull();

    // Simulate the remote track arrival.
    const stream = new MockMediaStream([new MockMediaStreamTrack()]);
    lastPc!.fireTrack(stream);

    const videos = document.body.querySelectorAll('video');
    expect(videos).toHaveLength(1);
    const video = videos[0]!;
    expect(video.autoplay).toBe(true);
    expect((video as HTMLVideoElement & { srcObject: unknown }).srcObject).toBe(stream);
    // The 'LIVE PREVIEW' badge sits next to the video.
    const overlays = Array.from(document.body.querySelectorAll('div')).filter(
      (el) => el.textContent === 'LIVE PREVIEW',
    );
    expect(overlays).toHaveLength(1);

    receiver.destroy();
  });

  it('3. ICE state transitions to failed → tears down (video removed, state ended)', async () => {
    // Pre-Track-C this test exercised `'disconnected'` as the immediate
    // teardown trigger. Track C added a 5s grace period before tearing
    // down on `'disconnected'`, but `'failed'` and `'closed'` are still
    // hard failures that bypass the grace and tear down at once. We
    // re-target this test at `'failed'` to preserve its original intent
    // (verify the receiver tears down on a fatal ICE state); the grace
    // path is covered by the new Track C tests below.
    const socket = makeSocket();
    const receiver = new LivePreviewReceiver({
      socket: socket as unknown as Socket,
      mountTo: document.body,
    });
    const states: string[] = [];
    receiver.onStateChange((s) => {
      states.push(s);
    });
    socket.__fire('preview:offer-from-server', {
      screenId: SCREEN_ID,
      sdp: REMOTE_OFFER_SDP,
      sessionId: SESSION_ID,
    });
    await flush();
    // Get the video element on screen first via a track event.
    lastPc!.fireTrack(new MockMediaStream([new MockMediaStreamTrack()]));
    expect(document.body.querySelectorAll('video')).toHaveLength(1);

    // Move ICE → connected → failed.
    lastPc!.fireIceState('connected');
    expect(receiver.getState()).toBe('live');
    lastPc!.fireIceState('failed');

    expect(receiver.getState()).toBe('ended');
    expect(document.body.querySelectorAll('video')).toHaveLength(0);
    expect(lastPc!.close).toHaveBeenCalledTimes(1);
    expect(states).toContain('receiving');
    expect(states).toContain('live');
    expect(states[states.length - 1]).toBe('ended');

    receiver.destroy();
  });
});

describe('LivePreviewReceiver — reconnect grace (Session 7.1 Track C)', () => {
  it('4. shows "Reconnecting…" badge during grace; clears on natural recovery', async () => {
    vi.useFakeTimers();
    try {
      const socket = makeSocket();
      const receiver = new LivePreviewReceiver({
        socket: socket as unknown as Socket,
        mountTo: document.body,
      });

      socket.__fire('preview:offer-from-server', {
        screenId: SCREEN_ID,
        sdp: REMOTE_OFFER_SDP,
        sessionId: SESSION_ID,
      });
      // Drain the offer-handler microtask chain. With fake timers active
      // we need `advanceTimersByTimeAsync(0)` to flush microtasks too.
      await vi.advanceTimersByTimeAsync(0);

      lastPc!.fireTrack(new MockMediaStream([new MockMediaStreamTrack()]));
      lastPc!.fireIceState('connected');
      expect(receiver.getState()).toBe('live');
      expect(document.body.querySelectorAll('video')).toHaveLength(1);

      // Synthesize a transient blip.
      lastPc!.fireIceState('disconnected');

      // Reconnecting badge appears.
      const reconnectBadges = Array.from(
        document.body.querySelectorAll('div'),
      ).filter((el) => el.textContent === 'Reconnecting…');
      expect(reconnectBadges).toHaveLength(1);
      // Video element MUST still be on screen — no teardown happened yet.
      expect(document.body.querySelectorAll('video')).toHaveLength(1);
      // State stays at 'live' from the receiver's perspective; the receiver
      // doesn't add a 'reconnecting' arm to its public state machine — the
      // grace is an internal affordance only.
      expect(receiver.getState()).toBe('live');

      // Advance well within the grace window.
      await vi.advanceTimersByTimeAsync(2_000);
      // Still showing.
      expect(
        Array.from(document.body.querySelectorAll('div')).filter(
          (el) => el.textContent === 'Reconnecting…',
        ),
      ).toHaveLength(1);

      // Connection recovers naturally.
      lastPc!.fireIceState('connected');

      // Badge is gone; video stays.
      expect(
        Array.from(document.body.querySelectorAll('div')).filter(
          (el) => el.textContent === 'Reconnecting…',
        ),
      ).toHaveLength(0);
      expect(document.body.querySelectorAll('video')).toHaveLength(1);
      expect(receiver.getState()).toBe('live');

      // Advance past the original deadline to prove the timer was cancelled
      // — no late teardown should fire.
      await vi.advanceTimersByTimeAsync(5_000);
      expect(document.body.querySelectorAll('video')).toHaveLength(1);
      expect(receiver.getState()).toBe('live');

      receiver.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('5. tears down only after grace expires', async () => {
    vi.useFakeTimers();
    try {
      const socket = makeSocket();
      const receiver = new LivePreviewReceiver({
        socket: socket as unknown as Socket,
        mountTo: document.body,
      });

      socket.__fire('preview:offer-from-server', {
        screenId: SCREEN_ID,
        sdp: REMOTE_OFFER_SDP,
        sessionId: SESSION_ID,
      });
      await vi.advanceTimersByTimeAsync(0);

      lastPc!.fireTrack(new MockMediaStream([new MockMediaStreamTrack()]));
      lastPc!.fireIceState('connected');
      expect(receiver.getState()).toBe('live');
      expect(document.body.querySelectorAll('video')).toHaveLength(1);

      // Synthesize disconnected — grace begins.
      lastPc!.fireIceState('disconnected');
      // Video still present — no teardown yet.
      expect(document.body.querySelectorAll('video')).toHaveLength(1);
      expect(
        Array.from(document.body.querySelectorAll('div')).filter(
          (el) => el.textContent === 'Reconnecting…',
        ),
      ).toHaveLength(1);

      // Advance the FULL grace window (5s).
      await vi.advanceTimersByTimeAsync(5_000);

      // Now teardown has fired: video is gone, state is 'ended', badge cleared.
      expect(document.body.querySelectorAll('video')).toHaveLength(0);
      expect(receiver.getState()).toBe('ended');
      expect(
        Array.from(document.body.querySelectorAll('div')).filter(
          (el) => el.textContent === 'Reconnecting…',
        ),
      ).toHaveLength(0);
      expect(lastPc!.close).toHaveBeenCalledTimes(1);

      receiver.destroy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('LivePreviewReceiver — collab data channel (Session 7.1 Track B)', () => {
  /**
   * Helper: bring a receiver up through the offer / answer dance and
   * return the synthetic `RTCPeerConnection` it constructed.
   */
  async function negotiate(): Promise<{
    socket: FakeSocket;
    receiver: LivePreviewReceiver;
  }> {
    const socket = makeSocket();
    const receiver = new LivePreviewReceiver({
      socket: socket as unknown as Socket,
      mountTo: document.body,
    });
    socket.__fire('preview:offer-from-server', {
      screenId: SCREEN_ID,
      sdp: REMOTE_OFFER_SDP,
      sessionId: SESSION_ID,
    });
    await flush();
    return { socket, receiver };
  }

  it('6. ondatachannel fires → receiver wires onmessage on the channel', async () => {
    const { receiver } = await negotiate();
    expect(lastPc).not.toBeNull();
    const channel = new MockRTCDataChannel();
    expect(channel.onmessage).toBeNull();

    lastPc!.fireDataChannel(channel);

    expect(channel.onmessage).toBeTypeOf('function');
    expect(channel.onclose).toBeTypeOf('function');

    receiver.destroy();
  });

  it('7. cursor message renders an SVG dot in the collab overlay', async () => {
    const { receiver } = await negotiate();
    const channel = new MockRTCDataChannel();
    lastPc!.fireDataChannel(channel);

    channel.fireMessage(JSON.stringify({ kind: 'cursor', x: 0.5, y: 0.5 }));

    const overlays = document.body.querySelectorAll(
      '[data-testid="live-preview-collab-overlay"]',
    );
    expect(overlays).toHaveLength(1);
    const overlay = overlays[0]!;
    expect(getComputedStyle(overlay as HTMLElement).pointerEvents).toBe('none');
    const circles = overlay.querySelectorAll('circle');
    expect(circles).toHaveLength(1);
    // The cursor dot uses the brand blue (#265fe0) from the spec.
    expect(circles[0]!.getAttribute('fill')).toBe('rgba(38,95,224,0.85)');

    receiver.destroy();
  });

  it('8. selection message renders one rect per bound entry', async () => {
    const { receiver } = await negotiate();
    const channel = new MockRTCDataChannel();
    lastPc!.fireDataChannel(channel);

    channel.fireMessage(
      JSON.stringify({
        kind: 'selection',
        elementIds: ['a', 'b'],
        bounds: [
          { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
          { x: 0.5, y: 0.5, w: 0.3, h: 0.3 },
        ],
      }),
    );

    const overlay = document.body.querySelector(
      '[data-testid="live-preview-collab-overlay"]',
    );
    expect(overlay).not.toBeNull();
    const rects = overlay!.querySelectorAll('div');
    expect(rects).toHaveLength(2);

    // Sending an empty selection clears the rects.
    channel.fireMessage(
      JSON.stringify({ kind: 'selection', elementIds: [], bounds: [] }),
    );
    const overlayAfter = document.body.querySelector(
      '[data-testid="live-preview-collab-overlay"]',
    );
    expect(overlayAfter!.querySelectorAll('div')).toHaveLength(0);

    receiver.destroy();
  });

  it('9. malformed messages are dropped without throwing or mutating overlay state', async () => {
    const { receiver } = await negotiate();
    const channel = new MockRTCDataChannel();
    lastPc!.fireDataChannel(channel);

    // Establish a known overlay state — one cursor on screen.
    channel.fireMessage(JSON.stringify({ kind: 'cursor', x: 0.25, y: 0.75 }));
    const overlayBefore = document.body.querySelector(
      '[data-testid="live-preview-collab-overlay"]',
    );
    expect(overlayBefore).not.toBeNull();
    const circlesBefore = overlayBefore!.querySelectorAll('circle').length;
    const rectsBefore = overlayBefore!.querySelectorAll('div').length;

    // Garbage JSON.
    expect(() => channel.fireMessage('{not valid')).not.toThrow();
    // Valid JSON but unknown discriminator.
    expect(() =>
      channel.fireMessage(JSON.stringify({ kind: 'unknown' })),
    ).not.toThrow();
    // Valid JSON, valid discriminator, malformed payload (cursor with
    // non-numeric coords).
    expect(() =>
      channel.fireMessage(JSON.stringify({ kind: 'cursor', x: 'oops', y: 0 })),
    ).not.toThrow();

    const overlayAfter = document.body.querySelector(
      '[data-testid="live-preview-collab-overlay"]',
    );
    expect(overlayAfter!.querySelectorAll('circle').length).toBe(circlesBefore);
    expect(overlayAfter!.querySelectorAll('div').length).toBe(rectsBefore);

    receiver.destroy();
  });
});
