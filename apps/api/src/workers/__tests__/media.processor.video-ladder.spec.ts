import 'reflect-metadata';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import * as fsSync from 'fs';
import type { Repository } from 'typeorm';

// ─── fluent-ffmpeg mock ──────────────────────────────────────────────
// The mock must be installed *before* MediaProcessor is imported because
// MediaProcessor binds `ffmpeg` / `ffmpeg.ffprobe` at module load.
jest.mock('fluent-ffmpeg', () => {
  interface Listeners {
    end?: Array<() => void>;
    error?: Array<(err: Error) => void>;
  }

  // Runtime state the test suite mutates between cases.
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
  } = {
    probeResult: {
      streams: [
        { codec_type: 'video', width: 1920, height: 1080, codec_name: 'h264' },
        { codec_type: 'audio' },
      ],
      format: { duration: 60 },
    },
    failRungs: false,
    segmentCount: 3,
  };

  // Loose-typed builder: every chainable method returns `builder`. We avoid
  // nominal `jest.Mock<...>` signatures here because the fluent-ffmpeg API
  // surface is huge and the test only asserts against `save()` / `on()`.
  interface Builder {
    videoCodec: (...args: unknown[]) => Builder;
    audioCodec: (...args: unknown[]) => Builder;
    audioBitrate: (...args: unknown[]) => Builder;
    videoFilter: (...args: unknown[]) => Builder;
    addOptions: (...args: unknown[]) => Builder;
    noAudio: (...args: unknown[]) => Builder;
    on: (evt: string, cb: (...args: unknown[]) => void) => Builder;
    save: (outPath: string) => Builder;
    screenshots: (opts: unknown) => Builder;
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
        else if (evt === 'error') (listeners.error ??= []).push(cb as (e: Error) => void);
        return builder;
      }),
      save: jest.fn((outPath: string) => {
        // Materialise files the processor is about to read. Each rung's
        // playlist sits at <rungDir>/playlist.m3u8 with N sibling .ts files.
        setImmediate(() => {
          if (state.failRungs) {
            (listeners.error ?? []).forEach((cb) =>
              cb(new Error('ffmpeg exited non-zero')),
            );
            return;
          }
          const dir = dirname(outPath);
          try {
            fsSync.mkdirSync(dir, { recursive: true });
            // Playlist file — lists its segments like real ffmpeg output so
            // the token-manifest pass has segment URIs to rewrite.
            const segmentLines: string[] = [];
            for (let i = 0; i < state.segmentCount; i++) {
              segmentLines.push('#EXTINF:6.000000,');
              segmentLines.push('segment-' + String(i).padStart(5, '0') + '.ts');
            }
            fsSync.writeFileSync(
              outPath,
              '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n' +
                '#EXT-X-PLAYLIST-TYPE:VOD\n' +
                segmentLines.join('\n') +
                '\n#EXT-X-ENDLIST\n',
            );
            // Fake segment files.
            for (let i = 0; i < state.segmentCount; i++) {
              const name =
                'segment-' + String(i).padStart(5, '0') + '.ts';
              fsSync.writeFileSync(
                join(dir, name),
                Buffer.from([0x47, 0x40, 0x00, 0x10]),
              );
            }
          } catch {
            // swallow — test will fail on assertion if this matters
          }
          (listeners.end ?? []).forEach((cb) => cb());
        });
        return builder;
      }),
      screenshots: jest.fn((opts: unknown) => {
        const o = opts as { filename?: string; folder?: string };
        setImmediate(() => {
          if (o.folder && o.filename) {
            try {
              fsSync.mkdirSync(o.folder, { recursive: true });
              fsSync.writeFileSync(
                join(o.folder, o.filename),
                Buffer.from([0xff, 0xd8, 0xff, 0xe0]), // minimal JPEG SOI
              );
            } catch {
              /* swallow */
            }
          }
          (listeners.end ?? []).forEach((cb) => cb());
        });
        return builder;
      }),
    };
    // silence unused-var lint — sourcePath kept for debugging
    void sourcePath;
    return builder;
  });

  (factory as unknown as {
    ffprobe: (p: string, cb: (err: Error | null, data: unknown) => void) => void;
  }).ffprobe = (_path: string, cb: (err: Error | null, data: unknown) => void) => {
    cb(null, state.probeResult);
  };

  (factory as unknown as { __state: typeof state }).__state = state;

  return factory;
});

// Import AFTER the mock.
import ffmpeg from 'fluent-ffmpeg';
import {
  MediaAssetStatus,
  MediaType,
  type MediaRendition,
  type TranscodeStatus,
} from '@vewport/shared-types';
import { MediaProcessor, buildMasterManifest } from '../media.processor';
import { MediaAsset } from '../../modules/media/entities/media-asset.entity';
import { MediaTokenService } from '../../modules/media/services/media-token.service';
import type { MediaJobData } from '../media.constants';
import type {
  MediaStorage,
  MediaStoragePutResult,
} from '../storage/media-storage.interface';

// The processor publishes media:status flips via Redis pub/sub — inert here.
const fakeRedis = { publish: async (): Promise<number> => 1 } as never;

/**
 * Deterministic fake of MediaTokenService.tokenUrl — mirrors the
 * `<cdn>/m/<token>/<key>` shape without the MD5 (that formula is pinned by
 * media-token.service.spec). The 22-char fake token matches the real
 * unpadded-base64url-MD5 length.
 */
function fakeTokenUrl(key: string): string {
  return 'https://cdn.test/m/' + 'T'.repeat(22) + '/' + key;
}

/** Token-mode ON — the Stabilization 3.3 twin-authoring path. */
function makeEnabledTokenService(): MediaTokenService {
  return {
    isEnabled: (): boolean => true,
    tokenUrl: (key: string): string => fakeTokenUrl(key),
  } as unknown as MediaTokenService;
}

/**
 * Phase 4.3 — config stub. The processor only reads TRANSCODE_THREADS (the
 * `-threads` encode cap); pin it to the schema default so the rung-args
 * assertion tests the real production value.
 */
const FAKE_TRANSCODE_THREADS = 2;
const fakeConfig = {
  get: (key: string): number => {
    if (key === 'TRANSCODE_THREADS') return FAKE_TRANSCODE_THREADS;
    throw new Error('unexpected config key ' + key);
  },
} as never;

/** Build the processor under test; token mode defaults to OFF (presign). */
function makeProcessor(
  repo: Repository<MediaAsset>,
  storage: MediaStorage,
  token: MediaTokenService = MediaTokenService.disabled(),
): MediaProcessor {
  return new (MediaProcessor as unknown as new (
    r: Repository<MediaAsset>,
    c: unknown,
    s: MediaStorage,
    redis: unknown,
    t: MediaTokenService,
    cfg: unknown,
  ) => MediaProcessor)(repo, noopContentRepo, storage, fakeRedis, token, fakeConfig);
}

// Legacy (no-contentId) path — jobs carry no blob id, so the processor writes
// straight onto the entry and never touches the content repo.
const noopContentRepo = {
  async update(): Promise<{ affected: number }> {
    return { affected: 0 };
  },
} as never;

// Grab the mutable state object.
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
  };
}).__state;

interface UpdateCall {
  where: { id: string; organizationId: string };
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
    id: 'asset-1',
    organizationId: 'org-1',
    fileName: 'clip.mp4',
    originalName: 'clip.mp4',
    mediaType: MediaType.VIDEO,
    mimeType: 'video/mp4',
    fileSize: 1024,
    width: null,
    height: null,
    duration: null,
    url: 'https://cdn/raw/clip.mp4',
    thumbnailUrl: null,
    optimizedVariants: null,
    embedRefreshSeconds: null,
    importSource: null,
    importRef: null,
    derivedPlaylistId: null,
    storageKey: 'raw/org-1/clip.mp4',
    checksumSha256: 'a'.repeat(64),
    externalUrl: null,
    embedProvider: null,
    streamProtocol: null,
    tags: [],
    status: MediaAssetStatus.PROCESSING,
    // Phase 4a: uploaded_by_user_id is NOT NULL.
    uploadedByUserId: '00000000-0000-4000-8000-000000000001',
    renditions: [],
    hlsManifestKey: null,
    transcodeStatus: 'pending' as TranscodeStatus,
    folderId: null,
    contentId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    // relations are unused by the worker path under test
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
      if (args.where.id === asset.id && args.where.organizationId === asset.organizationId) {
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
  putStreamCalls: Array<{ key: string; contentType: string; body: unknown }>;
  putObjectCalls: Array<{ key: string; contentType: string }>;
}

function makeStorage(): StorageSpy {
  const putStreamCalls: StorageSpy['putStreamCalls'] = [];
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
    async putObjectStream(
      key: string,
      body: NodeJS.ReadableStream | Buffer | string,
      contentType: string,
    ): Promise<void> {
      // Drain ReadableStream so the temp file the mock wrote isn't left open.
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
      putStreamCalls.push({ key, contentType, body });
    },
    async getObject(_key: string): Promise<Buffer> {
      // Return a small buffer — the mock ffmpeg writes fake outputs regardless.
      return Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
    },
    async deleteObject(_key: string): Promise<void> {
      /* noop */
    },
    async getPresignedUrl(key: string, _ttl: number): Promise<string> {
      return 'https://cdn/' + key + '?sig=mock';
    },
    async getPresignedUploadUrl(
      key: string,
      _contentType: string,
      _contentLength: number,
      _ttl?: number,
    ): Promise<string> {
      return 'https://cdn/' + key + '?put-sig=mock';
    },
    async headObject(
      _key: string,
    ): Promise<{ contentLength: number; etag: string } | null> {
      return null;
    },
    async createMultipartUpload(): Promise<string> {
      throw new Error('not used in video-ladder tests');
    },
    async getPresignedPartUrl(): Promise<string> {
      throw new Error('not used in video-ladder tests');
    },
    async completeMultipartUpload(): Promise<void> {
      throw new Error('not used in video-ladder tests');
    },
    async abortMultipartUpload(): Promise<void> {
      throw new Error('not used in video-ladder tests');
    },
  };
  return { storage, putStreamCalls, putObjectCalls };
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

describe('MediaProcessor — video HLS ladder', () => {
  afterEach(() => {
    // Reset global state between cases.
    ffmpegState.failRungs = false;
    ffmpegState.segmentCount = 3;
    ffmpegState.probeResult = {
      streams: [
        { codec_type: 'video', width: 1920, height: 1080, codec_name: 'h264' },
        { codec_type: 'audio' },
      ],
      format: { duration: 60 },
    };
  });

  it('4K source authors 5 renditions + master with 5 STREAM-INF lines', async () => {
    ffmpegState.probeResult = {
      streams: [
        { codec_type: 'video', width: 3840, height: 2160, codec_name: 'h264' },
        { codec_type: 'audio' },
      ],
      format: { duration: 120 },
    };
    const asset = makeAsset({ id: 'asset-4k' });
    const { repo, updates } = makeRepo(asset);
    const { storage, putStreamCalls } = makeStorage();
    const proc = makeProcessor(repo, storage);

    const result = await proc.process(makeJob(asset) as Parameters<MediaProcessor['process']>[0]);
    expect(result.status).toBe(MediaAssetStatus.READY);

    const masterCall = putStreamCalls.find((c) => c.key.endsWith('master.m3u8'));
    expect(masterCall).toBeDefined();
    const masterText = masterCall!.body as string;
    expect(masterText.match(/#EXT-X-STREAM-INF/g)?.length).toBe(5);

    const finalUpdate = updates[updates.length - 1];
    expect(finalUpdate.patch.transcodeStatus).toBe('succeeded');
    expect(finalUpdate.patch.hlsManifestKey).toBe('transcoded/asset-4k/master.m3u8');
    const rens = finalUpdate.patch.renditions as MediaRendition[];
    expect(rens.map((r) => r.height).sort((a, b) => a - b)).toEqual([
      360, 480, 720, 1080, 2160,
    ]);
  });

  it('720p source authors 3 renditions (720, 480, 360)', async () => {
    ffmpegState.probeResult = {
      streams: [
        { codec_type: 'video', width: 1280, height: 720, codec_name: 'h264' },
        { codec_type: 'audio' },
      ],
      format: { duration: 30 },
    };
    const asset = makeAsset({ id: 'asset-720' });
    const { repo, updates } = makeRepo(asset);
    const { storage, putStreamCalls } = makeStorage();
    const proc = makeProcessor(repo, storage);

    await proc.process(makeJob(asset) as Parameters<MediaProcessor['process']>[0]);

    const masterCall = putStreamCalls.find((c) => c.key.endsWith('master.m3u8'));
    const masterText = masterCall!.body as string;
    expect(masterText.match(/#EXT-X-STREAM-INF/g)?.length).toBe(3);

    const finalUpdate = updates[updates.length - 1];
    expect(finalUpdate.patch.transcodeStatus).toBe('succeeded');
    const rens = finalUpdate.patch.renditions as MediaRendition[];
    expect(rens.map((r) => r.height).sort((a, b) => a - b)).toEqual([360, 480, 720]);
  });

  it('caps every rung encode with -threads from TRANSCODE_THREADS; the one-frame thumbnail grab stays uncapped', async () => {
    // Phase 4.3 guardrail: without `-threads`, one encode saturates every core
    // of the single prod VM and starves api/Postgres/WS latency.
    ffmpegState.probeResult = {
      streams: [
        { codec_type: 'video', width: 1280, height: 720, codec_name: 'h264' },
        { codec_type: 'audio' },
      ],
      format: { duration: 30 },
    };
    const factoryMock = ffmpeg as unknown as jest.Mock;
    factoryMock.mockClear();

    const asset = makeAsset({ id: 'asset-threads' });
    const { repo } = makeRepo(asset);
    const { storage } = makeStorage();
    const proc = makeProcessor(repo, storage);

    const result = await proc.process(
      makeJob(asset) as Parameters<MediaProcessor['process']>[0],
    );
    expect(result.status).toBe(MediaAssetStatus.READY);

    interface BuilderSpy {
      addOptions: jest.Mock;
      save: jest.Mock;
      screenshots: jest.Mock;
    }
    const builders = factoryMock.mock.results.map(
      (r) => r.value as BuilderSpy,
    );

    // Every rung encode (the builders that ran `save()`) carries the cap.
    const encodeBuilders = builders.filter((b) => b.save.mock.calls.length > 0);
    expect(encodeBuilders).toHaveLength(3); // 720p / 480p / 360p rungs
    for (const b of encodeBuilders) {
      const optionLists = b.addOptions.mock.calls.map(
        (call) => call[0] as string[],
      );
      expect(
        optionLists.some(
          (list) =>
            Array.isArray(list) &&
            list.includes('-threads ' + String(FAKE_TRANSCODE_THREADS)),
        ),
      ).toBe(true);
    }

    // The single-frame thumbnail grab (`screenshots()`) finishes in well under
    // a second — it is deliberately NOT capped (no addOptions at all).
    const grabBuilders = builders.filter(
      (b) => b.screenshots.mock.calls.length > 0,
    );
    expect(grabBuilders.length).toBeGreaterThan(0);
    for (const b of grabBuilders) {
      expect(b.addOptions).not.toHaveBeenCalled();
    }
  });

  it('240p source is skipped (below 360p floor)', async () => {
    ffmpegState.probeResult = {
      streams: [
        { codec_type: 'video', width: 426, height: 240, codec_name: 'h264' },
        { codec_type: 'audio' },
      ],
      format: { duration: 10 },
    };
    const asset = makeAsset({ id: 'asset-240' });
    const { repo, updates } = makeRepo(asset);
    const { storage, putStreamCalls } = makeStorage();
    const proc = makeProcessor(repo, storage);

    await proc.process(makeJob(asset) as Parameters<MediaProcessor['process']>[0]);

    expect(putStreamCalls.find((c) => c.key.endsWith('master.m3u8'))).toBeUndefined();
    const skipUpdate = updates.find((u) => u.patch.transcodeStatus === 'skipped');
    expect(skipUpdate).toBeDefined();
    expect(skipUpdate!.patch.status).toBe(MediaAssetStatus.READY);
  });

  it('ffmpeg rung failure sets transcodeStatus=failed', async () => {
    ffmpegState.probeResult = {
      streams: [
        { codec_type: 'video', width: 1920, height: 1080, codec_name: 'h264' },
        { codec_type: 'audio' },
      ],
      format: { duration: 45 },
    };
    // Thumbnail (screenshots) should succeed; fail only the rung save() calls.
    // Simplest: toggle the flag once the first `save()` hits — our mock reads
    // the live flag inside setImmediate, so flip it before process() is awaited
    // but *after* the thumbnail pass. We achieve this by patching through a
    // microtask: fail the FIRST save() outright. The screenshots path uses
    // `.screenshots()` not `.save()`, so it won't trip.
    ffmpegState.failRungs = true;

    const asset = makeAsset({ id: 'asset-fail' });
    const { repo, updates } = makeRepo(asset);
    const { storage } = makeStorage();
    const proc = makeProcessor(repo, storage);

    await proc.process(makeJob(asset) as Parameters<MediaProcessor['process']>[0]);

    const failUpdate = updates.find((u) => u.patch.transcodeStatus === 'failed');
    expect(failUpdate).toBeDefined();
    // Status should be READY so the raw file still plays back as fallback.
    expect(failUpdate!.patch.status).toBe(MediaAssetStatus.READY);
  });

  // ── Stabilization 3.3 — token-mode edge manifests ──

  it('token mode ALSO authors master-token.m3u8 + per-rung playlist-token.m3u8 twins and stamps tokenPlaylistKey', async () => {
    ffmpegState.probeResult = {
      streams: [
        { codec_type: 'video', width: 1280, height: 720, codec_name: 'h264' },
        { codec_type: 'audio' },
      ],
      format: { duration: 30 },
    };
    const asset = makeAsset({ id: 'asset-tok' });
    const { repo, updates } = makeRepo(asset);
    const { storage, putStreamCalls } = makeStorage();
    const proc = makeProcessor(repo, storage, makeEnabledTokenService());

    const result = await proc.process(makeJob(asset) as Parameters<MediaProcessor['process']>[0]);
    expect(result.status).toBe(MediaAssetStatus.READY);

    // The raw manifests are still authored byte-identically…
    expect(putStreamCalls.find((c) => c.key === 'transcoded/asset-tok/master.m3u8')).toBeDefined();
    // …and every twin exists alongside them.
    const twinKeys = putStreamCalls.map((c) => c.key).filter((k) => k.endsWith('-token.m3u8'));
    expect(twinKeys.sort()).toEqual([
      'transcoded/asset-tok/360p/playlist-token.m3u8',
      'transcoded/asset-tok/480p/playlist-token.m3u8',
      'transcoded/asset-tok/720p/playlist-token.m3u8',
      'transcoded/asset-tok/master-token.m3u8',
    ]);

    // Variant twins upload BEFORE the master twin (a fetched master must
    // always resolve its variants).
    const orderedKeys = putStreamCalls.map((c) => c.key);
    const masterTwinIdx = orderedKeys.indexOf('transcoded/asset-tok/master-token.m3u8');
    for (const rung of ['720p', '480p', '360p']) {
      const idx = orderedKeys.indexOf('transcoded/asset-tok/' + rung + '/playlist-token.m3u8');
      expect(idx).toBeGreaterThan(-1);
      expect(idx).toBeLessThan(masterTwinIdx);
    }

    // The master twin's variant lines are ABSOLUTE token URLs of the twins.
    const masterTwin = putStreamCalls.find(
      (c) => c.key === 'transcoded/asset-tok/master-token.m3u8',
    );
    const masterTwinText = masterTwin!.body as string;
    for (const rung of ['720p', '480p', '360p']) {
      expect(masterTwinText).toContain(
        fakeTokenUrl('transcoded/asset-tok/' + rung + '/playlist-token.m3u8'),
      );
    }
    // No relative variant URI survives in the twin.
    for (const line of masterTwinText.split('\n')) {
      if (line.length === 0 || line.startsWith('#')) continue;
      expect(line.startsWith('https://cdn.test/m/')).toBe(true);
    }

    // A rung twin has EVERY segment rewritten to an absolute token URL.
    const rungTwin = putStreamCalls.find(
      (c) => c.key === 'transcoded/asset-tok/720p/playlist-token.m3u8',
    );
    const rungTwinText = rungTwin!.body as string;
    for (let i = 0; i < 3; i++) {
      expect(rungTwinText).toContain(
        fakeTokenUrl(
          'transcoded/asset-tok/720p/segment-' + String(i).padStart(5, '0') + '.ts',
        ),
      );
    }
    for (const line of rungTwinText.split('\n')) {
      if (line.length === 0 || line.startsWith('#')) continue;
      expect(line.startsWith('https://cdn.test/m/')).toBe(true);
    }

    // Persisted renditions carry the all-or-nothing marker; the raw manifest
    // key is unchanged (the twin key is DERIVED, never stored).
    const finalUpdate = updates[updates.length - 1];
    expect(finalUpdate.patch.transcodeStatus).toBe('succeeded');
    expect(finalUpdate.patch.hlsManifestKey).toBe('transcoded/asset-tok/master.m3u8');
    const rens = finalUpdate.patch.renditions as MediaRendition[];
    expect(rens).toHaveLength(3);
    for (const r of rens) {
      expect(r.tokenPlaylistKey).toBe(
        r.playlistKey.replace(/\.m3u8$/, '-token.m3u8'),
      );
    }
  });

  it('presign mode (token disabled) authors NO twins and stamps no marker', async () => {
    ffmpegState.probeResult = {
      streams: [
        { codec_type: 'video', width: 1280, height: 720, codec_name: 'h264' },
        { codec_type: 'audio' },
      ],
      format: { duration: 30 },
    };
    const asset = makeAsset({ id: 'asset-presign' });
    const { repo, updates } = makeRepo(asset);
    const { storage, putStreamCalls } = makeStorage();
    const proc = makeProcessor(repo, storage); // default: MediaTokenService.disabled()

    await proc.process(makeJob(asset) as Parameters<MediaProcessor['process']>[0]);

    expect(putStreamCalls.some((c) => c.key.endsWith('-token.m3u8'))).toBe(false);
    const finalUpdate = updates[updates.length - 1];
    expect(finalUpdate.patch.transcodeStatus).toBe('succeeded');
    const rens = finalUpdate.patch.renditions as MediaRendition[];
    expect(rens.length).toBeGreaterThan(0);
    for (const r of rens) {
      expect(r.tokenPlaylistKey).toBeUndefined();
    }
  });

  it('a twin-upload failure is non-fatal: transcode still succeeds, renditions persist UNMARKED (live-rewrite fallback)', async () => {
    ffmpegState.probeResult = {
      streams: [
        { codec_type: 'video', width: 1280, height: 720, codec_name: 'h264' },
        { codec_type: 'audio' },
      ],
      format: { duration: 30 },
    };
    const asset = makeAsset({ id: 'asset-twinfail' });
    const { repo, updates } = makeRepo(asset);
    const { storage, putStreamCalls } = makeStorage();
    // Fail ONLY the twin uploads — raw manifests + segments still land.
    const realPut = storage.putObjectStream.bind(storage);
    storage.putObjectStream = async (
      key: string,
      body: NodeJS.ReadableStream | Buffer | string,
      contentType: string,
    ): Promise<void> => {
      if (key.endsWith('-token.m3u8')) {
        throw new Error('MinIO down');
      }
      return realPut(key, body, contentType);
    };
    const proc = makeProcessor(repo, storage, makeEnabledTokenService());

    const result = await proc.process(makeJob(asset) as Parameters<MediaProcessor['process']>[0]);
    expect(result.status).toBe(MediaAssetStatus.READY);

    // Raw pipeline unaffected.
    expect(
      putStreamCalls.find((c) => c.key === 'transcoded/asset-twinfail/master.m3u8'),
    ).toBeDefined();
    const finalUpdate = updates[updates.length - 1];
    expect(finalUpdate.patch.transcodeStatus).toBe('succeeded');
    const rens = finalUpdate.patch.renditions as MediaRendition[];
    expect(rens).toHaveLength(3);
    for (const r of rens) {
      expect(r.tokenPlaylistKey).toBeUndefined();
    }
  });

  it('master manifest contains correct RESOLUTION + BANDWIDTH values', () => {
    const renditions: MediaRendition[] = [
      {
        height: 1080,
        width: 1920,
        bitrateKbps: 5000,
        codec: 'avc1.640028',
        playlistKey: 'transcoded/a/1080p/playlist.m3u8',
        segmentCount: 3,
        durationSeconds: 30,
      },
      {
        height: 360,
        width: 640,
        bitrateKbps: 600,
        codec: 'avc1.42e01e',
        playlistKey: 'transcoded/a/360p/playlist.m3u8',
        segmentCount: 3,
        durationSeconds: 30,
      },
    ];
    const withAudio = buildMasterManifest(renditions, true);
    expect(withAudio).toContain('#EXTM3U');
    expect(withAudio).toContain('#EXT-X-VERSION:3');
    expect(withAudio).toContain('BANDWIDTH=5000000');
    expect(withAudio).toContain('BANDWIDTH=600000');
    expect(withAudio).toContain('RESOLUTION=1920x1080');
    expect(withAudio).toContain('RESOLUTION=640x360');
    expect(withAudio).toContain('avc1.640028,mp4a.40.2');
    expect(withAudio).toContain('avc1.42e01e,mp4a.40.2');
    expect(withAudio).toContain('1080p/playlist.m3u8');
    expect(withAudio).toContain('360p/playlist.m3u8');

    const noAudio = buildMasterManifest(renditions, false);
    expect(noAudio).not.toContain('mp4a.40.2');
    expect(noAudio).toContain('CODECS="avc1.640028"');
  });
});

// Sanity: keep fs/tmpdir/join in scope to aid stack-trace readability when
// assertions fail inside the async ffmpeg-mock setImmediate callbacks.
void fs;
void tmpdir;
void join;
