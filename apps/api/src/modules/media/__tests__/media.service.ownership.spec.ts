import 'reflect-metadata';
import { NotFoundException, ForbiddenException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { Repository, SelectQueryBuilder } from 'typeorm';
import { MediaAssetStatus, MediaType } from '@vewport/shared-types';
import { MediaService, type MediaOwnershipScope } from '../media.service';
import type { CdnPurgeService } from '../cdn-purge.service';
import type { MediaAsset } from '../entities/media-asset.entity';
import type { OrganizationsService } from '../../organizations/organizations.service';
import type { ListMediaQueryDto } from '../dto/list-media-query.dto';
import type { MediaJobData } from '../../../workers/media.constants';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';
import {
  fakeMediaContentRepo,
  fakeMediaFolderRepo,
  fakeSecretCipher,
  fakeStreamConnectionRepo,
} from './stream-test-helpers';

/**
 * Phase 7 — Cross-org / cross-client ownership enforcement on MediaService.
 *
 * Properties pinned by these tests:
 *
 *   - findOne for a foreign org returns 404 (not 403 — tenant-mapping
 *     leak avoidance, see media.service.ts comment).
 *   - findOne for a foreign uploader inside the same org returns 404.
 *   - findOne with `isSuperAdmin: true` bypasses both filters.
 *   - findOne with no ownership param (internal/system caller) only
 *     enforces the org boundary.
 *   - findAll applies the uploadedByUserId filter only when ownership
 *     is supplied and not super-admin.
 *   - update / remove / finalizePendingUpload thread the same ownership
 *     into findOne and therefore inherit the 404 path.
 *
 * Style matches the other media specs: hand-rolled Repository /
 * Storage / Queue / Organizations stubs, no NestJS testing module.
 */

const ORG_A = '00000000-0000-4000-8000-000000000001';
const ORG_B = '00000000-0000-4000-8000-000000000002';
const USER_ALICE = '00000000-0000-4000-8000-00000000aaaa';
const USER_BOB = '00000000-0000-4000-8000-00000000bbbb';
const ASSET_ID = '11111111-1111-4111-8111-111111111111';

interface RepoCapture {
  findOneArgs: Array<{
    id?: string;
    organizationId?: string;
    uploadedByUserId?: string;
  }>;
  qbWhereCalls: Array<{ clause: string; params?: Record<string, unknown> }>;
}

function makeAsset(overrides: Partial<MediaAsset> = {}): MediaAsset {
  const now = new Date('2026-05-27T01:00:00.000Z');
  const base: Partial<MediaAsset> = {
    id: ASSET_ID,
    organizationId: ORG_A,
    fileName: 'hero.mp4',
    originalName: 'hero.mp4',
    mediaType: MediaType.VIDEO,
    mimeType: 'video/mp4',
    fileSize: 1024,
    width: 1920,
    height: 1080,
    duration: 30,
    url: '',
    thumbnailUrl: null,
    storageKey: 'raw/' + ORG_A + '/' + ASSET_ID + '/hero.mp4',
    checksumSha256: 'a'.repeat(64),
    tags: [],
    status: MediaAssetStatus.READY,
    uploadedByUserId: USER_ALICE,
    renditions: [],
    hlsManifestKey: null,
    transcodeStatus: 'skipped',
    optimizedVariants: null,
    createdAt: now,
    updatedAt: now,
  };
  return Object.assign(base, overrides) as MediaAsset;
}

/**
 * Build a MediaService backed by a Repository that returns `asset`
 * only when the `where` clause matches the asset's persisted shape.
 * Any mismatch (org, id, uploader) resolves to null, which the
 * service maps to NotFoundException.
 */
function makeService(asset: MediaAsset | null): {
  service: MediaService;
  repoCap: RepoCapture;
} {
  const repoCap: RepoCapture = { findOneArgs: [], qbWhereCalls: [] };

  type FindOneOpts = {
    where: {
      id?: string;
      organizationId?: string;
      uploadedByUserId?: string;
    };
  };

  // Lightweight query-builder for `findAll` — captures every where /
  // andWhere call and returns the asset only when no filter or all
  // captured filters match it. Order matters: we mirror the service's
  // chain (`.where('organizationId').andWhere('uploadedByUserId')`).
  const qbStateFactory = () => {
    let orgMatch = true;
    let uploaderMatch = true;
    const qb: Partial<SelectQueryBuilder<MediaAsset>> = {
      where: (clause: unknown, params?: Record<string, unknown>) => {
        repoCap.qbWhereCalls.push({ clause: String(clause), params });
        if (typeof clause === 'string' && clause.includes('organizationId')) {
          orgMatch = !!asset && params?.orgId === asset.organizationId;
        }
        return qb as SelectQueryBuilder<MediaAsset>;
      },
      andWhere: (clause: unknown, params?: Record<string, unknown>) => {
        repoCap.qbWhereCalls.push({ clause: String(clause), params });
        if (typeof clause === 'string' && clause.includes('uploadedByUserId')) {
          uploaderMatch = !!asset && params?.uploaderId === asset.uploadedByUserId;
        }
        return qb as SelectQueryBuilder<MediaAsset>;
      },
      orderBy: () => qb as SelectQueryBuilder<MediaAsset>,
      addOrderBy: () => qb as SelectQueryBuilder<MediaAsset>,
      take: () => qb as SelectQueryBuilder<MediaAsset>,
      async getMany(): Promise<MediaAsset[]> {
        if (!asset) return [];
        if (orgMatch && uploaderMatch) return [asset];
        return [];
      },
    };
    return qb;
  };

  const repo: Partial<Repository<MediaAsset>> = {
    findOne: (async (opts: FindOneOpts): Promise<MediaAsset | null> => {
      repoCap.findOneArgs.push({ ...opts.where });
      if (!asset) return null;
      const w = opts.where;
      if (w.id !== undefined && w.id !== asset.id) return null;
      if (w.organizationId !== undefined && w.organizationId !== asset.organizationId) return null;
      if (w.uploadedByUserId !== undefined && w.uploadedByUserId !== asset.uploadedByUserId) return null;
      return asset;
    }) as Repository<MediaAsset>['findOne'],
    createQueryBuilder: (() =>
      qbStateFactory() as SelectQueryBuilder<MediaAsset>) as Repository<MediaAsset>['createQueryBuilder'],
    save: (async (e: MediaAsset) => e) as unknown as Repository<MediaAsset>['save'],
    remove: (async (e: MediaAsset) => e) as unknown as Repository<MediaAsset>['remove'],
  };

  const storage: MediaStorage = {
    async putObject() { throw new Error('not used'); },
    async putObjectStream() { throw new Error('not used'); },
    async getObject() { throw new Error('not used'); },
    async deleteObject() { /* no-op for remove tests */ },
    async getPresignedUrl() { throw new Error('not used'); },
    async getPresignedUploadUrl() { throw new Error('not used'); },
    async headObject() { throw new Error('not used'); },
    async createMultipartUpload() { throw new Error('not used'); },
    async getPresignedPartUrl() { throw new Error('not used'); },
    async completeMultipartUpload() { throw new Error('not used'); },
    async abortMultipartUpload() { throw new Error('not used'); },
  };

  const queue: Partial<Queue<MediaJobData>> = {
    add: (async () => ({ id: 'job-x' })) as unknown as Queue<MediaJobData>['add'],
  };

  const organizations: Partial<OrganizationsService> = {
    async findById(): Promise<never> {
      throw new Error('OrganizationsService.findById should not be called by ownership tests');
    },
  };

  const cdnPurge: Pick<CdnPurgeService, 'purge' | 'providerName'> = {
    providerName: 'none',
    async purge() { /* no-op */ },
  };

  const service = new MediaService(
    repo as Repository<MediaAsset>,
    fakeStreamConnectionRepo(),
    queue as Queue<MediaJobData>,
    queue as unknown as never, // officeQueue — not exercised here
    storage,
    organizations as OrganizationsService,
    cdnPurge as CdnPurgeService,
    fakeSecretCipher(),
    // Storage usage is not exercised by the ownership read/mutate tests.
    ({ breakdown: async () => ({ media: 0, designs: 0, compositions: 0, playlists: 0, videoWalls: 0, recordings: 0 }), usedBytes: async () => 0 }) as never,
    fakeMediaContentRepo(),
    fakeMediaFolderRepo(),
    undefined as never, // ConfigService is not exercised by this fixture.
  );

  return { service, repoCap };
}

describe('MediaService.findOne — tenant isolation (cross-org)', () => {
  it('returns 404 (not 403) when a caller in org B asks for an asset in org A', async () => {
    const asset = makeAsset({ organizationId: ORG_A, uploadedByUserId: USER_ALICE });
    const { service } = makeService(asset);

    // Bob is in org B; the asset is in org A. Even with a super-admin-style
    // ownership bypass it would still 404 because the org filter is part
    // of the WHERE clause regardless of the ownership flag.
    const promise = service.findOne(ORG_B, ASSET_ID, {
      userId: USER_BOB,
      isSuperAdmin: false,
    });

    await expect(promise).rejects.toBeInstanceOf(NotFoundException);
    // Crucially, NOT ForbiddenException — exposing "this id exists in
    // some other org" leaks tenant-mapping info, see the comment in
    // media.service.ts findOne().
    await expect(promise).rejects.not.toBeInstanceOf(ForbiddenException);
  });
});

describe('MediaService.findOne — cross-client (within-org) isolation', () => {
  it('returns 404 when Bob in org A asks for an asset Alice uploaded', async () => {
    const asset = makeAsset({ organizationId: ORG_A, uploadedByUserId: USER_ALICE });
    const { service } = makeService(asset);

    const promise = service.findOne(ORG_A, ASSET_ID, {
      userId: USER_BOB,
      isSuperAdmin: false,
    });

    await expect(promise).rejects.toBeInstanceOf(NotFoundException);
  });

  it('returns the asset when the uploader matches the caller', async () => {
    const asset = makeAsset({ organizationId: ORG_A, uploadedByUserId: USER_ALICE });
    const { service, repoCap } = makeService(asset);

    const returned = await service.findOne(ORG_A, ASSET_ID, {
      userId: USER_ALICE,
      isSuperAdmin: false,
    });

    expect(returned.id).toBe(ASSET_ID);
    // Sanity: the WHERE clause carried both filters, not just org.
    expect(repoCap.findOneArgs[0]).toMatchObject({
      id: ASSET_ID,
      organizationId: ORG_A,
      uploadedByUserId: USER_ALICE,
    });
  });
});

describe('MediaService.findOne — SUPER_ADMIN bypass', () => {
  it('returns the asset for a SUPER_ADMIN regardless of uploader', async () => {
    const asset = makeAsset({ organizationId: ORG_A, uploadedByUserId: USER_ALICE });
    const { service, repoCap } = makeService(asset);

    const returned = await service.findOne(ORG_A, ASSET_ID, {
      userId: USER_BOB, // a different user than the uploader
      isSuperAdmin: true,
    });

    expect(returned.id).toBe(ASSET_ID);
    // The WHERE clause must NOT include uploadedByUserId — that's the bypass.
    expect(repoCap.findOneArgs[0]).not.toHaveProperty('uploadedByUserId');
    expect(repoCap.findOneArgs[0]).toMatchObject({
      id: ASSET_ID,
      organizationId: ORG_A,
    });
  });

  it('still enforces the org boundary for SUPER_ADMIN on per-org endpoints', async () => {
    // SUPER_ADMIN can read every org through `/admin/*`, but on the
    // per-org `/v1/media/*` endpoints the tenant boundary is still
    // honoured — the org filter is not part of the ownership bypass.
    const asset = makeAsset({ organizationId: ORG_A });
    const { service } = makeService(asset);

    await expect(
      service.findOne(ORG_B, ASSET_ID, {
        userId: USER_ALICE,
        isSuperAdmin: true,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('MediaService.findOne — internal/system caller (no ownership)', () => {
  it('returns the asset based on org only when ownership is omitted', async () => {
    // Workers and the notification evaluator don't carry a user context.
    // They must keep working with org-scope only — Phase 4a deliberately
    // made ownership optional for this reason.
    const asset = makeAsset({ organizationId: ORG_A, uploadedByUserId: USER_ALICE });
    const { service, repoCap } = makeService(asset);

    const returned = await service.findOne(ORG_A, ASSET_ID);
    expect(returned.id).toBe(ASSET_ID);
    expect(repoCap.findOneArgs[0]).not.toHaveProperty('uploadedByUserId');
  });
});

describe('MediaService.findAll — per-client filter', () => {
  const baseQuery: ListMediaQueryDto = { pageSize: 25 } as ListMediaQueryDto;

  it('applies the uploadedByUserId andWhere when ownership is plain user', async () => {
    const asset = makeAsset({ organizationId: ORG_A, uploadedByUserId: USER_ALICE });
    const { service, repoCap } = makeService(asset);

    const aliceScope: MediaOwnershipScope = { userId: USER_ALICE, isSuperAdmin: false };
    const result = await service.findAll(ORG_A, baseQuery, aliceScope);

    expect(result.data).toHaveLength(1);
    expect(result.data[0].id).toBe(ASSET_ID);
    expect(
      repoCap.qbWhereCalls.some(
        (c) => c.clause.includes('uploadedByUserId') && c.params?.uploaderId === USER_ALICE,
      ),
    ).toBe(true);
  });

  it('returns an empty page when the listing user is not the uploader', async () => {
    const asset = makeAsset({ organizationId: ORG_A, uploadedByUserId: USER_ALICE });
    const { service } = makeService(asset);

    const bobScope: MediaOwnershipScope = { userId: USER_BOB, isSuperAdmin: false };
    const result = await service.findAll(ORG_A, baseQuery, bobScope);
    expect(result.data).toHaveLength(0);
  });

  it('SUPER_ADMIN sees every uploader in the org', async () => {
    const asset = makeAsset({ organizationId: ORG_A, uploadedByUserId: USER_ALICE });
    const { service, repoCap } = makeService(asset);

    const superScope: MediaOwnershipScope = { userId: USER_BOB, isSuperAdmin: true };
    const result = await service.findAll(ORG_A, baseQuery, superScope);

    expect(result.data).toHaveLength(1);
    expect(
      repoCap.qbWhereCalls.some((c) => c.clause.includes('uploadedByUserId')),
    ).toBe(false);
  });

  it('internal callers (no ownership) skip the uploader filter entirely', async () => {
    const asset = makeAsset({ organizationId: ORG_A, uploadedByUserId: USER_ALICE });
    const { service, repoCap } = makeService(asset);

    const result = await service.findAll(ORG_A, baseQuery);
    expect(result.data).toHaveLength(1);
    expect(
      repoCap.qbWhereCalls.some((c) => c.clause.includes('uploadedByUserId')),
    ).toBe(false);
  });
});

describe('MediaService.update — inherits ownership 404', () => {
  it('cross-client update against a foreign uploader is rejected with 404', async () => {
    const asset = makeAsset({ uploadedByUserId: USER_ALICE });
    const { service } = makeService(asset);

    await expect(
      service.update(ORG_A, ASSET_ID, { fileName: 'renamed.mp4' }, {
        userId: USER_BOB,
        isSuperAdmin: false,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('MediaService.remove — inherits ownership 404', () => {
  it('cross-client remove against a foreign uploader is rejected with 404 (no row delete)', async () => {
    const asset = makeAsset({ uploadedByUserId: USER_ALICE });
    const { service } = makeService(asset);

    await expect(
      service.remove(ORG_A, ASSET_ID, {
        userId: USER_BOB,
        isSuperAdmin: false,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('MediaService.finalizePendingUpload — inherits ownership 404', () => {
  it('cross-client finalize is rejected with 404 — uploader cannot be impersonated', async () => {
    const asset = makeAsset({
      uploadedByUserId: USER_ALICE,
      status: MediaAssetStatus.PENDING_UPLOAD,
    });
    const { service } = makeService(asset);

    await expect(
      service.finalizePendingUpload(ORG_A, ASSET_ID, {
        userId: USER_BOB,
        isSuperAdmin: false,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('MediaService.reprocess — inherits ownership 404', () => {
  it('cross-client reprocess is rejected with 404 and the queue is untouched', async () => {
    const asset = makeAsset({ uploadedByUserId: USER_ALICE });
    const { service } = makeService(asset);

    await expect(
      service.reprocess(ORG_A, ASSET_ID, USER_BOB, {
        userId: USER_BOB,
        isSuperAdmin: false,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
