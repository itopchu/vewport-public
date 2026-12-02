import 'reflect-metadata';
import type { Job } from 'bullmq';
import type { ObjectLiteral, Repository } from 'typeorm';

// ─── sharp mock ──────────────────────────────────────────────────────
// Installed BEFORE the processor is imported. The processor only uses the
// `resize().jpeg().toBuffer()` chain, so the mock is a minimal fluent
// builder whose `toBuffer()` resolves a fixed byte buffer.
jest.mock('sharp', () => {
  interface SharpBuilder {
    resize: () => SharpBuilder;
    jpeg: () => SharpBuilder;
    toBuffer: () => Promise<Buffer>;
  }
  const builder: SharpBuilder = {
    resize: jest.fn((): SharpBuilder => builder),
    jpeg: jest.fn((): SharpBuilder => builder),
    toBuffer: jest.fn(async (): Promise<Buffer> => Buffer.from([0xff, 0xd8, 0xff])),
  };
  return { __esModule: true, default: jest.fn(() => builder) };
});

import {
  normalizeThumbnailJobData,
  type ThumbnailEntityKind,
  type ThumbnailJobData,
} from '../thumbnail.constants';
import type { ThumbnailStorage } from '../storage/thumbnail-storage.interface';
import { ThumbnailProcessor } from '../thumbnail.processor';
import type { Composition } from '../../modules/compositions/entities/composition.entity';
import type { Design } from '../../modules/designs/entities/design.entity';
import type { VideoWall } from '../../modules/video-walls/entities/video-wall.entity';

/** Records the count() / update() calls a fake repo received. */
interface RepoCalls {
  counts: Array<{ id: string; organizationId: string }>;
  updates: Array<{
    where: { id: string; organizationId: string };
    patch: { thumbnailUrl: string };
  }>;
}

function makeRepo(exists: boolean): { repo: Repository<ObjectLiteral>; calls: RepoCalls } {
  const calls: RepoCalls = { counts: [], updates: [] };
  const repo = {
    count: jest.fn(
      async (args: { where: { id: string; organizationId: string } }) => {
        calls.counts.push(args.where);
        return exists ? 1 : 0;
      },
    ),
    update: jest.fn(
      async (
        where: { id: string; organizationId: string },
        patch: { thumbnailUrl: string },
      ) => {
        calls.updates.push({ where, patch });
        return { affected: 1 };
      },
    ),
  } as unknown as Repository<ObjectLiteral>;
  return { repo, calls };
}

interface StorageCalls {
  puts: Array<{ entityId: string; kind: ThumbnailEntityKind | undefined }>;
}

function makeStorage(): { storage: ThumbnailStorage; calls: StorageCalls } {
  const calls: StorageCalls = { puts: [] };
  const storage: ThumbnailStorage = {
    async put(entityId, _bytes, _contentType, kind) {
      calls.puts.push({ entityId, kind });
      const sub = kind === undefined || kind === 'design' ? '' : kind + '/';
      return '/uploads/thumbnails/' + sub + entityId + '.jpg';
    },
    async remove() {
      /* no-op */
    },
  };
  return { storage, calls };
}

interface Harness {
  processor: ThumbnailProcessor;
  design: RepoCalls;
  composition: RepoCalls;
  videoWall: RepoCalls;
  storage: StorageCalls;
}

function makeHarness(exists = true): Harness {
  const design = makeRepo(exists);
  const composition = makeRepo(exists);
  const videoWall = makeRepo(exists);
  const storage = makeStorage();
  const processor = new ThumbnailProcessor(
    design.repo as unknown as Repository<Design>,
    composition.repo as unknown as Repository<Composition>,
    videoWall.repo as unknown as Repository<VideoWall>,
    storage.storage,
  );
  return {
    processor,
    design: design.calls,
    composition: composition.calls,
    videoWall: videoWall.calls,
    storage: storage.calls,
  };
}

function makeJob(data: Partial<ThumbnailJobData> & { designId?: string }): Job<ThumbnailJobData> {
  return {
    id: 'job-1',
    data: {
      organizationId: 'org-1',
      pngBytesBase64: 'cG5n',
      ...data,
    } as ThumbnailJobData,
  } as Job<ThumbnailJobData>;
}

describe('normalizeThumbnailJobData', () => {
  it('passes through a fully-specified payload', () => {
    expect(
      normalizeThumbnailJobData({
        entityKind: 'composition',
        entityId: 'comp-1',
        organizationId: 'org-1',
        pngBytesBase64: 'x',
      }),
    ).toEqual({
      entityKind: 'composition',
      entityId: 'comp-1',
      organizationId: 'org-1',
      pngBytesBase64: 'x',
    });
  });

  it('folds a legacy designId-only payload into entityKind=design', () => {
    expect(
      normalizeThumbnailJobData({
        designId: 'design-9',
        organizationId: 'org-1',
        pngBytesBase64: 'x',
      }),
    ).toEqual({
      entityKind: 'design',
      entityId: 'design-9',
      organizationId: 'org-1',
      pngBytesBase64: 'x',
    });
  });

  it('throws on a payload missing both entityId and designId', () => {
    expect(() =>
      normalizeThumbnailJobData({
        organizationId: 'org-1',
        pngBytesBase64: 'x',
      }),
    ).toThrow(/Malformed/);
  });
});

describe('ThumbnailProcessor table routing', () => {
  it('updates the designs table for a design job and keys storage flat', async () => {
    const h = makeHarness();
    await h.processor.process(
      makeJob({ entityKind: 'design', entityId: 'design-1' }),
    );

    expect(h.design.updates).toHaveLength(1);
    expect(h.design.updates[0]?.where).toEqual({
      id: 'design-1',
      organizationId: 'org-1',
    });
    expect(h.composition.updates).toHaveLength(0);
    expect(h.videoWall.updates).toHaveLength(0);
    // Design keeps the legacy flat key.
    expect(h.storage.puts[0]).toEqual({ entityId: 'design-1', kind: 'design' });
    expect(h.design.updates[0]?.patch.thumbnailUrl).toBe(
      '/uploads/thumbnails/design-1.jpg',
    );
  });

  it('updates the compositions table and namespaces storage', async () => {
    const h = makeHarness();
    const result = await h.processor.process(
      makeJob({ entityKind: 'composition', entityId: 'comp-1' }),
    );

    expect(h.composition.updates).toHaveLength(1);
    expect(h.design.updates).toHaveLength(0);
    expect(h.videoWall.updates).toHaveLength(0);
    expect(h.storage.puts[0]).toEqual({
      entityId: 'comp-1',
      kind: 'composition',
    });
    expect(result.thumbnailUrl).toBe(
      '/uploads/thumbnails/composition/comp-1.jpg',
    );
  });

  it('updates the video_walls table and namespaces storage', async () => {
    const h = makeHarness();
    const result = await h.processor.process(
      makeJob({ entityKind: 'videowall', entityId: 'wall-1' }),
    );

    expect(h.videoWall.updates).toHaveLength(1);
    expect(h.design.updates).toHaveLength(0);
    expect(h.composition.updates).toHaveLength(0);
    expect(result.thumbnailUrl).toBe(
      '/uploads/thumbnails/videowall/wall-1.jpg',
    );
  });

  it('routes a legacy designId-only job to the designs table', async () => {
    const h = makeHarness();
    await h.processor.process(makeJob({ designId: 'design-legacy' }));

    expect(h.design.updates[0]?.where.id).toBe('design-legacy');
    expect(h.storage.puts[0]?.kind).toBe('design');
  });

  it('drops the job (no update, no storage) when the target row is gone', async () => {
    const h = makeHarness(false);
    const result = await h.processor.process(
      makeJob({ entityKind: 'composition', entityId: 'gone' }),
    );

    expect(result.thumbnailUrl).toBe('');
    expect(h.composition.updates).toHaveLength(0);
    expect(h.storage.puts).toHaveLength(0);
  });
});
