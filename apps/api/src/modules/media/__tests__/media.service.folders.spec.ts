import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { QueryFailedError, type Repository, type SelectQueryBuilder } from 'typeorm';
import { MediaType } from '@vewport/shared-types';
import { MediaService } from '../media.service';
import type { MediaAsset } from '../entities/media-asset.entity';
import type { MediaFolder } from '../entities/media-folder.entity';
import { ListMediaQueryDto } from '../dto/list-media-query.dto';
import {
  fakeMediaContentRepo,
  fakeMediaFolderRepo,
  fakeSecretCipher,
  fakeStreamConnectionRepo,
} from './stream-test-helpers';

/**
 * MediaService folder-scoped reads + the `move()` path (RFC §6.2, §9).
 *
 * Covered:
 *   1. `findAll` folder filter — absent ⇒ no folder predicate (all org rows);
 *      "root" / "" ⇒ `folderId IS NULL`; a UUID ⇒ `folderId = :id`.
 *   2. `move` — validates destination folder ownership (foreign/missing → 404).
 *   3. `move` — auto-suffixes the file name on a `(org, folder, name)` collision
 *      at the destination (reuses the Phase-1 suffix loop).
 *   4. `move` — null destination relocates to the org root; a no-op is skipped.
 *
 * Hand-rolled mocks, no DB boot — same style as the other media specs.
 */

const ORG = 'org-1';

function uniqueError(constraint: string): QueryFailedError {
  const driverError = Object.assign(
    new Error('duplicate key value violates unique constraint "' + constraint + '"'),
    { code: '23505', constraint },
  );
  return new QueryFailedError('UPDATE ...', [], driverError);
}

function makeAsset(overrides: Partial<MediaAsset> = {}): MediaAsset {
  const now = new Date('2026-06-19T00:00:00.000Z');
  return {
    id: '33333333-3333-4333-8333-333333333333',
    organizationId: ORG,
    fileName: 'logo.png',
    originalName: 'logo.png',
    mediaType: MediaType.IMAGE,
    mimeType: 'image/png',
    fileSize: 1024,
    width: null,
    height: null,
    duration: null,
    url: 'https://cdn.test/logo.png',
    thumbnailUrl: null,
    storageKey: 'org/org-1/media/x.png',
    checksumSha256: 'a'.repeat(64),
    folderId: null,
    contentId: 'content-1',
    tags: [],
    uploadedByUserId: 'user-1',
    renditions: [],
    hlsManifestKey: null,
    transcodeStatus: 'skipped',
    optimizedVariants: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  } as MediaAsset;
}

// ── findAll folder-filter capture ──

interface QbCapture {
  andWhereCalls: Array<{ clause: string; params?: Record<string, unknown> }>;
}

function makeListService(): { service: MediaService; qbCap: QbCapture } {
  const qbCap: QbCapture = { andWhereCalls: [] };
  const qb: Partial<SelectQueryBuilder<MediaAsset>> = {
    where: () => qb as SelectQueryBuilder<MediaAsset>,
    orderBy: () => qb as SelectQueryBuilder<MediaAsset>,
    addOrderBy: () => qb as SelectQueryBuilder<MediaAsset>,
    take: () => qb as SelectQueryBuilder<MediaAsset>,
    andWhere: ((clause: string, params?: Record<string, unknown>) => {
      qbCap.andWhereCalls.push({ clause, params });
      return qb as SelectQueryBuilder<MediaAsset>;
    }) as SelectQueryBuilder<MediaAsset>['andWhere'],
    async getMany(): Promise<MediaAsset[]> {
      return [];
    },
  };
  const mediaRepo = {
    createQueryBuilder: () => qb as SelectQueryBuilder<MediaAsset>,
  } as unknown as Repository<MediaAsset>;

  const service = new MediaService(
    mediaRepo,
    fakeStreamConnectionRepo(),
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    fakeSecretCipher(),
    {} as never,
    fakeMediaContentRepo(),
    fakeMediaFolderRepo(),
    undefined as never, // ConfigService is not exercised by this fixture.
  );
  return { service, qbCap };
}

function listQuery(folderId?: string): ListMediaQueryDto {
  const q = new ListMediaQueryDto();
  q.pageSize = 24;
  if (folderId !== undefined) q.folderId = folderId;
  return q;
}

describe('MediaService.findAll — folder scope', () => {
  it('adds NO folder predicate when folderId is absent (all org rows)', async () => {
    const { service, qbCap } = makeListService();
    await service.findAll(ORG, listQuery());
    expect(qbCap.andWhereCalls.some((c) => c.clause.includes('folderId'))).toBe(false);
  });

  it('filters to root (folderId IS NULL) for the "root" sentinel', async () => {
    const { service, qbCap } = makeListService();
    await service.findAll(ORG, listQuery('root'));
    expect(qbCap.andWhereCalls.some((c) => c.clause === 'm.folderId IS NULL')).toBe(true);
  });

  it('filters to root (folderId IS NULL) for an empty string', async () => {
    const { service, qbCap } = makeListService();
    await service.findAll(ORG, listQuery(''));
    expect(qbCap.andWhereCalls.some((c) => c.clause === 'm.folderId IS NULL')).toBe(true);
  });

  it('filters to a specific folder id', async () => {
    const { service, qbCap } = makeListService();
    // folderId is a UUID column — a real id, not a slug.
    const folderId = '11111111-1111-4111-8111-111111111111';
    await service.findAll(ORG, listQuery(folderId));
    const call = qbCap.andWhereCalls.find((c) => c.clause === 'm.folderId = :folderId');
    expect(call).toBeDefined();
    expect(call?.params).toEqual({ folderId });
  });

  it('rejects a non-UUID folderId with 400 rather than 500 (Postgres 22P02)', async () => {
    const { service } = makeListService();
    await expect(service.findAll(ORG, listQuery('folder-7'))).rejects.toThrow(
      /folderId must be a UUID/i,
    );
  });
});

// ── move() ──

function makeMoveService(input: {
  asset: MediaAsset;
  /** folders the destination repo "owns" (findOne returns one when id matches) */
  folders?: MediaFolder[];
  /** asset rows that already occupy a (folderId, fileName) slot to collide on */
  occupied?: Array<{ folderId: string | null; fileName: string }>;
}): { service: MediaService; saved: MediaAsset[] } {
  const saved: MediaAsset[] = [];
  const occupied = input.occupied ?? [];

  const mediaRepo = {
    async findOne(opts: {
      where: { id: string; organizationId: string; uploadedByUserId?: string };
    }): Promise<MediaAsset | null> {
      const w = opts.where;
      if (
        w.id === input.asset.id &&
        w.organizationId === input.asset.organizationId
      ) {
        return input.asset;
      }
      return null;
    },
    async save(entity: MediaAsset): Promise<MediaAsset> {
      const clash = occupied.some(
        (o) =>
          (o.folderId ?? null) === (entity.folderId ?? null) &&
          o.fileName === entity.fileName,
      );
      if (clash) throw uniqueError('UQ_media_assets_org_folder_name');
      saved.push({ ...entity });
      return entity;
    },
  } as unknown as Repository<MediaAsset>;

  const folderRepo = {
    async findOne(opts: {
      where: { id: string; organizationId: string };
    }): Promise<MediaFolder | null> {
      return (
        (input.folders ?? []).find(
          (f) => f.id === opts.where.id && f.organizationId === opts.where.organizationId,
        ) ?? null
      );
    },
  } as unknown as Repository<MediaFolder>;

  const service = new MediaService(
    mediaRepo,
    fakeStreamConnectionRepo(),
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    fakeSecretCipher(),
    {} as never,
    fakeMediaContentRepo(),
    folderRepo,
    undefined as never, // ConfigService is not exercised by this fixture.
  );
  return { service, saved };
}

describe('MediaService.move', () => {
  it('404s when the destination folder does not belong to the org', async () => {
    const { service } = makeMoveService({
      asset: makeAsset({ folderId: null }),
      folders: [], // no folder owned → findOne null → 404
    });
    await expect(
      service.move(ORG, '33333333-3333-4333-8333-333333333333', 'foreign-folder'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('moves to a valid org-owned folder', async () => {
    const folder = {
      id: 'dest',
      organizationId: ORG,
      parentId: null,
      name: 'Dest',
    } as MediaFolder;
    const { service, saved } = makeMoveService({
      asset: makeAsset({ folderId: null }),
      folders: [folder],
    });
    const moved = await service.move(
      ORG,
      '33333333-3333-4333-8333-333333333333',
      'dest',
    );
    expect(moved.folderId).toBe('dest');
    expect(saved).toHaveLength(1);
  });

  it('auto-suffixes the file name on a collision at the destination', async () => {
    const folder = {
      id: 'dest',
      organizationId: ORG,
      parentId: null,
      name: 'Dest',
    } as MediaFolder;
    const { service } = makeMoveService({
      asset: makeAsset({ folderId: null, fileName: 'logo.png' }),
      folders: [folder],
      // The destination folder already has a "logo.png".
      occupied: [{ folderId: 'dest', fileName: 'logo.png' }],
    });
    const moved = await service.move(
      ORG,
      '33333333-3333-4333-8333-333333333333',
      'dest',
    );
    expect(moved.folderId).toBe('dest');
    expect(moved.fileName).toBe('logo (2).png');
  });

  it('moves to the org root with a null destination (no folder lookup)', async () => {
    const { service } = makeMoveService({
      asset: makeAsset({ folderId: 'src' }),
    });
    const moved = await service.move(
      ORG,
      '33333333-3333-4333-8333-333333333333',
      null,
    );
    expect(moved.folderId).toBeNull();
  });

  it('is a no-op when the asset is already in the destination folder', async () => {
    const { service, saved } = makeMoveService({
      asset: makeAsset({ folderId: null }),
    });
    const moved = await service.move(
      ORG,
      '33333333-3333-4333-8333-333333333333',
      null,
    );
    expect(moved.folderId).toBeNull();
    // No save churn for a no-op.
    expect(saved).toHaveLength(0);
  });
});
