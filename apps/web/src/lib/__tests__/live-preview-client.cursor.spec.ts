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
import { LivePreviewClient } from '../live-preview-client';

/**
 * Session 7.1 Track B — designer-side cursor / selection broadcast.
 *
 * Scope:
 *  - `sendCursor` coalesces synchronous bursts into a single broadcast
 *    on the next animation frame.
 *  - `sendSelection` is unthrottled — every call surfaces on the wire.
 *  - Both methods are no-ops while the client is `'idle'` (no pc yet).
 *
 * The harness mocks `RTCPeerConnection` with the bare-minimum surface
 * the client touches inside `start()` and exposes the synthetic data
 * channel via `lastDataChannel` so each test can inspect / drive `send`
 * directly. `requestAnimationFrame` is intercepted with a manual queue
 * we fire inside `flushRaf()` — vi.useFakeTimers() doesn't touch rAF on
 * jsdom, so a hand-rolled fake is the cleanest path.
 */

const SCREEN_ID = 'c0ffee00-1234-4abc-8def-1234567890ab';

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
  constructor(tracks: MockMediaStreamTrack[] = [new MockMediaStreamTrack()]) {
    this.tracks = tracks;
  }
  getTracks(): MockMediaStreamTrack[] {
    return this.tracks.slice();
  }
}

// ---- Data channel stub ---------------------------------------------------

class MockDataChannel {
  readyState: RTCDataChannelState = 'open';
  onopen: (() => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  send: Mock<(...args: [string]) => void> = vi.fn();
  close: Mock<(...args: []) => void> = vi.fn(() => {
    this.readyState = 'closed';
    this.onclose?.();
  });
}

let lastDataChannel: MockDataChannel | null = null;

// ---- RTCPeerConnection stub ---------------------------------------------

class MockPC {
  iceConnectionState: RTCIceConnectionState = 'new';
  connectionState: RTCPeerConnectionState = 'new';
  signalingState: RTCSignalingState = 'stable';
  onicecandidate: ((event: RTCPeerConnectionIceEvent) => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  ontrack: ((event: RTCTrackEvent) => void) | null = null;
  ondatachannel: ((event: RTCDataChannelEvent) => void) | null = null;

  addTrack: Mock = vi.fn(() => undefined);
  createOffer: Mock<(...args: []) => Promise<RTCSessionDescriptionInit>> = vi.fn(
    async (): Promise<RTCSessionDescriptionInit> => ({
      type: 'offer',
      sdp: 'v=0\r\no=- 1 1 IN IP4 0.0.0.0\r\ns=-\r\nm=video 9 RTP/SAVPF 100',
    }),
  );
  setLocalDescription: Mock = vi.fn(async () => undefined);
  setRemoteDescription: Mock = vi.fn(async () => undefined);
  addIceCandidate: Mock = vi.fn(async () => undefined);
  close: Mock = vi.fn(() => undefined);
  restartIce: Mock = vi.fn(() => undefined);

  createDataChannel: Mock<(...args: [string, RTCDataChannelInit?]) => MockDataChannel> = vi.fn(
    (_label: string, _init?: RTCDataChannelInit): MockDataChannel => {
      const ch = new MockDataChannel();
      lastDataChannel = ch;
      return ch;
    },
  );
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
    on(event, cb): FakeSocket {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(cb);
      return sock;
    },
    off(event, cb): FakeSocket {
      listeners.get(event)?.delete(cb);
      return sock;
    },
    emit(event, payload): void {
      emits.push({ event, payload });
    },
    __fire(event, payload): void {
      const set = listeners.get(event);
      if (!set) return;
      for (const cb of [...set]) cb(payload);
    },
    __emits: emits,
  };
  return sock;
}

// ---- Canvas stub: just enough for `captureStream(30)` -------------------

function makeCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 1920;
  canvas.height = 1080;
  // jsdom doesn't implement captureStream — stub it.
  (canvas as HTMLCanvasElement & {
    captureStream: (fps: number) => MediaStream;
  }).captureStream = ((_fps: number): MediaStream =>
    new MockMediaStream() as unknown as MediaStream);
  return canvas;
}

// ---- rAF queue -----------------------------------------------------------

let rafQueue: FrameRequestCallback[] = [];
let rafIdSeq = 0;

function installFakeRaf(): void {
  rafQueue = [];
  rafIdSeq = 0;
  vi.stubGlobal(
    'requestAnimationFrame',
    (cb: FrameRequestCallback): number => {
      rafIdSeq += 1;
      rafQueue.push(cb);
      return rafIdSeq;
    },
  );
  vi.stubGlobal('cancelAnimationFrame', (_id: number): void => {
    // The throttle never cancels mid-flight; we only need the symbol
    // to exist so teardown's defensive guard is satisfied.
  });
}

function flushRaf(): void {
  const queued = rafQueue;
  rafQueue = [];
  for (const cb of queued) {
    cb(performance.now());
  }
}

// ---- Lifecycle ----------------------------------------------------------

beforeEach(() => {
  lastDataChannel = null;
  vi.stubGlobal('RTCPeerConnection', MockPC);
  vi.stubGlobal('MediaStream', MockMediaStream);
  installFakeRaf();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rafQueue = [];
});

async function startClient(): Promise<{
  client: LivePreviewClient;
  socket: FakeSocket;
  canvas: HTMLCanvasElement;
}> {
  const socket = makeSocket();
  const client = new LivePreviewClient({
    socket: socket as unknown as Socket,
  });
  const canvas = makeCanvas();
  await client.start(SCREEN_ID, canvas);
  return { client, socket, canvas };
}

describe('LivePreviewClient — collab broadcast (Session 7.1 Track B)', () => {
  it('1. sendCursor coalesces multiple synchronous calls into one rAF-delivered broadcast', async () => {
    const { client } = await startClient();
    expect(lastDataChannel).not.toBeNull();
    const channel = lastDataChannel!;

    client.sendCursor(0.1, 0.1);
    client.sendCursor(0.2, 0.2);
    // Send is deferred to the next animation frame.
    expect(channel.send).not.toHaveBeenCalled();

    flushRaf();

    expect(channel.send).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(channel.send.mock.calls[0]![0]) as {
      kind: string;
      x: number;
      y: number;
    };
    // The flushed payload is the LATEST position, intermediates dropped.
    expect(payload).toMatchObject({ kind: 'cursor', x: 0.2, y: 0.2 });

    await client.stop();
  });

  it('2. sendSelection broadcasts immediately, once per call (no throttle)', async () => {
    const { client } = await startClient();
    const channel = lastDataChannel!;

    client.sendSelection(['e1'], [{ x: 0, y: 0, w: 0.5, h: 0.5 }]);
    client.sendSelection(['e1', 'e2'], [
      { x: 0, y: 0, w: 0.5, h: 0.5 },
      { x: 0.5, y: 0.5, w: 0.25, h: 0.25 },
    ]);

    expect(channel.send).toHaveBeenCalledTimes(2);
    const second = JSON.parse(channel.send.mock.calls[1]![0]) as {
      kind: string;
      elementIds: string[];
      bounds: Array<{ x: number; y: number; w: number; h: number }>;
    };
    expect(second.kind).toBe('selection');
    expect(second.elementIds).toEqual(['e1', 'e2']);
    expect(second.bounds).toHaveLength(2);

    await client.stop();
  });

  it('3. sendCursor / sendSelection are no-ops while idle (no start() yet)', () => {
    const socket = makeSocket();
    const client = new LivePreviewClient({
      socket: socket as unknown as Socket,
    });

    // Pre-start: the per-peer Map is empty, so sendCursor / sendSelection
    // iterate an empty set and never reach a `pc.createDataChannel` /
    // `dc.send` call. No throw, no socket emit, no rAF scheduled.
    expect(() => client.sendCursor(0, 0)).not.toThrow();
    expect(() => client.sendSelection([], [])).not.toThrow();
    expect(rafQueue).toHaveLength(0);
    expect(lastDataChannel).toBeNull();
    expect(socket.__emits.filter((e) => e.event === 'preview:offer')).toHaveLength(0);
  });
});
