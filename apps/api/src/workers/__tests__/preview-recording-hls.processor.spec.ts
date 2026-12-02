import 'reflect-metadata';
import { promises as fs } from 'fs';
import * as fsSync from 'fs';
import path, { join } from 'path';
import type { Job } from 'bullmq';
import { NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';

// ─── fluent-ffmpeg mock ──────────────────────────────────────────────
// Installed BEFORE the processor is imported so the worker resolves
// the mocked builder at module-load time. Pattern mirrors the
// `media.processor.video-ladder.spec.ts` harness: a fluent builder
// whose `save()` materialises ffmpeg's expected outputs (one
// `playlist.m3u8` + N `segment-NNNNN.ts` files) on disk synchronously
// before firing `end`. `ffprobe` returns a configurable probe stub.
jest.mock('fluent-ffmpeg', () => {
  interface Listeners {
    end?: Array<() => void>;
    error?: Array<(err: Error) => void>;
  }

  const state: {
    probeResult: {
      streams: Array<{
        codec_type: 'video' | 'audio';
        width?: number;
        height?: number;
        duration?: number;
        codec_name?: string;
      }>;
      format: { duration: number };
    };
    failRungs: boolean;
    segmentCount: number;
    failProbe: boolean;
  } = {
    probeResult: {
      streams: [
        { codec_type: 'video', width: 1920, height: 1080, codec_name: 'h264' },
        { codec_type: 'audio' },
      ],
      format: { duration: 30 },
    },
    failRungs: false,
    segmentCount: 3,
    failProbe: false,
  };

  interface Builder {
    videoCodec: (...args: unknown[]) => Builder;
    audioCodec: (...args: unknown[]) => Builder;
    audioBitrate: (...args: unknown[]) => Builder;
    videoFilter: (...args: unknown[]) => Builder;
    addOptions: (...args: unknown[]) => Builder;
    noAudio: (...args: unknown[]) => Builder;
    on: (evt: string, cb: (...args: unknown[]) => void) => Builder;
    save: (outPath: string) => Builder;
  }

  const factory = jest.fn((sourcePath: string) => {
    const listeners: Listeners = {};
    const builder: Builder = {
      videoCodec: jest.fn((..._args: unknown[]) => builder),
      audioCodec: jest.fn((..._args: unknown[]) => builder),
      audioBitrate: jest.fn((..._args: unknown[]) => builder),
      videoFilter: jest.fn((..._args: unknown[]) => builder),
      addOptions: jest.fn((..._args: unknown[]) => builder),
      noAudio: jest.fn((..._args: unknown[]) => builder),
      on: jest.fn((evt: string, cb: (...args: unknown[]) => void) => {
        if (evt === 'end') (listeners.end ??= []).push(cb as () => void);
        else if (evt === 'error')
          (listeners.error ??= []).push(cb as (e: Error) => void);
        return builder;
      }),
      save: jest.fn((outPath: string) => {
        setImmediate(() => {
          if (state.failRungs) {
            (listeners.error ?? []).forEach((cb) =>
              cb(new Error('ffmpeg exited non-zero')),
            );
            return;
          }
          try {
            const dir = path.dirname(outPath);
            fsSync.mkdirSync(dir, { recursive: true });
            fsSync.writeFileSync(
              outPath,
              '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n' +
                '#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-ENDLIST\n',
            );
            for (let i = 0; i < state.segmentCount; i++) {
              const name =
                'segment-' + String(i).padStart(5, '0') + '.ts';
              fsSync.writeFileSync(
                path.join(dir, name),
                Buffer.from([0x47, 0x40, 0x00, 0x10]),
              );
            }
          } catch {
            /* swallow — assertion will fail if it matters */
          }
          (listeners.end ?? []).forEach((cb) => cb());
        });
        return builder;
      }),
    };
    void sourcePath;
    return builder;
  });

  (factory as unknown as {
    ffprobe: (
      p: string,
      cb: (err: Error | null, data: unknown) => void,
    ) => void;
  }).ffprobe = (
    _path: string,
    cb: (err: Error | null, data: unknown) => void,
  ) => {
    if (state.failProbe) {
      cb(new Error('ffprobe exited non-zero'), null);
      return;
    }
    cb(null, state.probeResult);
  };

  (factory as unknown as { __state: typeof state }).__state = state;
  return factory;
});

// Import AFTER the mock is registered.
import ffmpeg from 'fluent-ffmpeg';
import { PreviewRecording } from '../../modules/preview-recordings/entities/preview-recording.entity';
import {
  PreviewRecordingHlsProcessor,
  buildMasterManifest,
} from '../preview-recording-hls.processor';
import type { PreviewRecordingHlsJobData } from '../preview-recording-hls.constants';
import type {
  MediaStorage,
  MediaStoragePutResult,
} from '../storage/media-storage.interface';

const ffmpegState = (ffmpeg as unknown as {
  __state: {
    probeResult: {
      streams: Array<{
        codec_type: 'video' | 'audio';
        width?: number;
        height?: number;
        duration?: number;
        codec_name?: string;
      }>;
      format: { duration: number };
    };
    failRungs: boolean;
    segmentCount: number;
    failProbe: boolean;
  };
}).__state;

interface RepoUpdate {
  where: { id: string; organizationId: string };
  patch: Partial<PreviewRecording>;
}

function makeRow(
  overrides: Partial<PreviewRecording> = {},
): PreviewRecording {
  const base: PreviewRecording = {
    id: 'rec-1',
    organizationId: 'org-1',
    designerUserId: 'user-1',
    name: 'Test recording',
    targetScreenIds: [],
    startedAt: new Date('2026-04-25T14:30:00.000Z'),
    endedAt: new Date('2026-04-25T14:31:00.000Z'),
    durationMs: 60_000,
    sizeBytes: 1024,
    mimeType: 'video/webm',
    storageKey: 'recordings/org-1/rec-1.webm',
    source: 'designer_preview',
    screenId: null,
    thumbnailStorageKey: null,
    hlsManifestKey: null,
    transcodeStatus: null,
    status: 'ready',
    createdAt: new Date(),
    updatedAt: new Date(),
    organization: undefined as unknown as PreviewRecording['organization'],
  };
  return Object.assign(base, overrides);
}

function makeRepo(seed: PreviewRecording | null): {
  repo: Repository<PreviewRecording>;
  updates: RepoUpdate[];
  row: PreviewRecording | null;
} {
  const updates: RepoUpdate[] = [];
  const repo = {
    async findOne(args: {
      where: { id: string; organizationId: string };
    }): Promise<PreviewRecording | null> {
      if (
        seed !== null &&
        args.where.id === seed.id &&
        args.where.organizationId === seed.organizationId
      ) {
        return seed;
      }
      return null;
    },
    async update(
      where: { id: string; organizationId: string },
      patch: Partial<PreviewRecording>,
    ): Promise<{ affected: number }> {
      updates.push({ where, patch });
      if (seed !== null) Object.assign(seed, patch);
      return { affected: 1 };
    },
  } as unknown as Repository<PreviewRecording>;
  return { repo, updates, row: seed };
}

interface StorageSpy {
  storage: MediaStorage;
  puts: Array<{ key: string; contentType: string }>;
  streamPuts: Array<{ key: string; contentType: string; bodyType: string }>;
  forceGetFailure: { value: boolean };
}

function makeStorage(): StorageSpy {
  const puts: StorageSpy['puts'] = [];
  const streamPuts: StorageSpy['streamPuts'] = [];
  const forceGetFailure = { value: false };
  // A small fake "webm" buffer — the ffmpeg mock writes its own
  // outputs regardless of what comes back from getObject.
  const fakeWebm = Buffer.from([
    0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81,
  ]);
  const storage: MediaStorage = {
    async putObject(
      key: string,
      _body: Buffer | NodeJS.ReadableStream,
      contentType: string,
    ): Promise<MediaStoragePutResult> {
      puts.push({ key, contentType });
      return { url: 'https://cdn/' + key, storageKey: key };
    },
    async putObjectStream(
      key: string,
      body: NodeJS.ReadableStream | Buffer | string,
      contentType: string,
    ): Promise<void> {
      // Drain ReadableStream so the mock-ffmpeg-written file isn't
      // left with an open handle on Windows runners.
      if (
        body !== null &&
        typeof body === 'object' &&
        'on' in body &&
        typeof (body as NodeJS.ReadableStream).on === 'function'
      ) {
        await new Promise<void>((resolve) => {
          const stream = body as NodeJS.ReadableStream;
          stream.on('data', () => undefined);
          stream.on('end', () => resolve());
          stream.on('error', () => resolve());
        });
      }
      streamPuts.push({
        key,
        contentType,
        bodyType: typeof body === 'string' ? 'string' : 'stream',
      });
    },
    async getObject(_key: string): Promise<Buffer> {
      if (forceGetFailure.value) {
        throw new Error('S3 getObject failed');
      }
      return fakeWebm;
    },
    async deleteObject(): Promise<void> {
      /* unused */
    },
    async getPresignedUrl(key: string): Promise<string> {
      return 'https://cdn/' + key + '?sig=mock';
    },
    async getPresignedUploadUrl(key: string): Promise<string> {
      return 'https://cdn/' + key + '?put-sig=mock';
    },
    async headObject(): Promise<{
      contentLength: number;
      etag: string;
    } | null> {
      return null;
    },
    async createMultipartUpload(): Promise<string> {
      throw new Error('not used in HLS processor tests');
    },
    async getPresignedPartUrl(): Promise<string> {
      throw new Error('not used in HLS processor tests');
    },
    async completeMultipartUpload(): Promise<void> {
      throw new Error('not used in HLS processor tests');
    },
    async abortMultipartUpload(): Promise<void> {
      throw new Error('not used in HLS processor tests');
    },
  };
  return { storage, puts, streamPuts, forceGetFailure };
}

function makeJob(
  data: PreviewRecordingHlsJobData,
  attemptsMade = 0,
): Job<PreviewRecordingHlsJobData> {
  return {
    id: 'job-1',
    name: 'transcode',
    data,
    attemptsMade,
  } as unknown as Job<PreviewRecordingHlsJobData>;
}

describe('PreviewRecordingHlsProcessor — Session 8.1 Track A', () => {
  afterEach(() => {
    ffmpegState.failRungs = false;
    ffmpegState.failProbe = false;
    ffmpegState.segmentCount = 3;
    ffmpegState.probeResult = {
      streams: [
        { codec_type: 'video', width: 1920, height: 1080, codec_name: 'h264' },
        { codec_type: 'audio' },
      ],
      format: { duration: 30 },
    };
  });

  it('happy path: uploads master + 3 variant manifests + ≥3 segments and stamps row succeeded', async () => {
    const row = makeRow();
    const { repo, updates } = makeRepo(row);
    const { storage, streamPuts } = makeStorage();
    const proc = new (PreviewRecordingHlsProcessor as unknown as new (
      r: Repository<PreviewRecording>,
      s: MediaStorage,
    ) => PreviewRecordingHlsProcessor)(repo, storage);

    await proc.process(
      makeJob({
        recordingId: 'rec-1',
        organizationId: 'org-1',
        storageKey: 'recordings/org-1/rec-1.webm',
      }),
    );

    // The master.m3u8 must have been authored exactly once and live
    // under the recording's HLS prefix.
    const masterCalls = streamPuts.filter((s) =>
      s.key.endsWith('master.m3u8'),
    );
    expect(masterCalls).toHaveLength(1);
    expect(masterCalls[0].key).toBe(
      'recordings/org-1/rec-1/hls/master.m3u8',
    );
    expect(masterCalls[0].contentType).toBe('application/vnd.apple.mpegurl');

    // 3 rungs (1080/720/480) → 3 variant playlist.m3u8 uploads.
    const playlistCalls = streamPuts.filter(
      (s) => s.key.endsWith('/playlist.m3u8'),
    );
    expect(playlistCalls).toHaveLength(3);
    // And every rung uploads `segmentCount` `.ts` files. The mock
    // writes 3 per rung; gate at ≥3 in case real ffmpeg ever lands
    // here.
    const segmentCalls = streamPuts.filter((s) => s.key.endsWith('.ts'));
    expect(segmentCalls.length).toBeGreaterThanOrEqual(3);
    expect(segmentCalls.every((s) => s.contentType === 'video/mp2t')).toBe(
      true,
    );

    // The final row update must flip transcode_status to 'succeeded'
    // and stamp hls_manifest_key to the master key. The processor
    // ALSO stamps `processing` at step 2; assert both in order.
    const statusUpdates = updates.filter(
      (u) => u.patch.transcodeStatus !== undefined,
    );
    expect(statusUpdates[0].patch.transcodeStatus).toBe('processing');
    const finalUpdate = statusUpdates[statusUpdates.length - 1];
    expect(finalUpdate.patch.transcodeStatus).toBe('succeeded');
    expect(finalUpdate.patch.hlsManifestKey).toBe(
      'recordings/org-1/rec-1/hls/master.m3u8',
    );
    expect(finalUpdate.where).toEqual({
      id: 'rec-1',
      organizationId: 'org-1',
    });
  });

  it('storage download failure: row flips to failed and the worker rethrows', async () => {
    const row = makeRow();
    const { repo, updates } = makeRepo(row);
    const { storage, forceGetFailure } = makeStorage();
    forceGetFailure.value = true;
    const proc = new (PreviewRecordingHlsProcessor as unknown as new (
      r: Repository<PreviewRecording>,
      s: MediaStorage,
    ) => PreviewRecordingHlsProcessor)(repo, storage);

    await expect(
      proc.process(
        makeJob({
          recordingId: 'rec-1',
          organizationId: 'org-1',
          storageKey: 'recordings/org-1/rec-1.webm',
        }),
      ),
    ).rejects.toThrow(/S3 getObject failed/);

    // First update is `processing`, last update is `failed`. The
    // master manifest MUST NOT have been uploaded.
    const statusUpdates = updates.filter(
      (u) => u.patch.transcodeStatus !== undefined,
    );
    expect(statusUpdates[0].patch.transcodeStatus).toBe('processing');
    expect(statusUpdates[statusUpdates.length - 1].patch.transcodeStatus).toBe(
      'failed',
    );
    expect(row.hlsManifestKey).toBeNull();
  });

  it('non-existent recording: NotFoundException is thrown and no transcode is attempted', async () => {
    const { repo, updates } = makeRepo(null);
    const { storage, streamPuts, puts } = makeStorage();
    const proc = new (PreviewRecordingHlsProcessor as unknown as new (
      r: Repository<PreviewRecording>,
      s: MediaStorage,
    ) => PreviewRecordingHlsProcessor)(repo, storage);

    await expect(
      proc.process(
        makeJob({
          recordingId: 'rec-missing',
          organizationId: 'org-missing',
          storageKey: 'recordings/org-missing/rec-missing.webm',
        }),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    // No row found → no patch issued, no S3 calls at all.
    expect(updates).toHaveLength(0);
    expect(streamPuts).toHaveLength(0);
    expect(puts).toHaveLength(0);
  });
});

describe('buildMasterManifest — Session 8.1 Track A', () => {
  it('emits one #EXT-X-STREAM-INF line per variant, with codecs + relative path', () => {
    const text = buildMasterManifest(
      [
        {
          rung: { h: 1080, bps: 5_000_000, codec: 'avc1.640028' },
          playlistKey: 'recordings/o/r/hls/1080p/playlist.m3u8',
          scaledWidth: 1920,
        },
        {
          rung: { h: 720, bps: 2_500_000, codec: 'avc1.4d401f' },
          playlistKey: 'recordings/o/r/hls/720p/playlist.m3u8',
          scaledWidth: 1280,
        },
      ],
      true,
    );
    const streamInf = text.match(/#EXT-X-STREAM-INF/g) ?? [];
    expect(streamInf).toHaveLength(2);
    expect(text).toContain('1080p/playlist.m3u8');
    expect(text).toContain('720p/playlist.m3u8');
    // Audio is present → mp4a codec must be appended to each variant.
    expect(text).toContain('avc1.640028,mp4a.40.2');
    expect(text).toContain('avc1.4d401f,mp4a.40.2');
  });
});

// Keep `fs` + `join` referenced so test stack-traces inside the
// async ffmpeg-mock setImmediate callbacks remain readable.
void fs;
void join;
