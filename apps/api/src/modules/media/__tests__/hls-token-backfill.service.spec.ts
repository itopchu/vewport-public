import 'reflect-metadata';
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { FindManyOptions, Repository } from 'typeorm';
import type { MediaRendition } from '@vewport/shared-types';
import { HlsTokenBackfillService } from '../services/hls-token-backfill.service';
import { MediaTokenService } from '../services/media-token.service';
import type { MediaAsset } from '../entities/media-asset.entity';
import type { MediaContent } from '../entities/media-content.entity';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';

/**
 * Admin HLS token-twin backfill — the legacy-asset sweep that mirrors
 * `MediaProcessor.authorTokenManifests` (same pure tokenize transforms, same
 * ALL-OR-NOTHING `tokenPlaylistKey` marker contract), reading the raw
 * manifests back from storage instead of memory.
 *
 * Hand-rolled stateful mocks (blob-gc-sweep spec pattern): the repo mocks
 * apply the intended query semantics (status/manifest filters, contentId
 * NULL) over in-memory rows AND apply `update()` patches to them, so the
 * post-run `remaining` count reflects what a re-scan would really see. The
 * deterministic fake tokenUrl mirrors the media.processor.video-ladder spec.
 */

/** Deterministic fake of MediaTokenService.tokenUrl (22-char fake token). */
function fakeTokenUrl(key: string): string {
  return 'https://cdn.test/m/' + 'T'.repeat(22) + '/' + key;
}

function makeEnabledTokenService(): MediaTokenService {
  return {
    isEnabled: (): boolean => true,
    tokenUrl: (key: string): string => fakeTokenUrl(key),
  } as unknown as MediaTokenService;
}

function makeDisabledTokenService(): MediaTokenService {
  return {
    isEnabled: (): boolean => false,
  } as unknown as MediaTokenService;
}

const MASTER_RAW = [
  '#EXTM3U',
  '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720',
  '720p/playlist.m3u8',
  '',
].join('\n');

const VARIANT_RAW = [
  '#EXTM3U',
  '#EXTINF:6.000,',
  'segment-00000.ts',
  '#EXT-X-ENDLIST',
  '',
].join('\n');

function makeRendition(prefix: string, marked = false): MediaRendition {
  return {
    height: 720,
    width: 1280,
    bitrateKbps: 2500,
    codec: 'avc1',
    playlistKey: prefix + '/720p/playlist.m3u8',
    segmentCount: 1,
    durationSeconds: 6,
    ...(marked ? { tokenPlaylistKey: prefix + '/720p/playlist-token.m3u8' } : {}),
  };
}

function makeBlobRow(
  id: string,
  opts: { marked?: boolean; renditions?: MediaRendition[] } = {},
): MediaContent {
  const prefix = 'transcoded/content/' + id;
  return {
    id,
    organizationId: 'org-1',
    renditions: opts.renditions ?? [makeRendition(prefix, opts.marked === true)],
    hlsManifestKey: prefix + '/master.m3u8',
    transcodeStatus: 'succeeded',
  } as unknown as MediaContent;
}

function makeLegacyAsset(
  id: string,
  opts: { marked?: boolean } = {},
): MediaAsset {
  const prefix = 'transcoded/' + id;
  return {
    id,
    organizationId: 'org-1',
    contentId: null,
    renditions: [makeRendition(prefix, opts.marked === true)],
    hlsManifestKey: prefix + '/master.m3u8',
    transcodeStatus: 'succeeded',
  } as unknown as MediaAsset;
}

/** Bytes for every raw manifest a candidate needs, keyed by object key. */
function bytesFor(rows: Array<MediaContent | MediaAsset>): Record<string, string> {
  const bytes: Record<string, string> = {};
  for (const row of rows) {
    if (row.hlsManifestKey) bytes[row.hlsManifestKey] = MASTER_RAW;
    for (const r of row.renditions ?? []) {
      bytes[r.playlistKey] = VARIANT_RAW;
    }
  }
  return bytes;
}

interface UpdateCall {
  criteria: Record<string, unknown>;
  patch: { renditions: MediaRendition[] };
}

function makeService(opts: {
  blobs?: MediaContent[];
  assets?: MediaAsset[];
  objectBytes?: Record<string, string>;
  /** keys whose putObjectStream throws */
  putFailures?: Set<string>;
  token?: MediaTokenService;
}): {
  service: HlsTokenBackfillService;
  putCalls: Array<{ key: string; body: string }>;
  getCalls: string[];
  contentUpdates: UpdateCall[];
  assetUpdates: UpdateCall[];
} {
  const blobs = opts.blobs ?? [];
  const assets = opts.assets ?? [];
  const objectBytes = opts.objectBytes ?? {};
  const putFailures = opts.putFailures ?? new Set<string>();
  const putCalls: Array<{ key: string; body: string }> = [];
  const getCalls: string[] = [];
  const contentUpdates: UpdateCall[] = [];
  const assetUpdates: UpdateCall[] = [];

  const contentRepo: Partial<Repository<MediaContent>> = {
    find: (async (options?: FindManyOptions<MediaContent>) => {
      // Page 2+ carries an id cursor; test datasets fit one page.
      const where = (options?.where ?? {}) as Record<string, unknown>;
      if ('id' in where) return [];
      return blobs.filter(
        (b) => b.transcodeStatus === 'succeeded' && b.hlsManifestKey !== null,
      );
    }) as Repository<MediaContent>['find'],
    update: (async (
      criteria: Record<string, unknown>,
      patch: { renditions: MediaRendition[] },
    ) => {
      contentUpdates.push({ criteria, patch });
      for (const b of blobs) {
        if (
          b.id === criteria.id &&
          b.organizationId === criteria.organizationId &&
          b.transcodeStatus === criteria.transcodeStatus
        ) {
          b.renditions = patch.renditions;
        }
      }
      return { affected: 1 };
    }) as unknown as Repository<MediaContent>['update'],
  };

  const assetRepo: Partial<Repository<MediaAsset>> = {
    find: (async (options?: FindManyOptions<MediaAsset>) => {
      const where = (options?.where ?? {}) as Record<string, unknown>;
      if ('id' in where && 'contentId' in where) {
        // keyset page 2+ of the legacy scan — datasets fit one page.
        return [];
      }
      return assets.filter(
        (a) =>
          a.contentId === null &&
          a.transcodeStatus === 'succeeded' &&
          a.hlsManifestKey !== null,
      );
    }) as Repository<MediaAsset>['find'],
    update: (async (
      criteria: Record<string, unknown>,
      patch: { renditions: MediaRendition[] },
    ) => {
      assetUpdates.push({ criteria, patch });
      for (const a of assets) {
        const matchesLegacy =
          'id' in criteria &&
          a.id === criteria.id &&
          a.organizationId === criteria.organizationId &&
          a.transcodeStatus === criteria.transcodeStatus;
        const matchesLinked =
          'contentId' in criteria &&
          a.contentId === criteria.contentId &&
          a.organizationId === criteria.organizationId &&
          a.transcodeStatus === criteria.transcodeStatus;
        if (matchesLegacy || matchesLinked) {
          a.renditions = patch.renditions;
        }
      }
      return { affected: 1 };
    }) as unknown as Repository<MediaAsset>['update'],
  };

  const storage: Partial<MediaStorage> = {
    async getObject(key: string): Promise<Buffer> {
      getCalls.push(key);
      const text = objectBytes[key];
      if (text === undefined) {
        throw new Error('NoSuchKey: ' + key);
      }
      return Buffer.from(text, 'utf-8');
    },
    async putObjectStream(
      key: string,
      body: NodeJS.ReadableStream | Buffer | string,
      _contentType: string,
    ): Promise<void> {
      if (putFailures.has(key)) {
        throw new Error('MinIO down: ' + key);
      }
      putCalls.push({ key, body: String(body) });
    },
  };

  const service = new HlsTokenBackfillService(
    contentRepo as Repository<MediaContent>,
    assetRepo as Repository<MediaAsset>,
    storage as MediaStorage,
    opts.token ?? makeEnabledTokenService(),
  );
  return { service, putCalls, getCalls, contentUpdates, assetUpdates };
}

describe('HlsTokenBackfillService.backfill', () => {
  it('throws BadRequest when MEDIA_DELIVERY=token is not enabled', async () => {
    const { service } = makeService({ token: makeDisabledTokenService() });
    await expect(service.backfill()).rejects.toBeInstanceOf(BadRequestException);
  });

  it('throws Conflict when a run is already in progress (running guard)', async () => {
    const { service } = makeService({});
    (service as unknown as { running: boolean }).running = true;
    await expect(service.backfill()).rejects.toBeInstanceOf(ConflictException);
  });

  it('skips assets whose renditions all carry tokenPlaylistKey (idempotency)', async () => {
    const marked = makeBlobRow('blob-1', { marked: true });
    const { service, putCalls, contentUpdates, assetUpdates } = makeService({
      blobs: [marked],
      objectBytes: bytesFor([marked]),
    });

    const result = await service.backfill();

    expect(result).toMatchObject({
      examined: 0,
      authored: 0,
      skipped: 1,
      failed: 0,
      remaining: 0,
      dryRun: false,
    });
    expect(putCalls).toHaveLength(0);
    expect(contentUpdates).toHaveLength(0);
    expect(assetUpdates).toHaveLength(0);
  });

  it('authors rung twins BEFORE the master twin with the pinned tokenized bytes, then persists the marker (blob dual-write, org-scoped)', async () => {
    const blob = makeBlobRow('blob-1');
    const linkedEntry = {
      id: 'entry-1',
      organizationId: 'org-1',
      contentId: 'blob-1',
      renditions: blob.renditions.map((r) => ({ ...r })),
      hlsManifestKey: blob.hlsManifestKey,
      transcodeStatus: 'succeeded',
    } as unknown as MediaAsset;
    const { service, putCalls, contentUpdates, assetUpdates } = makeService({
      blobs: [blob],
      assets: [linkedEntry],
      objectBytes: bytesFor([blob]),
    });

    const result = await service.backfill();

    expect(result).toMatchObject({ examined: 1, authored: 1, failed: 0, remaining: 0 });

    // Rung twin uploads BEFORE the master twin.
    const keys = putCalls.map((c) => c.key);
    expect(keys).toEqual([
      'transcoded/content/blob-1/720p/playlist-token.m3u8',
      'transcoded/content/blob-1/master-token.m3u8',
    ]);

    // Twin bytes: every child URI is an ABSOLUTE token URL (same pure
    // transforms the media worker uses — byte-identical output).
    const rungTwin = putCalls[0]!.body;
    expect(rungTwin).toContain(
      fakeTokenUrl('transcoded/content/blob-1/720p/segment-00000.ts'),
    );
    const masterTwin = putCalls[1]!.body;
    expect(masterTwin).toContain(
      fakeTokenUrl('transcoded/content/blob-1/720p/playlist-token.m3u8'),
    );
    for (const line of masterTwin.split('\n')) {
      if (line.length === 0 || line.startsWith('#')) continue;
      expect(line.startsWith('https://cdn.test/m/')).toBe(true);
    }

    // Marker persisted on the canonical blob row AND the denormalized entry
    // copy — both WHEREs org-scoped and re-checking transcode_status.
    expect(contentUpdates).toEqual([
      {
        criteria: {
          id: 'blob-1',
          organizationId: 'org-1',
          transcodeStatus: 'succeeded',
        },
        patch: {
          renditions: [
            expect.objectContaining({
              tokenPlaylistKey: 'transcoded/content/blob-1/720p/playlist-token.m3u8',
            }),
          ],
        },
      },
    ]);
    expect(assetUpdates).toEqual([
      {
        criteria: {
          contentId: 'blob-1',
          organizationId: 'org-1',
          transcodeStatus: 'succeeded',
        },
        patch: {
          renditions: [
            expect.objectContaining({
              tokenPlaylistKey: 'transcoded/content/blob-1/720p/playlist-token.m3u8',
            }),
          ],
        },
      },
    ]);
  });

  it('a mid-asset failure leaves THAT asset unmarked and continues the batch', async () => {
    const broken = makeBlobRow('blob-broken');
    const healthy = makeBlobRow('blob-healthy');
    const bytes = bytesFor([broken, healthy]);
    // The broken asset's raw MASTER manifest is missing on disk (getObject
    // 404s) — its rung twin may already be uploaded, but the marker must not
    // persist and the batch must continue.
    delete bytes[broken.hlsManifestKey!];
    const { service, contentUpdates } = makeService({
      blobs: [broken, healthy],
      objectBytes: bytes,
    });

    const result = await service.backfill();

    expect(result).toMatchObject({
      examined: 2,
      authored: 1,
      failed: 1,
      remaining: 1,
    });
    // Only the healthy asset got its marker persisted.
    expect(contentUpdates).toHaveLength(1);
    expect(contentUpdates[0]!.criteria.id).toBe('blob-healthy');
    // The broken one stays a candidate for the next run.
    expect(broken.renditions[0]!.tokenPlaylistKey).toBeUndefined();
  });

  it('legacy content_id-NULL assets update the single media_assets row', async () => {
    const legacy = makeLegacyAsset('asset-old');
    const { service, putCalls, contentUpdates, assetUpdates } = makeService({
      assets: [legacy],
      objectBytes: bytesFor([legacy]),
    });

    const result = await service.backfill();

    expect(result).toMatchObject({ examined: 1, authored: 1, remaining: 0 });
    expect(putCalls.map((c) => c.key)).toEqual([
      'transcoded/asset-old/720p/playlist-token.m3u8',
      'transcoded/asset-old/master-token.m3u8',
    ]);
    expect(contentUpdates).toHaveLength(0);
    expect(assetUpdates).toEqual([
      {
        criteria: {
          id: 'asset-old',
          organizationId: 'org-1',
          transcodeStatus: 'succeeded',
        },
        patch: {
          renditions: [
            expect.objectContaining({
              tokenPlaylistKey: 'transcoded/asset-old/720p/playlist-token.m3u8',
            }),
          ],
        },
      },
    ]);
  });

  it('dryRun scans and counts but performs NO puts and NO updates', async () => {
    const blob = makeBlobRow('blob-1');
    const legacy = makeLegacyAsset('asset-old');
    const { service, putCalls, getCalls, contentUpdates, assetUpdates } = makeService({
      blobs: [blob],
      assets: [legacy],
      objectBytes: bytesFor([blob, legacy]),
    });

    const result = await service.backfill({ dryRun: true });

    expect(result).toMatchObject({
      examined: 2,
      authored: 0,
      failed: 0,
      remaining: 2,
      dryRun: true,
    });
    expect(getCalls).toHaveLength(0);
    expect(putCalls).toHaveLength(0);
    expect(contentUpdates).toHaveLength(0);
    expect(assetUpdates).toHaveLength(0);
  });

  it('respects the batch limit and reports the rest as remaining', async () => {
    const blobs = [makeBlobRow('blob-a'), makeBlobRow('blob-b'), makeBlobRow('blob-c')];
    const { service } = makeService({
      blobs,
      objectBytes: bytesFor(blobs),
    });

    const result = await service.backfill({ limit: 2 });

    expect(result).toMatchObject({ examined: 2, authored: 2, remaining: 1 });
    // The next run converges to zero.
    const second = await service.backfill({ limit: 2 });
    expect(second).toMatchObject({ examined: 1, authored: 1, remaining: 0 });
  });
});
