import 'reflect-metadata';
import { promises as fs } from 'fs';
import * as fsSync from 'fs';
import * as path from 'path';
import type { Job } from 'bullmq';
import type { Repository } from 'typeorm';

// ─── fluent-ffmpeg mock ──────────────────────────────────────────────
// Installed BEFORE the processor is imported. The mock mirrors the
// `media.processor.video-ladder.spec.ts` harness shape — a fluent
// builder whose `save()` method materialises the expected output file
// (a tiny JPEG) on disk asynchronously, calling the registered `end`
// listener once it's written. The `failExtract` flag toggles a
// non-zero-exit failure path.
jest.mock('fluent-ffmpeg', () => {
  interface Listeners {
    end?: Array<() => void>;
    error?: Array<(err: Error) => void>;
  }

  const state: { failExtract: boolean; emptyOutput: boolean } = {
    failExtract: false,
    emptyOutput: false,
  };

  interface Builder {
    outputOptions: (...args: unknown[]) => Builder;
    on: (evt: string, cb: (...args: unknown[]) => void) => Builder;
    save: (outPath: string) => Builder;
  }

  const factory = jest.fn((sourcePath: string) => {
    const listeners: Listeners = {};
    const builder: Builder = {
      outputOptions: jest.fn((..._args: unknown[]) => builder),
      on: jest.fn((evt: string, cb: (...args: unknown[]) => void) => {
        if (evt === 'end') (listeners.end ??= []).push(cb as () => void);
        else if (evt === 'error')
          (listeners.error ??= []).push(cb as (e: Error) => void);
        return builder;
      }),
      save: jest.fn((outPath: string) => {
        setImmediate(() => {
          if (state.failExtract) {
            (listeners.error ?? []).forEach((cb) =>
              cb(new Error('ffmpeg exited non-zero')),
            );
            return;
          }
          try {
            fsSync.mkdirSync(path.dirname(outPath), { recursive: true });
            const bytes = state.emptyOutput
              ? Buffer.alloc(0)
              : Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]); // JPEG SOI
            fsSync.writeFileSync(outPath, bytes);
          } catch {
            /* swallow */
          }
          (listeners.end ?? []).forEach((cb) => cb());
        });
        return builder;
      }),
    };
    void sourcePath;
    return builder;
  });

  (factory as unknown as { __state: typeof state }).__state = state;

  return factory;
});

// Import AFTER the mock is registered.
import ffmpeg from 'fluent-ffmpeg';
import { PreviewRecording } from '../../modules/preview-recordings/entities/preview-recording.entity';
import { PreviewRecordingThumbnailProcessor } from '../preview-recording-thumbnail.processor';
import type {
  MediaStorage,
  MediaStoragePutResult,
} from '../storage/media-storage.interface';
import type { PreviewRecordingThumbnailJobData } from '../preview-recording-thumbnail.constants';

const ffmpegState = (ffmpeg as unknown as {
  __state: { failExtract: boolean; emptyOutput: boolean };
}).__state;

interface RepoUpdate {
  where: { id: string; organizationId: string };
  patch: Partial<PreviewRecording>;
}

function makeRow(overrides: Partial<PreviewRecording> = {}): PreviewRecording {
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

function makeRepo(seed: PreviewRecording): {
  repo: Repository<PreviewRecording>;
  updates: RepoUpdate[];
  row: PreviewRecording;
} {
  const updates: RepoUpdate[] = [];
  const repo = {
    async findOne(args: {
      where: { id: string; organizationId: string };
    }): Promise<PreviewRecording | null> {
      if (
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
      Object.assign(seed, patch);
      return { affected: 1 };
    },
  } as unknown as Repository<PreviewRecording>;
  return { repo, updates, row: seed };
}

interface StorageSpy {
  storage: MediaStorage;
  puts: Array<{ key: string; contentType: string; bytes: number }>;
  forcePutFailure: { value: boolean };
}

function makeStorage(): StorageSpy {
  const puts: StorageSpy['puts'] = [];
  const forcePutFailure = { value: false };
  // A small fake "webm" buffer — the ffmpeg mock ignores its contents
  // and writes a JPEG-shaped output independently.
  const fakeWebm = Buffer.from([
    0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81,
  ]);
  const storage: MediaStorage = {
    async putObject(
      key: string,
      body: Buffer | NodeJS.ReadableStream,
      contentType: string,
    ): Promise<MediaStoragePutResult> {
      if (forcePutFailure.value) {
        throw new Error('S3 putObject failed');
      }
      const bytes = Buffer.isBuffer(body) ? body.length : 0;
      puts.push({ key, contentType, bytes });
      return { url: 'https://cdn/' + key, storageKey: key };
    },
    async putObjectStream(): Promise<void> {
      /* unused */
    },
    async getObject(_key: string): Promise<Buffer> {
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
    async headObject(): Promise<{ contentLength: number; etag: string } | null> {
      return null;
    },
    async createMultipartUpload(): Promise<string> {
      throw new Error('not used in preview-recording-thumbnail tests');
    },
    async getPresignedPartUrl(): Promise<string> {
      throw new Error('not used in preview-recording-thumbnail tests');
    },
    async completeMultipartUpload(): Promise<void> {
      throw new Error('not used in preview-recording-thumbnail tests');
    },
    async abortMultipartUpload(): Promise<void> {
      throw new Error('not used in preview-recording-thumbnail tests');
    },
  };
  return { storage, puts, forcePutFailure };
}

function makeJob(
  data: PreviewRecordingThumbnailJobData,
): Job<PreviewRecordingThumbnailJobData> {
  return {
    id: 'job-1',
    name: 'extract',
    data,
  } as unknown as Job<PreviewRecordingThumbnailJobData>;
}

describe('PreviewRecordingThumbnailProcessor — Session 8.0 Track A', () => {
  afterEach(() => {
    ffmpegState.failExtract = false;
    ffmpegState.emptyOutput = false;
  });

  it('happy path: downloads webm, runs ffmpeg, uploads jpg, patches the row', async () => {
    const row = makeRow();
    const { repo, updates } = makeRepo(row);
    const { storage, puts } = makeStorage();
    const proc = new (PreviewRecordingThumbnailProcessor as unknown as new (
      r: Repository<PreviewRecording>,
      s: MediaStorage,
    ) => PreviewRecordingThumbnailProcessor)(repo, storage);

    await proc.process(
      makeJob({
        recordingId: 'rec-1',
        organizationId: 'org-1',
        storageKey: 'recordings/org-1/rec-1.webm',
      }),
    );

    expect(puts).toHaveLength(1);
    expect(puts[0].key).toBe('recordings/org-1/rec-1.thumb.jpg');
    expect(puts[0].contentType).toBe('image/jpeg');
    expect(puts[0].bytes).toBeGreaterThan(0);

    const patchUpdate = updates.find(
      (u) => u.patch.thumbnailStorageKey !== undefined,
    );
    expect(patchUpdate).toBeDefined();
    expect(patchUpdate!.patch.thumbnailStorageKey).toBe(
      'recordings/org-1/rec-1.thumb.jpg',
    );
    expect(patchUpdate!.where).toEqual({ id: 'rec-1', organizationId: 'org-1' });
  });

  it('ffmpeg failure: row stays NULL, no upload, no patch (best-effort)', async () => {
    ffmpegState.failExtract = true;

    const row = makeRow();
    const { repo, updates } = makeRepo(row);
    const { storage, puts } = makeStorage();
    const proc = new (PreviewRecordingThumbnailProcessor as unknown as new (
      r: Repository<PreviewRecording>,
      s: MediaStorage,
    ) => PreviewRecordingThumbnailProcessor)(repo, storage);

    // Must not throw — failures are non-fatal.
    await expect(
      proc.process(
        makeJob({
          recordingId: 'rec-1',
          organizationId: 'org-1',
          storageKey: 'recordings/org-1/rec-1.webm',
        }),
      ),
    ).resolves.toBeUndefined();

    expect(puts).toHaveLength(0);
    expect(updates).toHaveLength(0);
    expect(row.thumbnailStorageKey).toBeNull();
  });

  it('storage upload failure: row stays NULL, no patch (best-effort)', async () => {
    const row = makeRow();
    const { repo, updates } = makeRepo(row);
    const { storage, puts, forcePutFailure } = makeStorage();
    forcePutFailure.value = true;
    const proc = new (PreviewRecordingThumbnailProcessor as unknown as new (
      r: Repository<PreviewRecording>,
      s: MediaStorage,
    ) => PreviewRecordingThumbnailProcessor)(repo, storage);

    await expect(
      proc.process(
        makeJob({
          recordingId: 'rec-1',
          organizationId: 'org-1',
          storageKey: 'recordings/org-1/rec-1.webm',
        }),
      ),
    ).resolves.toBeUndefined();

    expect(puts).toHaveLength(0);
    expect(updates).toHaveLength(0);
    expect(row.thumbnailStorageKey).toBeNull();
  });
});

// Keep `fs` imported so test stack traces inside the async ffmpeg-mock
// setImmediate callbacks remain readable (matches the video-ladder spec).
void fs;
