import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';

// Session 7.4 Track A — `PreviewRecorder.uploadTo` calls
// `uploadRecordingBlob` from `@/lib/recordings-api` when configured.
// Mock the entire module so we never hit the real XHR path under jsdom.
vi.mock('@/lib/recordings-api', () => ({
  uploadRecordingBlob: vi.fn(async (_url: string, _blob: Blob): Promise<void> => {
    // Default success — individual tests can `mockImplementationOnce`
    // to override.
  }),
}));

import {
  PreviewRecorder,
  type RecorderState,
} from '../preview-recorder';
import { uploadRecordingBlob } from '@/lib/recordings-api';

const mockedUploadRecordingBlob = uploadRecordingBlob as unknown as Mock;

/**
 * Session 7.2 Track A — local preview recording.
 *
 * Scope:
 *  - `start()` transitions through `recording` and notifies the
 *    `onStateChange` observer.
 *  - `stop()` collects accumulated chunks into a single Blob and
 *    fires the `onStop` callback.
 *  - Calling `start()` while already recording is idempotent (no
 *    second `MediaRecorder` is constructed).
 *  - MIME negotiation walks the candidate list in preference order.
 *
 * The harness mocks `MediaRecorder` and its static
 * `isTypeSupported` via `vi.stubGlobal`. We don't rely on jsdom's
 * (absent) `MediaRecorder` implementation.
 */

// ---- Mock MediaRecorder --------------------------------------------------

interface RecorderConstructorOptions {
  mimeType?: string;
}

let constructorCount = 0;
let lastMockRecorder: MockMediaRecorder | null = null;

class MockMediaRecorder {
  static _supported: Set<string> = new Set<string>();

  static isTypeSupported(mimeType: string): boolean {
    return MockMediaRecorder._supported.has(mimeType);
  }

  state: 'inactive' | 'recording' | 'paused' = 'inactive';
  ondataavailable:
    | ((event: { data: Blob }) => void)
    | null = null;
  onstop: (() => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  start: Mock<(...args: [number?]) => void>;
  stop: Mock<(...args: []) => void>;

  constructor(
    public stream: MediaStream,
    public options?: RecorderConstructorOptions,
  ) {
    constructorCount += 1;
    // Test hook: surface the latest constructed mock to module scope so
    // assertions can poke at it. Capturing `this` is the only way at
    // construction time.
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    lastMockRecorder = this;
    this.start = vi.fn((_timesliceMs?: number): void => {
      this.state = 'recording';
    });
    this.stop = vi.fn((): void => {
      this.state = 'inactive';
      // Defer onstop to a microtask so callers can observe the
      // pre-stop state synchronously, mirroring real browsers.
      queueMicrotask(() => {
        this.onstop?.();
      });
    });
  }

  // Test hook — surface a chunk to the recorder.
  emitData(blob: Blob): void {
    this.ondataavailable?.({ data: blob });
  }
}

// ---- Mock MediaStream ----------------------------------------------------

class MockMediaStreamTrack {
  kind = 'video';
  readyState: 'live' | 'ended' = 'live';
  stop(): void {
    this.readyState = 'ended';
  }
}

class MockMediaStream {
  private readonly tracks: MockMediaStreamTrack[];
  constructor() {
    this.tracks = [new MockMediaStreamTrack()];
  }
  getTracks(): MockMediaStreamTrack[] {
    return this.tracks.slice();
  }
}

// ---- Test bootstrap ------------------------------------------------------

function makeStream(): MediaStream {
  return new MockMediaStream() as unknown as MediaStream;
}

beforeEach(() => {
  constructorCount = 0;
  lastMockRecorder = null;
  MockMediaRecorder._supported = new Set<string>([
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ]);
  vi.stubGlobal('MediaRecorder', MockMediaRecorder);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---- Tests ---------------------------------------------------------------

describe('PreviewRecorder', () => {
  it('start() transitions state to recording and invokes onStateChange', () => {
    const transitions: RecorderState[] = [];
    const recorder = new PreviewRecorder({
      stream: makeStream(),
      onStop: vi.fn(),
      onStateChange: (s) => transitions.push(s),
    });

    expect(recorder.getState()).toBe('idle');

    recorder.start();

    expect(recorder.getState()).toBe('recording');
    expect(transitions).toEqual(['recording']);
    expect(constructorCount).toBe(1);
    expect(lastMockRecorder).not.toBeNull();
    expect(lastMockRecorder?.start).toHaveBeenCalledTimes(1);
    // start(timesliceMs) must request 1s chunks per the spec.
    expect(lastMockRecorder?.start).toHaveBeenCalledWith(1_000);
  });

  it('stop() collects chunks into a Blob and fires onStop', async () => {
    const stops: Blob[] = [];
    const transitions: RecorderState[] = [];
    const recorder = new PreviewRecorder({
      stream: makeStream(),
      onStop: (blob) => stops.push(blob),
      onStateChange: (s) => transitions.push(s),
    });

    recorder.start();
    expect(lastMockRecorder).not.toBeNull();
    const mock = lastMockRecorder;
    if (!mock) throw new Error('mock recorder missing');

    // Two chunks, total 7 bytes — the recorder should concatenate
    // them into one Blob.
    mock.emitData(new Blob(['abc'], { type: 'video/webm' }));
    mock.emitData(new Blob(['defg'], { type: 'video/webm' }));

    recorder.stop();
    expect(recorder.getState()).toBe('stopping');

    // Allow the queued microtask (onstop) to run.
    await Promise.resolve();
    await Promise.resolve();

    expect(stops).toHaveLength(1);
    const delivered = stops[0];
    if (!delivered) throw new Error('blob missing');
    expect(delivered.size).toBe(7);
    // The negotiated MIME (vp9 — first in candidate list) becomes
    // the blob type.
    expect(delivered.type).toBe('video/webm;codecs=vp9');
    expect(transitions).toEqual(['recording', 'stopping', 'idle']);
    expect(recorder.getState()).toBe('idle');
  });

  it('double-start is idempotent and does not construct a second MediaRecorder', () => {
    const recorder = new PreviewRecorder({
      stream: makeStream(),
      onStop: vi.fn(),
    });

    recorder.start();
    expect(constructorCount).toBe(1);
    const firstInstance = lastMockRecorder;

    recorder.start();
    recorder.start();

    expect(constructorCount).toBe(1);
    expect(lastMockRecorder).toBe(firstInstance);
    expect(recorder.getState()).toBe('recording');
  });

  it('MIME negotiation falls back through the candidate list', () => {
    // Round 1: only the generic `video/webm` is supported. The
    // recorder should pick it after VP9 / VP8 reject.
    MockMediaRecorder._supported = new Set<string>(['video/webm']);

    const r1 = new PreviewRecorder({
      stream: makeStream(),
      onStop: vi.fn(),
    });
    r1.start();
    expect(r1.getMimeType()).toBe('video/webm');
    expect(lastMockRecorder?.options?.mimeType).toBe('video/webm');

    // Round 2: only VP9 supported — recorder should prefer it as
    // the first candidate.
    MockMediaRecorder._supported = new Set<string>([
      'video/webm;codecs=vp9',
    ]);

    const r2 = new PreviewRecorder({
      stream: makeStream(),
      onStop: vi.fn(),
    });
    r2.start();
    expect(r2.getMimeType()).toBe('video/webm;codecs=vp9');
    expect(lastMockRecorder?.options?.mimeType).toBe(
      'video/webm;codecs=vp9',
    );
  });
});

describe('PreviewRecorder — uploadTo (Session 7.4 Track A)', () => {
  beforeEach(() => {
    mockedUploadRecordingBlob.mockReset();
    mockedUploadRecordingBlob.mockResolvedValue(undefined);
  });

  it('calls uploadRecordingBlob with the assembled blob + presigned URL', async () => {
    const onUploaded = vi.fn();
    const onError = vi.fn();
    const recorder = new PreviewRecorder({
      stream: makeStream(),
      onStop: vi.fn(),
      uploadTo: {
        url: 'https://s3.example.test/bucket/recordings/abc.webm?sig=xyz',
        onUploaded,
        onError,
      },
    });

    recorder.start();
    expect(lastMockRecorder).not.toBeNull();
    const mock = lastMockRecorder;
    if (!mock) throw new Error('mock recorder missing');

    mock.emitData(new Blob(['recorded-bytes'], { type: 'video/webm' }));
    recorder.stop();

    // Drain microtasks: the mock's `stop()` queues `onstop` as a
    // microtask, which then schedules the upload promise; another
    // tick lets `.then(onUploaded)` run.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(mockedUploadRecordingBlob).toHaveBeenCalledTimes(1);
    const [calledUrl, calledBlob, onProgress] =
      mockedUploadRecordingBlob.mock.calls[0] ?? [];
    expect(calledUrl).toBe(
      'https://s3.example.test/bucket/recordings/abc.webm?sig=xyz',
    );
    expect(calledBlob).toBeInstanceOf(Blob);
    expect((calledBlob as Blob).size).toBe('recorded-bytes'.length);
    // `onProgress` is forwarded only when `onUploadProgress` is set;
    // here it is omitted so the recorder passes `undefined` through.
    expect(onProgress).toBeUndefined();

    expect(onUploaded).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it('routes upload failures to uploadTo.onError as a real Error', async () => {
    mockedUploadRecordingBlob.mockRejectedValueOnce(
      new Error('S3 PUT failed: 403 Forbidden'),
    );

    const onUploaded = vi.fn();
    const onError = vi.fn();
    const recorder = new PreviewRecorder({
      stream: makeStream(),
      onStop: vi.fn(),
      uploadTo: {
        url: 'https://s3.example.test/bucket/recordings/def.webm?sig=xyz',
        onUploaded,
        onError,
      },
    });

    recorder.start();
    expect(lastMockRecorder).not.toBeNull();
    const mock = lastMockRecorder;
    if (!mock) throw new Error('mock recorder missing');

    mock.emitData(new Blob(['payload'], { type: 'video/webm' }));
    recorder.stop();

    // Drain microtasks for `onstop` + the upload-promise rejection
    // chain. Eight ticks is overkill but cheap and keeps the test
    // robust against minor scheduling tweaks in vitest / jsdom.
    for (let i = 0; i < 8; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await Promise.resolve();
    }

    expect(mockedUploadRecordingBlob).toHaveBeenCalledTimes(1);
    expect(onUploaded).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    const errArg = onError.mock.calls[0]?.[0];
    expect(errArg).toBeInstanceOf(Error);
    expect((errArg as Error).message).toBe('S3 PUT failed: 403 Forbidden');
  });
});
