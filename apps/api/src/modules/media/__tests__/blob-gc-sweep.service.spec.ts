import 'reflect-metadata';
import type { Repository } from 'typeorm';
import { BlobGcSweepService } from '../services/blob-gc-sweep.service';
import { MediaCleanupService } from '../services/media-cleanup.service';
import { MediaAsset } from '../entities/media-asset.entity';
import { MediaContent } from '../entities/media-content.entity';
import { MediaCleanupJob } from '../entities/media-cleanup-job.entity';
import { createStorageFixture } from './widget-storage.fixture';

function makeBlob(overrides: Partial<MediaContent> = {}): MediaContent {
  return {
    id: 'blob-1',
    organizationId: 'org-1',
    checksumSha256: 'a'.repeat(64),
    storageKey: 'org/org-1/media/blob-1.png',
    mimeType: 'image/png',
    fileSize: 1024,
    width: 1920,
    height: 1080,
    duration: null,
    thumbnailUrl: 'https://cdn.test/thumbnails/content/blob-1.jpg',
    renditions: [],
    hlsManifestKey: null,
    transcodeStatus: 'skipped',
    optimizedVariants: {
      webp: { 480: 'optimized/content/blob-1/480w.webp' },
      avif: { 480: 'optimized/content/blob-1/480w.avif' },
    },
    status: 'ready',
    lastReferencedAt: new Date('2026-01-01T00:00:00.000Z'),
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  } as unknown as MediaContent;
}

function makeService(candidates: MediaContent[], opts: {
  refsByBlob?: Set<string>; vanished?: Set<string>; deleteThrows?: Set<string>; failedEntries?: MediaAsset[];
} = {}) {
  const f = createStorageFixture();
  f.rows(MediaContent).push(...candidates.filter((blob) => !opts.vanished?.has(blob.id)));
  for (const id of opts.refsByBlob ?? []) {
    f.rows(MediaAsset).push(Object.assign(new MediaAsset(), { id: 'ref-' + id, organizationId: 'org-1', contentId: id }));
  }
  const failed = (opts.failedEntries ?? []).map((entry) => ({ ...entry, organizationId: entry.organizationId ?? 'org-1' }));
  f.rows(MediaAsset).push(...failed);
  const deletedIds: string[] = [];
  f.hooks.beforeContentDelete = (id) => {
    if (opts.deleteThrows?.has(id)) throw new Error('Fixture RESTRICT violation');
    deletedIds.push(id);
  };
  const storageCap = { deleteCalls: [] as string[] };
  const purgeCalls: string[] = [];
  const originalDelete = f.storage.deleteObject.bind(f.storage);
  f.storage.deleteObject = async (key, signal) => { storageCap.deleteCalls.push(key); await originalDelete(key, signal); };
  const originalPurge = f.cdn.purgeRequired.bind(f.cdn);
  f.cdn.purgeRequired = async (key, signal) => { purgeCalls.push(key); await originalPurge(key, signal); };
  const candidateWheres: string[] = [];
  const candidatesQb = {
    where: (clause: string) => { candidateWheres.push(clause); return candidatesQb; },
    andWhere: (clause: string) => { candidateWheres.push(clause); return candidatesQb; },
    getMany: async () => candidates,
  };
  const contentRepo = { createQueryBuilder: () => candidatesQb } as unknown as Repository<MediaContent>;
  const failedEntryDeletes: string[] = [];
  const failedQb = { where: () => failedQb, andWhere: () => failedQb, getMany: async () => failed };
  const assetRepo = {
    createQueryBuilder: () => failedQb,
    delete: async (where: Record<string, unknown>) => {
      failedEntryDeletes.push(String(where.id));
      return f.repo(MediaAsset).delete(where);
    },
  } as unknown as Repository<MediaAsset>;
  const service = new BlobGcSweepService(contentRepo, assetRepo, f.cleanup, f.config, f.sweeps);
  return { service, cleanup: f.cleanup, storageCap, deletedIds, purgeCalls, candidateWheres, failedEntryDeletes, failures: f.failures, jobs: () => f.rows(MediaCleanupJob) };
}

async function sweepAndDrain(service: BlobGcSweepService, cleanup: MediaCleanupService): Promise<number> {
  const retired = await service.sweep();
  await cleanup.sweep();
  return retired;
}

describe('BlobGcSweepService.sweep', () => {
  it('retires the row with a durable outbox before draining objects and CDN purge', async () => {
    const blob = makeBlob();
    const { service, cleanup, storageCap, deletedIds, purgeCalls } = makeService([blob]);

    const reaped = await sweepAndDrain(service, cleanup);

    expect(reaped).toBe(1);
    // Row deleted.
    expect(deletedIds).toEqual(['blob-1']);
    // Object + content-keyed thumbnail (extracted from the URL) + 2 variants.
    expect(storageCap.deleteCalls).toEqual(
      expect.arrayContaining([
        'org/org-1/media/blob-1.png',
        'thumbnails/content/blob-1.jpg',
        'optimized/content/blob-1/480w.webp',
        'optimized/content/blob-1/480w.avif',
      ]),
    );
    // Every deleted object key is purged from the CDN edge (#8).
    expect(purgeCalls).toEqual(
      expect.arrayContaining([
        'org/org-1/media/blob-1.png',
        'thumbnails/content/blob-1.jpg',
      ]),
    );
  });

  it('judges the grace window from last_referenced_at (#5)', async () => {
    const { service, cleanup, candidateWheres } = makeService([]);
    await sweepAndDrain(service, cleanup);
    expect(candidateWheres.some((w) => w.includes('last_referenced_at'))).toBe(true);
    // And NOT created_at (the pre-fix bug).
    expect(candidateWheres.some((w) => w.includes('created_at'))).toBe(false);
  });

  it('does NOT reap a candidate that regained a reference under the lock (#3)', async () => {
    const blob = makeBlob();
    const { service, cleanup, storageCap, deletedIds, purgeCalls } = makeService([blob], {
      refsByBlob: new Set(['blob-1']),
    });

    const reaped = await sweepAndDrain(service, cleanup);

    expect(reaped).toBe(0);
    // No row delete, no object touch, no purge — the bytes are still live.
    expect(deletedIds).toHaveLength(0);
    expect(storageCap.deleteCalls).toHaveLength(0);
    expect(purgeCalls).toHaveLength(0);
  });

  it('aborts (no byte loss) when the row delete throws a RESTRICT violation (#4)', async () => {
    const blob = makeBlob();
    const { service, cleanup, storageCap, purgeCalls } = makeService([blob], {
      deleteThrows: new Set(['blob-1']),
    });

    const reaped = await sweepAndDrain(service, cleanup);

    expect(reaped).toBe(0);
    // The row delete threw → objects/purge never run.
    expect(storageCap.deleteCalls).toHaveLength(0);
    expect(purgeCalls).toHaveLength(0);
  });

  it('skips a candidate whose row vanished before the lock', async () => {
    const blob = makeBlob();
    const { service, cleanup, storageCap, deletedIds } = makeService([blob], {
      vanished: new Set(['blob-1']),
    });

    const reaped = await sweepAndDrain(service, cleanup);

    expect(reaped).toBe(0);
    expect(deletedIds).toHaveLength(0);
    expect(storageCap.deleteCalls).toHaveLength(0);
  });

  it('includes the HLS master + rung playlists for a video blob', async () => {
    const blob = makeBlob({
      mimeType: 'video/mp4',
      thumbnailUrl: null,
      optimizedVariants: null,
      hlsManifestKey: 'transcoded/content/blob-1/master.m3u8',
      renditions: [
        {
          height: 720,
          width: 1280,
          bitrateKbps: 2500,
          codec: 'avc1',
          playlistKey: 'transcoded/content/blob-1/720p/playlist.m3u8',
          segmentCount: 3,
          durationSeconds: 18,
        },
      ],
    });
    const { service, cleanup, storageCap } = makeService([blob]);

    await sweepAndDrain(service, cleanup);

    expect(storageCap.deleteCalls).toEqual(
      expect.arrayContaining([
        'org/org-1/media/blob-1.png',
        'transcoded/content/blob-1/master.m3u8',
        'transcoded/content/blob-1/720p/playlist.m3u8',
        // Stabilization 3.3 — the DERIVED token-mode twins are reaped (and
        // edge-purged) too; deleting a never-authored twin is a no-op.
        'transcoded/content/blob-1/master-token.m3u8',
        'transcoded/content/blob-1/720p/playlist-token.m3u8',
      ]),
    );
  });

  it('retires the row but retains its outbox when an object delete fails', async () => {
    const blob = makeBlob({ thumbnailUrl: null, optimizedVariants: null });
    const { service, cleanup, deletedIds, failures, jobs } = makeService([blob]);
    // Force the object delete to throw.
    failures.delete.add('*');

    const reaped = await sweepAndDrain(service, cleanup);

    expect(reaped).toBe(1);
    expect(deletedIds).toEqual(['blob-1']);
    expect(jobs()).toHaveLength(1);
  });

  it('does nothing when there are no candidates', async () => {
    const { service, cleanup, storageCap, deletedIds } = makeService([]);
    const reaped = await sweepAndDrain(service, cleanup);
    expect(reaped).toBe(0);
    expect(storageCap.deleteCalls).toHaveLength(0);
    expect(deletedIds).toHaveLength(0);
  });

  it('reaps terminally-FAILED entries so their blobs become reclaimable (#16)', async () => {
    const failedEntry = { id: 'failed-entry-1' } as unknown as MediaAsset;
    const { service, cleanup, failedEntryDeletes } = makeService([], {
      failedEntries: [failedEntry],
    });

    await sweepAndDrain(service, cleanup);

    // The FAILED entry (the only thing pinning its blob) is deleted, leaving the
    // blob a true orphan the standard reaper reclaims on a later pass.
    expect(failedEntryDeletes).toEqual(['failed-entry-1']);
  });

  it('guards against overlapping ticks', async () => {
    const { service, cleanup } = makeService([makeBlob()]);
    // Mark as running; a second concurrent tick must short-circuit to 0.
    (service as unknown as { running: boolean }).running = true;
    const reaped = await sweepAndDrain(service, cleanup);
    expect(reaped).toBe(0);
  });
});
