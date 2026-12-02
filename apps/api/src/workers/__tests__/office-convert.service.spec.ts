import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

// ─── sharp mock ──────────────────────────────────────────────────────
// Installed BEFORE OfficeConversionService is imported — its source-thumbnail
// path runs `sharp(page1).resize({width, withoutEnlargement}).jpeg().toBuffer()`.
// assembleDeck itself never touches sharp.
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
      toBuffer: async () => Buffer.from('office-thumb-jpeg'),
    };
    return chain;
  });
  (factory as unknown as { __state: typeof state }).__state = state;
  return { __esModule: true, default: factory };
});

import sharp from 'sharp';
import {
  CompositionStatus,
  ImportSource,
  MediaAssetStatus,
  MediaType,
} from '@vewport/shared-types';
import type { MediaAsset } from '../../modules/media/entities/media-asset.entity';
import { OfficeConversionService } from '../office-convert.service';
import { readPngDimensions } from '../office-rasterizer';

const sharpState = (sharp as unknown as {
  __state: {
    resizeCalls: Array<{ width?: number; withoutEnlargement?: boolean }>;
  };
}).__state;

/**
 * P1b — office deck assembly. The headless rasterization (LibreOffice +
 * poppler) is dark/binary-driven and out of scope here; this targets the
 * DB-side assembly (`assembleDeck`) with repo + storage fakes — the valuable,
 * non-binary logic that turns N page PNGs into media + compositions + a
 * playlist.
 */

/** A minimal valid 24-byte PNG (just the signature + IHDR) sized w×h. */
function pngOf(width: number, height: number): Buffer {
  const buf = Buffer.alloc(24);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

interface SavedRow {
  id?: string;
  [key: string]: unknown;
}

function fakeRepo(rows: SavedRow[]) {
  return {
    create: (obj: SavedRow): SavedRow => ({ ...obj }),
    save: async (obj: SavedRow): Promise<SavedRow> => {
      const saved = { ...obj, id: obj.id ?? randomUUID() };
      rows.push(saved);
      return saved;
    },
    update: async (): Promise<{ affected: number }> => ({ affected: 1 }),
    findOne: async (): Promise<SavedRow | null> => null,
  };
}

describe('readPngDimensions', () => {
  it('reads width/height from the IHDR chunk', () => {
    expect(readPngDimensions(pngOf(1280, 720))).toEqual({
      width: 1280,
      height: 720,
    });
  });
  it('returns null for a non-PNG buffer', () => {
    expect(readPngDimensions(Buffer.from('not a png at all'))).toBeNull();
  });
});

function fakeRedis(): { publish: () => Promise<number> } {
  return { publish: async () => 1 };
}

describe('OfficeConversionService.assembleDeck', () => {
  it('creates one IMAGE media + one composition per page and a playlist of items', async () => {
    const mediaRows: SavedRow[] = [];
    const compRows: SavedRow[] = [];
    const playlistRows: SavedRow[] = [];
    const itemRows: SavedRow[] = [];
    const putCalls: Array<{ key: string; type: string }> = [];

    const storage = {
      putObject: async (key: string, _b: Buffer, type: string) => {
        putCalls.push({ key, type });
        return { url: 'https://cdn/' + key, storageKey: key };
      },
    };

    const contentRows: SavedRow[] = [];
    const service = new OfficeConversionService(
      fakeRepo(mediaRows) as never,
      fakeRepo(contentRows) as never,
      fakeRepo(compRows) as never,
      fakeRepo(playlistRows) as never,
      fakeRepo(itemRows) as never,
      storage as never,
      fakeRedis() as never,
    );

    const result = await service.assembleDeck({
      organizationId: 'org-1',
      uploadedByUserId: 'user-1',
      sourceMediaId: 'doc-1',
      deckName: 'Q3 Review',
      pages: [pngOf(1920, 1080), pngOf(1600, 900)],
      pageSeconds: 8,
    });

    // 2 page PNGs uploaded as image/png.
    expect(putCalls).toHaveLength(2);
    expect(putCalls[0]?.type).toBe('image/png');
    expect(putCalls[0]?.key).toContain('org/org-1/office/doc-1/page-1.png');

    // 2 IMAGE media rows, tagged with office provenance + per-page import refs.
    expect(mediaRows).toHaveLength(2);
    expect(mediaRows[0]?.mediaType).toBe(MediaType.IMAGE);
    expect(mediaRows[0]?.status).toBe(MediaAssetStatus.READY);
    expect(mediaRows[0]?.importSource).toBe(ImportSource.OFFICE);
    expect(mediaRows[0]?.importRef).toBe('doc-1:0');
    expect(mediaRows[1]?.importRef).toBe('doc-1:1');
    expect(mediaRows[0]?.width).toBe(1920);
    expect(mediaRows[1]?.width).toBe(1600);
    // Per-page checksums must differ (no org-checksum unique collision).
    expect(mediaRows[0]?.checksumSha256).not.toBe(mediaRows[1]?.checksumSha256);

    // 2 single-image compositions, canvas = page size, one media placement.
    expect(compRows).toHaveLength(2);
    expect(compRows[0]?.status).toBe(CompositionStatus.PUBLISHED);
    expect(compRows[0]?.canvasW).toBe(1920);
    const placements = compRows[0]?.placements as Array<{
      content: { kind: string; mediaAssetId: string };
      fitMode: string;
    }>;
    expect(placements).toHaveLength(1);
    expect(placements[0]?.content.kind).toBe('media');
    expect(placements[0]?.content.mediaAssetId).toBe(mediaRows[0]?.id);
    expect(placements[0]?.fitMode).toBe('contain');

    // 1 playlist with 2 ordered items at the per-page duration.
    expect(playlistRows).toHaveLength(1);
    expect(playlistRows[0]?.name).toBe('Q3 Review');
    expect(playlistRows[0]?.itemCount).toBe(2);
    expect(playlistRows[0]?.totalDurationSeconds).toBe(16);
    expect(itemRows).toHaveLength(2);
    expect(itemRows[0]?.position).toBe(0);
    expect(itemRows[1]?.position).toBe(1);
    expect(itemRows[0]?.durationSecondsOverride).toBe(8);
    expect(itemRows[0]?.compositionId).toBe(compRows[0]?.id);

    expect(result.pageCount).toBe(2);
    expect(result.playlistId).toBe(playlistRows[0]?.id);
  });

  it('throws on zero pages', async () => {
    const service = new OfficeConversionService(
      fakeRepo([]) as never,
      fakeRepo([]) as never,
      fakeRepo([]) as never,
      fakeRepo([]) as never,
      fakeRepo([]) as never,
      { putObject: async () => ({ url: '', storageKey: '' }) } as never,
      fakeRedis() as never,
    );
    await expect(
      service.assembleDeck({
        organizationId: 'org-1',
        uploadedByUserId: 'user-1',
        sourceMediaId: 'doc-1',
        deckName: 'Empty',
        pages: [],
        pageSeconds: 8,
      }),
    ).rejects.toThrow(/zero pages/);
  });
});

describe('OfficeConversionService.writeSourceThumbnail', () => {
  interface UpdateCall {
    where: Record<string, string>;
    patch: Record<string, unknown>;
  }

  function trackingRepo(updates: UpdateCall[]) {
    return {
      update: async (
        where: Record<string, string>,
        patch: Record<string, unknown>,
      ): Promise<{ affected: number }> => {
        updates.push({ where, patch });
        return { affected: 1 };
      },
    };
  }

  function makeService(opts: {
    mediaUpdates: UpdateCall[];
    contentUpdates: UpdateCall[];
    putCalls: Array<{ key: string; type: string }>;
    putFails?: boolean;
  }): OfficeConversionService {
    const storage = {
      putObject: async (key: string, _b: Buffer, type: string) => {
        if (opts.putFails) throw new Error('MinIO down');
        opts.putCalls.push({ key, type });
        return { url: 'https://cdn/' + key, storageKey: key };
      },
    };
    return new OfficeConversionService(
      trackingRepo(opts.mediaUpdates) as never,
      trackingRepo(opts.contentUpdates) as never,
      fakeRepo([]) as never,
      fakeRepo([]) as never,
      fakeRepo([]) as never,
      storage as never,
      fakeRedis() as never,
    );
  }

  function sourceAsset(overrides: Partial<MediaAsset> = {}): MediaAsset {
    return {
      id: 'doc-1',
      organizationId: 'org-1',
      contentId: 'blob-doc-1',
      ...overrides,
    } as unknown as MediaAsset;
  }

  beforeEach(() => {
    sharpState.resizeCalls = [];
  });

  it('blob-backed source: authors a 640px-capped JPEG at the content key and syncs blob + every linked entry, org-scoped', async () => {
    const mediaUpdates: UpdateCall[] = [];
    const contentUpdates: UpdateCall[] = [];
    const putCalls: Array<{ key: string; type: string }> = [];
    const service = makeService({ mediaUpdates, contentUpdates, putCalls });

    await service.writeSourceThumbnail(
      'org-1',
      sourceAsset(),
      pngOf(1920, 1080),
    );

    expect(putCalls).toEqual([
      { key: 'thumbnails/content/blob-doc-1.jpg', type: 'image/jpeg' },
    ]);
    // min(source, 640) — never upscaled (same spec as the image pipeline).
    expect(sharpState.resizeCalls).toEqual([
      { width: 640, withoutEnlargement: true },
    ]);
    expect(contentUpdates).toEqual([
      {
        where: { id: 'blob-doc-1', organizationId: 'org-1' },
        patch: { thumbnailUrl: 'https://cdn/thumbnails/content/blob-doc-1.jpg' },
      },
    ]);
    expect(mediaUpdates).toEqual([
      {
        where: { contentId: 'blob-doc-1', organizationId: 'org-1' },
        patch: { thumbnailUrl: 'https://cdn/thumbnails/content/blob-doc-1.jpg' },
      },
    ]);
  });

  it('legacy (no blob) source: entry-keyed thumbnail, single org-scoped entry update', async () => {
    const mediaUpdates: UpdateCall[] = [];
    const contentUpdates: UpdateCall[] = [];
    const putCalls: Array<{ key: string; type: string }> = [];
    const service = makeService({ mediaUpdates, contentUpdates, putCalls });

    await service.writeSourceThumbnail(
      'org-1',
      sourceAsset({ contentId: null } as never),
      pngOf(1280, 720),
    );

    expect(putCalls).toEqual([
      { key: 'thumbnails/media/doc-1.jpg', type: 'image/jpeg' },
    ]);
    expect(contentUpdates).toHaveLength(0);
    expect(mediaUpdates).toEqual([
      {
        where: { id: 'doc-1', organizationId: 'org-1' },
        patch: { thumbnailUrl: 'https://cdn/thumbnails/media/doc-1.jpg' },
      },
    ]);
  });

  it('a storage failure is swallowed (best-effort) — no throw, no partial DB write', async () => {
    const mediaUpdates: UpdateCall[] = [];
    const contentUpdates: UpdateCall[] = [];
    const service = makeService({
      mediaUpdates,
      contentUpdates,
      putCalls: [],
      putFails: true,
    });

    await expect(
      service.writeSourceThumbnail('org-1', sourceAsset(), pngOf(1920, 1080)),
    ).resolves.toBeUndefined();

    expect(mediaUpdates).toHaveLength(0);
    expect(contentUpdates).toHaveLength(0);
  });
});
