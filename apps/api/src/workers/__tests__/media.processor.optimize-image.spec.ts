import 'reflect-metadata';
import type { Repository } from 'typeorm';

// ─── sharp mock ──────────────────────────────────────────────────────
// Installed BEFORE MediaProcessor import. The processor uses sharp for
// (a) the existing thumbnail flow (`sharp(buffer).rotate()...resize().jpeg().toBuffer()`),
// (b) the new optimize-image flow (`sharp(buffer).resize(width).webp(...).toBuffer()`,
//     same for `.avif()`).
//
// Mock state: `metadataOverride` (drives the natural width returned by
// `metadata()`) + `bufferLabel` (drives a deterministic byte payload so
// each variant call is distinguishable).
jest.mock('sharp', () => {
  type SharpState = {
    metadataOverride: { width: number; height: number; pages?: number };
    fail: { webp?: number[]; avif?: number[] };
    /** Every options-object handed to `.resize(...)`, in call order. */
    resizeCalls: Array<{ width: number | null; withoutEnlargement: boolean }>;
  };
  const state: SharpState = {
    metadataOverride: { width: 1920, height: 1080 },
    fail: {},
    resizeCalls: [],
  };

  // The chainable builder returns itself for every call except the
  // terminal ones (`metadata()` / `toBuffer()`).
  interface SharpChain {
    rotate: jest.Mock;
    resize: jest.Mock;
    webp: jest.Mock;
    avif: jest.Mock;
    jpeg: jest.Mock;
    metadata: jest.Mock;
    toBuffer: jest.Mock;
  }
  function buildChain(currentFormat: 'webp' | 'avif' | 'jpeg' | null = null): SharpChain {
    let format: 'webp' | 'avif' | 'jpeg' | null = currentFormat;
    let resizeWidth: number | null = null;
    const chain: SharpChain = {
      rotate: jest.fn(() => chain),
      resize: jest.fn((arg: number | { width?: number; withoutEnlargement?: boolean }) => {
        resizeWidth = typeof arg === 'number' ? arg : (arg?.width ?? null);
        state.resizeCalls.push({
          width: resizeWidth,
          withoutEnlargement:
            typeof arg === 'object' && arg?.withoutEnlargement === true,
        });
        return chain;
      }),
      webp: jest.fn(() => {
        format = 'webp';
        return chain;
      }),
      avif: jest.fn(() => {
        format = 'avif';
        return chain;
      }),
      jpeg: jest.fn(() => {
        format = 'jpeg';
        return chain;
      }),
      metadata: jest.fn(async () => ({
        width: state.metadataOverride.width,
        height: state.metadataOverride.height,
        ...(state.metadataOverride.pages !== undefined
          ? { pages: state.metadataOverride.pages }
          : {}),
      })),
      toBuffer: jest.fn(async () => {
        if (
          format === 'webp' &&
          resizeWidth !== null &&
          (state.fail.webp ?? []).includes(resizeWidth)
        ) {
          throw new Error('mock webp encode failure for width ' + resizeWidth);
        }
        if (
          format === 'avif' &&
          resizeWidth !== null &&
          (state.fail.avif ?? []).includes(resizeWidth)
        ) {
          throw new Error('mock avif encode failure for width ' + resizeWidth);
        }
        // 16 bytes is enough to feed putObject's length parameter.
        return Buffer.from(
          'mock-' +
            (format ?? 'src') +
            '-' +
            (resizeWidth === null ? 'orig' : String(resizeWidth)),
        );
      }),
    };
    return chain;
  }

  const factory = jest.fn((_input?: Buffer) => buildChain());
  // Expose state for the test suite.
  (factory as unknown as { __state: SharpState }).__state = state;
  return { __esModule: true, default: factory };
});

// Import AFTER the mock.
import sharp from 'sharp';
import {
  MediaAssetStatus,
  MediaType,
  type TranscodeStatus,
} from '@vewport/shared-types';
import { MediaProcessor } from '../media.processor';

import { MediaAsset } from '../../modules/media/entities/media-asset.entity';
import { MediaTokenService } from '../../modules/media/services/media-token.service';
import type { MediaJobData } from '../media.constants';
import type {
  MediaStorage,
  MediaStoragePutResult,
} from '../storage/media-storage.interface';

// The processor publishes media:status flips via Redis pub/sub — inert here.
const fakeRedis = { publish: async (): Promise<number> => 1 } as never;

// Phase 4.3 — TRANSCODE_THREADS config stub. The image path never encodes
// video, so the value is never read here; the stub only satisfies the
// constructor (and throws on any unexpected key to surface dependency creep).
const fakeConfig = {
  get: (key: string): number => {
    if (key === 'TRANSCODE_THREADS') return 2;
    throw new Error('unexpected config key ' + key);
  },
} as never;

// These tests run the LEGACY (no-contentId) path — the jobs carry no blob id,
// so the processor writes derived results straight onto the entry and never
// touches the content repo. A no-op stub satisfies the constructor.
const noopContentRepo = {
  async update(): Promise<{ affected: number }> {
    return { affected: 0 };
  },
} as never;

const sharpState = (sharp as unknown as {
  __state: {
    metadataOverride: { width: number; height: number; pages?: number };
    fail: { webp?: number[]; avif?: number[] };
    resizeCalls: Array<{ width: number | null; withoutEnlargement: boolean }>;
  };
}).__state;

interface UpdateCall {
  where: Partial<MediaAsset>;
  patch: Partial<MediaAsset>;
}

function makeAsset(overrides: Partial<MediaAsset> = {}): MediaAsset {
  const base: MediaAsset = {
    isSample: false,
    isGlobal: false,
    globalFontSource: null,
    disabledAt: null,
    disabledReason: null,
    fontFamily: null,
    id: 'asset-img',
    organizationId: 'org-1',
    fileName: 'photo.jpg',
    originalName: 'photo.jpg',
    mediaType: MediaType.IMAGE,
    mimeType: 'image/jpeg',
    fileSize: 1024,
    width: null,
    height: null,
    duration: null,
    url: 'https://cdn/raw/photo.jpg',
    thumbnailUrl: null,
    storageKey: 'raw/org-1/photo.jpg',
    checksumSha256: 'b'.repeat(64),
    externalUrl: null,
    embedProvider: null,
    streamProtocol: null,
    tags: [],
    status: MediaAssetStatus.PROCESSING,
    // Phase 4a: uploaded_by_user_id is NOT NULL. Use a fixed test UUID
    // so each test row owns itself; the worker doesn't care about the
    // value, only the schema does.
    uploadedByUserId: '00000000-0000-4000-8000-000000000001',
    renditions: [],
    hlsManifestKey: null,
    transcodeStatus: 'pending' as TranscodeStatus,
    optimizedVariants: null,
    embedRefreshSeconds: null,
    importSource: null,
    importRef: null,
    derivedPlaylistId: null,
    folderId: null,
    contentId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    organization: undefined as unknown as MediaAsset['organization'],
    uploadedBy: null,
    folder: null,
    content: null,
  };
  return Object.assign(base, overrides);
}

function makeRepo(asset: MediaAsset): {
  repo: Repository<MediaAsset>;
  updates: UpdateCall[];
} {
  const updates: UpdateCall[] = [];
  const repo = {
    async findOne(args: {
      where: { id: string; organizationId: string };
    }): Promise<MediaAsset | null> {
      if (
        args.where.id === asset.id &&
        args.where.organizationId === asset.organizationId
      ) {
        return asset;
      }
      return null;
    },
    async update(
      where: { id: string; organizationId: string },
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

function makeStorage(sourceBuffer: Buffer): StorageSpy {
  const putObjectCalls: StorageSpy['putObjectCalls'] = [];
  const storage: MediaStorage = {
    async putObject(
      key: string,
      _body: Buffer | NodeJS.ReadableStream,
      contentType: string,
    ): Promise<MediaStoragePutResult> {
      putObjectCalls.push({ key, contentType });
      return { url: 'https://cdn/' + key, storageKey: key };
    },
    async putObjectStream(): Promise<void> {
      // unused on the image path
    },
    async getObject(): Promise<Buffer> {
      return sourceBuffer;
    },
    async deleteObject(): Promise<void> {
      // unused
    },
    async getSignedUrl(): Promise<string> {
      return 'https://cdn/signed';
    },
    async getSignedUploadUrl(): Promise<{ url: string; storageKey: string }> {
      return { url: 'https://cdn/upload', storageKey: 'raw/org-1/x' };
    },
    async copyObject(): Promise<void> {
      // unused
    },
    async headObject(): Promise<{ size: number; etag: string }> {
      return { size: sourceBuffer.length, etag: 'mock-etag' };
    },
  } as unknown as MediaStorage;
  return { storage, putObjectCalls };
}

function makeJob(asset: MediaAsset): { data: MediaJobData; id: string } {
  return {
    id: 'job-1',
    data: {
      mediaId: asset.id,
      organizationId: asset.organizationId,
      mimeType: asset.mimeType,
      storageKey: asset.storageKey ?? '',
    },
  };
}

describe('MediaProcessor — optimize image (Session 6.7 Track B)', () => {
  beforeEach(() => {
    sharpState.metadataOverride = { width: 1920, height: 1080 };
    sharpState.fail = {};
    sharpState.resizeCalls = [];
  });

  it('emits webp + avif at every width <= natural for a 1920×1080 source', async () => {
    sharpState.metadataOverride = { width: 1920, height: 1080 };
    const asset = makeAsset();
    const { repo } = makeRepo(asset);
    const { storage, putObjectCalls } = makeStorage(Buffer.from('mock-source'));

    const proc = new (MediaProcessor as unknown as new (
      r: Repository<MediaAsset>,
      c: unknown,
      s: MediaStorage,
      redis: unknown,
      t: MediaTokenService,
      cfg: unknown,
    ) => MediaProcessor)(
      repo,
      noopContentRepo,
      storage,
      fakeRedis,
      MediaTokenService.disabled(),
      fakeConfig,
    );
    const result = await proc.process(
      makeJob(asset) as Parameters<MediaProcessor['process']>[0],
    );
    expect(result.status).toBe(MediaAssetStatus.READY);

    const optimizedKeys = putObjectCalls
      .map((c) => c.key)
      .filter((k) => k.startsWith('optimized/'));
    // 4 widths × 2 formats = 8 keys.
    expect(optimizedKeys.length).toBe(8);
    expect(optimizedKeys).toContain('optimized/asset-img/480w.webp');
    expect(optimizedKeys).toContain('optimized/asset-img/1920w.avif');

    // optimizedVariants manifest persisted on the asset.
    expect(asset.optimizedVariants).toBeTruthy();
    expect(asset.optimizedVariants?.webp?.[1280]).toBe(
      'optimized/asset-img/1280w.webp',
    );
    expect(asset.optimizedVariants?.avif?.[480]).toBe(
      'optimized/asset-img/480w.avif',
    );
  });

  it('skips optimization when the source is smaller than the smallest target width', async () => {
    sharpState.metadataOverride = { width: 320, height: 240 };
    const asset = makeAsset({ id: 'asset-tiny' });
    const { repo } = makeRepo(asset);
    const { storage, putObjectCalls } = makeStorage(
      Buffer.from('mock-small-source'),
    );

    const proc = new (MediaProcessor as unknown as new (
      r: Repository<MediaAsset>,
      c: unknown,
      s: MediaStorage,
      redis: unknown,
      t: MediaTokenService,
      cfg: unknown,
    ) => MediaProcessor)(
      repo,
      noopContentRepo,
      storage,
      fakeRedis,
      MediaTokenService.disabled(),
      fakeConfig,
    );
    await proc.process(
      makeJob(asset) as Parameters<MediaProcessor['process']>[0],
    );

    const optimizedKeys = putObjectCalls
      .map((c) => c.key)
      .filter((k) => k.startsWith('optimized/'));
    expect(optimizedKeys.length).toBe(0);
    expect(asset.optimizedVariants ?? null).toBeNull();
  });

  it('emits only widths <= natural for a 1024×768 source', async () => {
    sharpState.metadataOverride = { width: 1024, height: 768 };
    const asset = makeAsset({ id: 'asset-mid' });
    const { repo } = makeRepo(asset);
    const { storage, putObjectCalls } = makeStorage(
      Buffer.from('mock-mid-source'),
    );

    const proc = new (MediaProcessor as unknown as new (
      r: Repository<MediaAsset>,
      c: unknown,
      s: MediaStorage,
      redis: unknown,
      t: MediaTokenService,
      cfg: unknown,
    ) => MediaProcessor)(
      repo,
      noopContentRepo,
      storage,
      fakeRedis,
      MediaTokenService.disabled(),
      fakeConfig,
    );
    await proc.process(
      makeJob(asset) as Parameters<MediaProcessor['process']>[0],
    );

    const optimizedKeys = putObjectCalls
      .map((c) => c.key)
      .filter((k) => k.startsWith('optimized/'));
    // 480 + 768 ≤ 1024; 1280 + 1920 are above and must be skipped.
    // 2 widths × 2 formats = 4 keys.
    expect(optimizedKeys.length).toBe(4);
    expect(optimizedKeys).toContain('optimized/asset-mid/480w.webp');
    expect(optimizedKeys).toContain('optimized/asset-mid/768w.avif');
    expect(optimizedKeys).not.toContain('optimized/asset-mid/1280w.webp');
    expect(optimizedKeys).not.toContain('optimized/asset-mid/1920w.avif');
  });

  it('isolates per-format failure: webp succeeds even if avif fails for one width', async () => {
    sharpState.metadataOverride = { width: 1920, height: 1080 };
    sharpState.fail = { avif: [768] };
    const asset = makeAsset({ id: 'asset-partial' });
    const { repo } = makeRepo(asset);
    const { storage, putObjectCalls } = makeStorage(
      Buffer.from('mock-partial-source'),
    );

    const proc = new (MediaProcessor as unknown as new (
      r: Repository<MediaAsset>,
      c: unknown,
      s: MediaStorage,
      redis: unknown,
      t: MediaTokenService,
      cfg: unknown,
    ) => MediaProcessor)(
      repo,
      noopContentRepo,
      storage,
      fakeRedis,
      MediaTokenService.disabled(),
      fakeConfig,
    );
    await proc.process(
      makeJob(asset) as Parameters<MediaProcessor['process']>[0],
    );

    const optimizedKeys = putObjectCalls
      .map((c) => c.key)
      .filter((k) => k.startsWith('optimized/'));
    // 4 webp + 3 avif (768 failed) = 7 keys.
    expect(optimizedKeys.length).toBe(7);
    expect(optimizedKeys).toContain('optimized/asset-partial/768w.webp');
    expect(optimizedKeys).not.toContain('optimized/asset-partial/768w.avif');
    expect(asset.optimizedVariants?.webp?.[768]).toBe(
      'optimized/asset-partial/768w.webp',
    );
    expect(asset.optimizedVariants?.avif?.[768]).toBeUndefined();
  });

  // ── Low-res preview program — generation rules ────────────────────

  function buildProcessor(
    repo: Repository<MediaAsset>,
    storage: MediaStorage,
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
      noopContentRepo,
      storage,
      fakeRedis,
      MediaTokenService.disabled(),
      fakeConfig,
    );
  }

  it('skips variant generation for an ANIMATED source (pages > 1) but still authors the first-frame thumbnail', async () => {
    sharpState.metadataOverride = { width: 1920, height: 1080, pages: 12 };
    const asset = makeAsset({
      id: 'asset-gif',
      fileName: 'loop.gif',
      originalName: 'loop.gif',
      mimeType: 'image/gif',
    });
    const { repo } = makeRepo(asset);
    const { storage, putObjectCalls } = makeStorage(Buffer.from('mock-gif-source'));

    const result = await buildProcessor(repo, storage).process(
      makeJob(asset) as Parameters<MediaProcessor['process']>[0],
    );
    expect(result.status).toBe(MediaAssetStatus.READY);

    const keys = putObjectCalls.map((c) => c.key);
    // First-frame variants would silently freeze playback — none authored.
    expect(keys.filter((k) => k.startsWith('optimized/'))).toHaveLength(0);
    expect(asset.optimizedVariants ?? null).toBeNull();
    // The static first-frame thumbnail is still authored (honest for a grid).
    expect(keys.filter((k) => k.startsWith('thumbnails/'))).toHaveLength(1);
  });

  it('still generates variants for a single-frame source that reports pages: 1', async () => {
    sharpState.metadataOverride = { width: 1920, height: 1080, pages: 1 };
    const asset = makeAsset({ id: 'asset-still-gif', mimeType: 'image/gif' });
    const { repo } = makeRepo(asset);
    const { storage, putObjectCalls } = makeStorage(Buffer.from('mock-still-gif'));

    await buildProcessor(repo, storage).process(
      makeJob(asset) as Parameters<MediaProcessor['process']>[0],
    );

    const optimizedKeys = putObjectCalls
      .map((c) => c.key)
      .filter((k) => k.startsWith('optimized/'));
    expect(optimizedKeys.length).toBe(8);
  });

  it('skips raster variant generation entirely for an SVG source (vector scales perfectly)', async () => {
    sharpState.metadataOverride = { width: 1920, height: 1080 };
    const asset = makeAsset({
      id: 'asset-svg',
      fileName: 'logo.svg',
      originalName: 'logo.svg',
      mimeType: 'image/svg+xml',
      storageKey: 'raw/org-1/logo.svg',
    });
    const { repo } = makeRepo(asset);
    const svgBytes = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
    );
    const { storage, putObjectCalls } = makeStorage(svgBytes);

    const result = await buildProcessor(repo, storage).process(
      makeJob(asset) as Parameters<MediaProcessor['process']>[0],
    );
    expect(result.status).toBe(MediaAssetStatus.READY);

    const keys = putObjectCalls.map((c) => c.key);
    expect(keys.filter((k) => k.startsWith('optimized/'))).toHaveLength(0);
    expect(asset.optimizedVariants ?? null).toBeNull();
    // The raster thumbnail (for grids) is still authored.
    expect(keys.filter((k) => k.startsWith('thumbnails/'))).toHaveLength(1);
  });

  it('never upscales the thumbnail of a sub-480 source (withoutEnlargement on the resize)', async () => {
    sharpState.metadataOverride = { width: 320, height: 240 };
    const asset = makeAsset({ id: 'asset-small-thumb' });
    const { repo } = makeRepo(asset);
    const { storage } = makeStorage(Buffer.from('mock-small'));

    await buildProcessor(repo, storage).process(
      makeJob(asset) as Parameters<MediaProcessor['process']>[0],
    );

    // Variants are skipped for a sub-480 source, so the only resize is the
    // thumbnail's — it must request min(source, 640) via withoutEnlargement,
    // never a blown-up 640 from a 320px source.
    expect(sharpState.resizeCalls).toHaveLength(1);
    expect(sharpState.resizeCalls[0]).toEqual({
      width: 640,
      withoutEnlargement: true,
    });
  });
});
