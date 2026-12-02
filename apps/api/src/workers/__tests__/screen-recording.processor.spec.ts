import 'reflect-metadata';
import { promises as fs } from 'fs';
import type { Job } from 'bullmq';
import type { ConfigService } from '@nestjs/config';
import type { PreviewRecording as PreviewRecordingDto } from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import type { MediaStorage } from '../storage/media-storage.interface';
import type { PreviewRecordingsService } from '../../modules/preview-recordings/preview-recordings.service';
import type { ScreenRecordingJobData } from '../screen-recording.constants';

// ─── puppeteer-core mock ─────────────────────────────────────────────
// A headless render in a unit test would need a real browser; instead we
// mock puppeteer so `launch()` yields a page + CDP session that emits a
// few screencast frames synchronously, then resolves. Installed BEFORE
// the processor is imported so the worker binds the mock at load time.
const cdpHandlers: Record<string, (payload: unknown) => void> = {};
const launchMock = jest.fn();
jest.mock('puppeteer-core', () => ({
  __esModule: true,
  default: {
    launch: (...args: unknown[]): unknown => launchMock(...args),
  },
}));

// ─── fluent-ffmpeg mock ──────────────────────────────────────────────
// The builder's `save()` writes a non-empty placeholder file then fires
// `end`, standing in for a real encode. We assert the worker uploads
// THOSE bytes + finalizes; the real encode is proven by the smoke test.
jest.mock('fluent-ffmpeg', () => {
  interface Builder {
    inputFormat: (...a: unknown[]) => Builder;
    inputOptions: (...a: unknown[]) => Builder;
    videoCodec: (...a: unknown[]) => Builder;
    outputOptions: (...a: unknown[]) => Builder;
    format: (...a: unknown[]) => Builder;
    on: (evt: string, cb: (...a: unknown[]) => void) => Builder;
    save: (outPath: string) => Builder;
  }
  const factory = jest.fn((_source: unknown) => {
    const ends: Array<() => void> = [];
    const builder: Builder = {
      inputFormat: jest.fn(() => builder),
      inputOptions: jest.fn(() => builder),
      videoCodec: jest.fn(() => builder),
      outputOptions: jest.fn(() => builder),
      format: jest.fn(() => builder),
      on: jest.fn((evt: string, cb: (...a: unknown[]) => void) => {
        if (evt === 'end') ends.push(cb as () => void);
        return builder;
      }),
      save: jest.fn((outPath: string) => {
        // Materialise a non-empty webm so the worker's stat()/readFile()
        // see real bytes, then fire `end` on the next tick.
        // eslint-disable-next-line @typescript-eslint/no-floating-promises
        fs.writeFile(outPath, Buffer.from('webm-bytes')).then(() => {
          for (const cb of ends) cb();
        });
        return builder;
      }),
    };
    return builder;
  });
  return { __esModule: true, default: factory };
});

// Import AFTER the mocks are registered.
// eslint-disable-next-line @typescript-eslint/no-var-requires
import { ScreenRecordingProcessor } from '../screen-recording.processor';

function makeConfig(
  overrides: Record<string, unknown> = {},
): ConfigService<EnvConfig, true> {
  const values: Record<string, unknown> = {
    RECORDER_CHROMIUM_PATH: '/usr/bin/chromium',
    RECORDER_FRAMERATE: 10,
    ...overrides,
  };
  return {
    get: (key: string): unknown => values[key],
  } as unknown as ConfigService<EnvConfig, true>;
}

function makeJob(
  data: Partial<ScreenRecordingJobData> = {},
): Job<ScreenRecordingJobData> {
  return {
    id: 'job-1',
    data: {
      recordingId: 'rec-1',
      orgId: 'org-1',
      screenId: 'screen-1',
      durationMs: 100,
      recorderToken: 'recv1.payload.sig',
      playerUrl: 'http://player:4402/lobby-1-GGMP?recorderToken=recv1.payload.sig',
      width: 640,
      height: 360,
      ...data,
    },
  } as unknown as Job<ScreenRecordingJobData>;
}

function installBrowserMock(): void {
  const cdpSession = {
    on: jest.fn((evt: string, cb: (payload: unknown) => void) => {
      cdpHandlers[evt] = cb;
    }),
    send: jest.fn((method: string) => {
      if (method === 'Page.startScreencast') {
        // Emit two frames after the cast starts so the worker writes data.
        const frame = cdpHandlers['Page.screencastFrame'];
        if (frame) {
          frame({ data: Buffer.from('jpeg-a').toString('base64'), sessionId: 1 });
          frame({ data: Buffer.from('jpeg-b').toString('base64'), sessionId: 2 });
        }
      }
      return Promise.resolve();
    }),
    detach: jest.fn(() => Promise.resolve()),
  };
  const page = {
    setViewport: jest.fn(() => Promise.resolve()),
    evaluateOnNewDocument: jest.fn(() => Promise.resolve()),
    goto: jest.fn(() => Promise.resolve()),
    createCDPSession: jest.fn(() => Promise.resolve(cdpSession)),
    // Diagnostics listeners (console / requestfailed) — no-op in tests.
    on: jest.fn(),
  };
  launchMock.mockResolvedValue({
    newPage: jest.fn(() => Promise.resolve(page)),
    close: jest.fn(() => Promise.resolve()),
  });
}

// Loose mock shapes — typed structurally (not `jest.Mocked<…>`) so the
// `jest.fn()` implementations don't have to reproduce every parameter of the
// real method signature. The processor is constructed with `as unknown as`
// casts to the concrete deps, which is the established pattern for these
// worker specs.
interface StorageMock {
  putObject: jest.Mock;
}
interface RecordingsMock {
  findById: jest.Mock;
  finalize: jest.Mock;
  markFailed: jest.Mock;
}

describe('ScreenRecordingProcessor', () => {
  let storage: StorageMock;
  let recordings: RecordingsMock;

  const readyRow = (
    storageKey: string | null,
  ): PreviewRecordingDto =>
    ({
      id: 'rec-1',
      organizationId: 'org-1',
      storageKey,
      status: 'pending',
    }) as unknown as PreviewRecordingDto;

  beforeEach(() => {
    jest.clearAllMocks();
    for (const k of Object.keys(cdpHandlers)) delete cdpHandlers[k];
    installBrowserMock();
    storage = {
      putObject: jest.fn(() =>
        Promise.resolve({ url: 'u', storageKey: 'k' }),
      ),
    };
    recordings = {
      findById: jest.fn(() =>
        Promise.resolve(readyRow('recordings/org-1/rec-1.webm')),
      ),
      finalize: jest.fn(() => Promise.resolve(readyRow('k'))),
      markFailed: jest.fn(() => Promise.resolve()),
    };
  });

  function build(config = makeConfig()): ScreenRecordingProcessor {
    return new ScreenRecordingProcessor(
      config,
      storage as unknown as MediaStorage,
      recordings as unknown as PreviewRecordingsService,
    );
  }

  it('captures, uploads the webm to the reserved key, and finalizes', async () => {
    const proc = build();
    const result = await proc.process(makeJob());

    expect(result).toEqual({ recorded: true });
    expect(storage.putObject).toHaveBeenCalledWith(
      'recordings/org-1/rec-1.webm',
      expect.any(Buffer),
      'video/webm',
      expect.any(Number),
    );
    expect(recordings.finalize).toHaveBeenCalledWith('org-1', 'rec-1', {
      durationMs: 100,
      sizeBytes: expect.any(Number),
      mimeType: 'video/webm',
    });
    expect(recordings.markFailed).not.toHaveBeenCalled();
  });

  it('seeds the recorder token into the player localStorage key from the URL slug', async () => {
    const proc = build();
    await proc.process(makeJob());
    const launched = await launchMock.mock.results[0].value;
    const page = await launched.newPage.mock.results[0].value;
    const seedCall = page.evaluateOnNewDocument.mock.calls[0];
    // (fn, tokenKey, token) — the key must be the URL-scoped player bucket.
    expect(seedCall[1]).toBe('vewport.player.lobby-1-GGMP.token');
    expect(seedCall[2]).toBe('recv1.payload.sig');
  });

  it('marks the recording failed (no upload) when the row has no storage key', async () => {
    recordings.findById.mockResolvedValueOnce(readyRow(null));
    const proc = build();
    const result = await proc.process(makeJob());

    expect(result).toEqual({ recorded: false, reason: 'no-storage-key' });
    expect(storage.putObject).not.toHaveBeenCalled();
    expect(recordings.finalize).not.toHaveBeenCalled();
    expect(recordings.markFailed).toHaveBeenCalledWith(
      'org-1',
      'rec-1',
      expect.stringContaining('storage key'),
    );
  });

  it('marks failed + re-throws when Chromium fails to launch', async () => {
    launchMock.mockRejectedValueOnce(new Error('connection refused'));
    const proc = build();
    await expect(proc.process(makeJob())).rejects.toThrow('connection refused');
    expect(recordings.markFailed).toHaveBeenCalledWith(
      'org-1',
      'rec-1',
      'connection refused',
    );
    expect(recordings.finalize).not.toHaveBeenCalled();
  });

  it('does NOT re-throw when the browser binary is missing (graceful dev no-op)', async () => {
    launchMock.mockRejectedValueOnce(
      new Error('Could not find Chrome (executablePath)'),
    );
    const proc = build();
    const result = await proc.process(makeJob());
    expect(result).toEqual({ recorded: false, reason: 'binary-missing' });
    expect(recordings.markFailed).toHaveBeenCalled();
  });
});
