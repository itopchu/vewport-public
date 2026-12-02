import 'reflect-metadata';
import * as fsSync from 'fs';
import { dirname } from 'path';
import type { Repository } from 'typeorm';

// ─── fluent-ffmpeg mock ──────────────────────────────────────────────
// Installed BEFORE MediaProcessor is imported (it binds `ffmpeg` /
// `ffmpeg.ffprobe` at module load). Drives the AUDIO arm: `ffprobe` yields
// the probe state (streams + duration), `save()` materialises the fake
// cover-art PNG the processor reads back.
jest.mock('fluent-ffmpeg', () => {
  interface Listeners {
    end?: Array<() => void>;
    error?: Array<(err: Error) => void>;
  }

  const state: {
    probeError: Error | null;
    probeResult: {
      streams: Array<{ codec_type: 'video' | 'audio' }>;
      format: { duration?: number };
    };
    extractFails: boolean;
  } = {
    probeError: null,
    probeResult: {
      streams: [{ codec_type: 'audio' }],
      format: { duration: 180 },
    },
    extractFails: false,
  };

  interface Builder {
    outputOptions: (...args: unknown[]) => Builder;
    on: (evt: string, cb: (...args: unknown[]) => void) => Builder;
    save: (outPath: string) => Builder;
  }

  const factory = jest.fn((_sourcePath: string) => {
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
          if (state.extractFails) {
            (listeners.error ?? []).forEach((cb) =>
              cb(new Error('ffmpeg exited non-zero')),
            );
            return;
          }
          try {
            fsSync.mkdirSync(dirname(outPath), { recursive: true });
            // Fake decoded cover art — sharp is mocked, bytes are opaque.
            fsSync.writeFileSync(outPath, Buffer.from('fake-cover-png'));
          } catch {
            /* swallow — assertions will catch it */
          }
          (listeners.end ?? []).forEach((cb) => cb());
        });
        return builder;
      }),
    };
    return builder;
  });

  (factory as unknown as {
    ffprobe: (p: string, cb: (err: Error | null, data: unknown) => void) => void;
  }).ffprobe = (_path: string, cb: (err: Error | null, data: unknown) => void) => {
    if (state.probeError) {
      cb(state.probeError, undefined);
      return;
    }
    cb(null, state.probeResult);
  };

  (factory as unknown as { __state: typeof state }).__state = state;
  return factory;
});

// ─── sharp mock ──────────────────────────────────────────────────────
// The AUDIO arm only runs `sharp(cover).resize({width, withoutEnlargement})
// .jpeg({...}).toBuffer()`. The mock records resize args and returns a
// deterministic thumbnail payload.
jest.mock('sharp', () => {
  const state: {
    resizeCalls: Array<{ width?: number; withoutEnlargement?: boolean }>;
  } = { resizeCalls: [] };

  interface SharpChain {
    resize: (opts: { width?: number; withoutEnlargement?: boolean }) => SharpChain;
    jpeg: () => SharpChain;
    toBuffer: () => Promise<Buffer>;
  }

  const factory = jest.fn((_input: Buffer): SharpChain => {
    const chain: SharpChain = {
      resize: (opts) => {
        state.resizeCalls.push(opts);
        return chain;
      },
      jpeg: () => chain,
      toBuffer: async () => Buffer.from('thumb-jpeg-bytes'),
    };
    return chain;
  });

  (factory as unknown as { __state: typeof state }).__state = state;
  return { __esModule: true, default: factory };
});

// Import AFTER the mocks.
import ffmpeg from 'fluent-ffmpeg';
import sharp from 'sharp';
import { MediaAssetStatus } from '@vewport/shared-types';
import { MediaProcessor } from '../media.processor';
import type { MediaAsset } from '../../modules/media/entities/media-asset.entity';
import { MediaTokenService } from '../../modules/media/services/media-token.service';
import type { MediaJobData } from '../media.constants';
import type {
  MediaStorage,
  MediaStoragePutResult,
} from '../storage/media-storage.interface';

const ffmpegState = (ffmpeg as unknown as {
  __state: {
    probeError: Error | null;
    probeResult: {
      streams: Array<{ codec_type: 'video' | 'audio' }>;
      format: { duration?: number };
    };
    extractFails: boolean;
  };
}).__state;

const sharpState = (sharp as unknown as {
  __state: {
    resizeCalls: Array<{ width?: number; withoutEnlargement?: boolean }>;
  };
}).__state;

function makeAsset(overrides: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id: 'audio-asset-1',
    organizationId: 'org-1',
    mimeType: 'audio/mpeg',
    storageKey: 'org/org-1/media/audio-asset-1.mp3',
    contentId: null,
    thumbnailUrl: null,
    duration: null,
    status: MediaAssetStatus.PROCESSING,
    transcodeStatus: 'pending',
    ...overrides,
  } as unknown as MediaAsset;
}

interface UpdateCall {
  where: Record<string, string>;
  patch: Partial<MediaAsset>;
}

function makeRepo(asset: MediaAsset): {
  repo: Repository<MediaAsset>;
  updates: UpdateCall[];
} {
  const updates: UpdateCall[] = [];
  const repo = {
    async findOne(): Promise<MediaAsset> {
      return asset;
    },
    async update(
      where: Record<string, string>,
      patch: Partial<MediaAsset>,
    ): Promise<{ affected: number }> {
      updates.push({ where, patch });
      Object.assign(asset, patch);
      return { affected: 1 };
    },
  } as unknown as Repository<MediaAsset>;
  return { repo, updates };
}

interface StorageSpy {
  storage: MediaStorage;
  putObjectCalls: Array<{ key: string; contentType: string }>;
}

function makeStorage(): StorageSpy {
  const putObjectCalls: StorageSpy['putObjectCalls'] = [];
  const storage = {
    async getObject(): Promise<Buffer> {
      return Buffer.from('fake-mp3-bytes');
    },
    async putObject(
      key: string,
      _body: Buffer,
      contentType: string,
    ): Promise<MediaStoragePutResult> {
      putObjectCalls.push({ key, contentType });
      return { url: 'https://cdn/' + key, storageKey: key };
    },
  } as unknown as MediaStorage;
  return { storage, putObjectCalls };
}

const fakeRedis = { publish: async (): Promise<number> => 1 } as never;
const fakeConfig = { get: (): unknown => undefined } as never;

function makeProcessor(
  repo: Repository<MediaAsset>,
  storage: MediaStorage,
  contentRepo: unknown = {
    async update(): Promise<{ affected: number }> {
      return { affected: 0 };
    },
  },
): MediaProcessor {
  return new (MediaProcessor as unknown as new (
    r: Repository<MediaAsset>,
    c: unknown,
    s: MediaStorage,
    redis: unknown,
    t: MediaTokenService,
    cfg: unknown,
  ) => MediaProcessor)(
    repo,
    contentRepo,
    storage,
    fakeRedis,
    MediaTokenService.disabled(),
    fakeConfig,
  );
}

function makeJob(
  asset: MediaAsset,
  contentId?: string,
): { data: MediaJobData; id: string } {
  return {
    id: 'job-audio-1',
    data: {
      mediaId: asset.id,
      organizationId: asset.organizationId,
      mimeType: asset.mimeType,
      storageKey: asset.storageKey ?? '',
      ...(contentId ? { contentId } : {}),
    },
  };
}

describe('MediaProcessor — AUDIO arm (cover-art thumbnail)', () => {
  beforeEach(() => {
    ffmpegState.probeError = null;
    ffmpegState.probeResult = {
      streams: [{ codec_type: 'audio' }],
      format: { duration: 180 },
    };
    ffmpegState.extractFails = false;
    sharpState.resizeCalls = [];
  });

  it('embedded cover art → READY with a real thumbnail + duration, transcode skipped', async () => {
    // A video stream inside an audio file IS the embedded artwork.
    ffmpegState.probeResult = {
      streams: [{ codec_type: 'audio' }, { codec_type: 'video' }],
      format: { duration: 241.5 },
    };
    const asset = makeAsset();
    const { repo } = makeRepo(asset);
    const { storage, putObjectCalls } = makeStorage();
    const proc = makeProcessor(repo, storage);

    const result = await proc.process(
      makeJob(asset) as Parameters<MediaProcessor['process']>[0],
    );

    expect(result.status).toBe(MediaAssetStatus.READY);
    expect(asset.status).toBe(MediaAssetStatus.READY);
    expect(asset.transcodeStatus).toBe('skipped');
    expect(asset.duration).toBe(241.5);
    // Legacy (no blob) → entry-keyed thumbnail location, JPEG content type.
    expect(putObjectCalls).toHaveLength(1);
    expect(putObjectCalls[0]?.key).toBe('thumbnails/media/audio-asset-1.jpg');
    expect(putObjectCalls[0]?.contentType).toBe('image/jpeg');
    expect(asset.thumbnailUrl).toBe(
      'https://cdn/thumbnails/media/audio-asset-1.jpg',
    );
    // Standard spec: min(source, 640) — never upscaled.
    expect(sharpState.resizeCalls).toEqual([
      { width: 640, withoutEnlargement: true },
    ]);
  });

  it('no embedded art → READY, duration persisted, NO thumbnail authored (no fabricated artwork)', async () => {
    const asset = makeAsset({ id: 'audio-no-art' });
    const { repo, updates } = makeRepo(asset);
    const { storage, putObjectCalls } = makeStorage();
    const proc = makeProcessor(repo, storage);

    const result = await proc.process(
      makeJob(asset) as Parameters<MediaProcessor['process']>[0],
    );

    expect(result.status).toBe(MediaAssetStatus.READY);
    expect(asset.duration).toBe(180);
    expect(putObjectCalls).toHaveLength(0);
    expect(updates.every((u) => u.patch.thumbnailUrl === undefined)).toBe(true);
  });

  it('ffprobe unavailable (no ffmpeg, dev container) → degrades to READY without thumbnail, never FAILED', async () => {
    ffmpegState.probeError = new Error('spawn ffprobe ENOENT');
    const asset = makeAsset({ id: 'audio-no-ffmpeg' });
    const { repo, updates } = makeRepo(asset);
    const { storage, putObjectCalls } = makeStorage();
    const proc = makeProcessor(repo, storage);

    const result = await proc.process(
      makeJob(asset) as Parameters<MediaProcessor['process']>[0],
    );

    expect(result.status).toBe(MediaAssetStatus.READY);
    expect(asset.status).toBe(MediaAssetStatus.READY);
    expect(asset.transcodeStatus).toBe('skipped');
    expect(putObjectCalls).toHaveLength(0);
    expect(updates.every((u) => u.patch.thumbnailUrl === undefined)).toBe(true);
  });

  it('cover-art extraction failure → still READY without thumbnail (best-effort)', async () => {
    ffmpegState.probeResult = {
      streams: [{ codec_type: 'audio' }, { codec_type: 'video' }],
      format: { duration: 60 },
    };
    ffmpegState.extractFails = true;
    const asset = makeAsset({ id: 'audio-extract-fail' });
    const { repo } = makeRepo(asset);
    const { storage, putObjectCalls } = makeStorage();
    const proc = makeProcessor(repo, storage);

    const result = await proc.process(
      makeJob(asset) as Parameters<MediaProcessor['process']>[0],
    );

    expect(result.status).toBe(MediaAssetStatus.READY);
    expect(putObjectCalls).toHaveLength(0);
    expect(asset.thumbnailUrl).toBeNull();
  });

  it('blob-backed job → content-keyed thumbnail + media_contents synced org-scoped', async () => {
    ffmpegState.probeResult = {
      streams: [{ codec_type: 'audio' }, { codec_type: 'video' }],
      format: { duration: 30 },
    };
    const asset = makeAsset({ id: 'audio-blob', contentId: 'blob-9' } as never);
    const { repo, updates } = makeRepo(asset);
    const { storage, putObjectCalls } = makeStorage();
    const contentUpdates: UpdateCall[] = [];
    const contentRepo = {
      async findOne() { return { id: 'blob-9', organizationId: 'org-1', isImmutable: false }; },
      async update(
        where: Record<string, string>,
        patch: Partial<MediaAsset>,
      ): Promise<{ affected: number }> {
        contentUpdates.push({ where, patch });
        return { affected: 1 };
      },
    };
    const proc = makeProcessor(repo, storage, contentRepo);

    const result = await proc.process(
      makeJob(asset, 'blob-9') as Parameters<MediaProcessor['process']>[0],
    );

    expect(result.status).toBe(MediaAssetStatus.READY);
    expect(putObjectCalls[0]?.key).toBe('thumbnails/content/blob-9.jpg');
    // Blob row updated with the thumbnail, tenant-scoped.
    const blobThumbUpdate = contentUpdates.find(
      (u) => u.patch.thumbnailUrl !== undefined,
    );
    expect(blobThumbUpdate).toBeDefined();
    expect(blobThumbUpdate?.where).toEqual({
      id: 'blob-9',
      organizationId: 'org-1',
    });
    // Entry sync targets EVERY entry linking the blob, tenant-scoped.
    const entrySync = updates.find((u) => u.patch.thumbnailUrl !== undefined);
    expect(entrySync?.where).toEqual({
      contentId: 'blob-9',
      organizationId: 'org-1',
    });
  });
});
