import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { EntityManager, Repository, SelectQueryBuilder } from 'typeorm';
import {
  MediaAssetStatus,
  MediaType,
  type OptimizedImageVariants,
} from '@vewport/shared-types';
import { MediaService } from '../media.service';
import type { CdnPurgeService } from '../cdn-purge.service';
import { MediaAsset } from '../entities/media-asset.entity';
import { MediaCleanupJob } from '../entities/media-cleanup-job.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import type { OrganizationsService } from '../../organizations/organizations.service';
import type { MediaJobData } from '../../../workers/media.constants';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';
import {
  fakeMediaContentRepo,
  fakeMediaFolderRepo,
  fakeSecretCipher,
  fakeStreamConnectionRepo,
} from './stream-test-helpers';

/**
 * Track B (Session 6.8) — `MediaService.remove` variant cleanup +
 * `MediaService.reprocess` enqueue path.
 *
 * Same hand-rolled mock style as `media.service.presigned.spec.ts`:
 * no DB boot, no Nest TestingModule. We capture every call to the
 * Repository, the BullMQ queue, and the storage adapter so each
 * assertion can target the contract behaviour we promised the rest of
 * the system (variant keys deleted, queue payload shape, tenant 404).
 */

interface DeleteCall {
  key: string;
  outcome: 'resolved' | 'rejected';
}

interface StorageCapture {
  deleteCalls: DeleteCall[];
}

interface RepoCapture {
  removed: MediaAsset[];
  findOneArgs: Array<{ id: string; organizationId: string }>;
  retirements: MediaCleanupJob[];
}

interface QueueCapture {
  added: Array<{
    name: string;
    data: MediaJobData;
    opts?: { jobId?: string };
  }>;
  /** Ids passed to `queue.getJob` (Phase 4.3 stale-terminal-job cleanup). */
  getJobIds: string[];
  /** `remove()` spy of the stubbed pre-existing job (when one is configured). */
  existingJobRemove: jest.Mock;
}

interface MakeServiceInput {
  asset: MediaAsset | null;
  /**
   * Map keyed by storage key — when present, the storage adapter rejects
   * `deleteObject(key)` with the supplied error. Every other key resolves
   * normally. Used to prove the row delete + remaining variants survive
   * a single failure.
   */
  deleteFailures?: Record<string, Error>;
  /** Override the BullMQ-assigned job id for `reprocess` tests. */
  jobId?: string | number | null;
  /**
   * When set, `queue.getJob(<processJobId>)` returns a stub job in this state
   * (Phase 4.3 reprocess-dedup tests). Absent ⇒ getJob resolves undefined.
   */
  existingJobState?: 'completed' | 'failed' | 'active' | 'waiting';
}

function makeService(input: MakeServiceInput): {
  service: MediaService;
  repoCap: RepoCapture;
  queueCap: QueueCapture;
  storageCap: StorageCapture;
} {
  const repoCap: RepoCapture = { removed: [], findOneArgs: [], retirements: [] };
  const queueCap: QueueCapture = {
    added: [],
    getJobIds: [],
    existingJobRemove: jest.fn(async () => undefined),
  };
  const storageCap: StorageCapture = { deleteCalls: [] };

  // `getUsage` is only consulted by the upload paths — the remove and
  // reprocess flows never call it, so a no-op QB stub is fine.
  const usageQb: Partial<SelectQueryBuilder<MediaAsset>> = {
    select: () => usageQb as SelectQueryBuilder<MediaAsset>,
    where: () => usageQb as SelectQueryBuilder<MediaAsset>,
    andWhere: () => usageQb as SelectQueryBuilder<MediaAsset>,
    async getRawOne<T = { used: string | number | null }>(): Promise<T> {
      return { used: 0 } as T;
    },
  };

  const repo: Partial<Repository<MediaAsset>> = {
    findOne: (async (opts: { where: { id: string; organizationId: string } }) => {
      repoCap.findOneArgs.push(opts.where);
      if (!input.asset) return null;
      if (
        opts.where.id !== input.asset.id ||
        opts.where.organizationId !== input.asset.organizationId
      ) {
        return null;
      }
      return input.asset;
    }) as Repository<MediaAsset>['findOne'],
    remove: (async (entity: MediaAsset): Promise<MediaAsset> => {
      repoCap.removed.push({ ...entity });
      return entity;
    }) as unknown as Repository<MediaAsset>['remove'],
    createQueryBuilder: (() =>
      usageQb as SelectQueryBuilder<MediaAsset>) as Repository<MediaAsset>['createQueryBuilder'],
  };

  const journal = { create: (row: Partial<MediaCleanupJob>) => Object.assign(new MediaCleanupJob(), row), save: async (row: MediaCleanupJob) => { repoCap.retirements.push(row); return row; } };
  Object.assign(repo, { manager: { transaction: async <T>(run: (manager: EntityManager) => Promise<T>): Promise<T> => run({
    getRepository: (entity: unknown) => {
      if (entity === MediaAsset) return repo;
      if (entity === Organization) return { findOne: async () => ({ id: 'org-1' }) };
      if (entity === MediaCleanupJob) return journal;
      throw new Error('Unexpected removal repository');
    },
  } as unknown as EntityManager) } });

  const failures = input.deleteFailures ?? {};

  const storage: MediaStorage = {
    async putObject() {
      throw new Error('not used in remove/reprocess tests');
    },
    async putObjectStream() {
      throw new Error('not used in remove/reprocess tests');
    },
    async getObject() {
      throw new Error('not used in remove/reprocess tests');
    },
    async deleteObject(key: string): Promise<void> {
      const fail = failures[key];
      if (fail) {
        storageCap.deleteCalls.push({ key, outcome: 'rejected' });
        throw fail;
      }
      storageCap.deleteCalls.push({ key, outcome: 'resolved' });
    },
    async getPresignedUrl() {
      throw new Error('not used in remove/reprocess tests');
    },
    async getPresignedUploadUrl() {
      throw new Error('not used in remove/reprocess tests');
    },
    async headObject() {
      throw new Error('not used in remove/reprocess tests');
    },
    async createMultipartUpload(): Promise<string> {
      throw new Error('not used in remove/reprocess tests');
    },
    async getPresignedPartUrl(): Promise<string> {
      throw new Error('not used in remove/reprocess tests');
    },
    async completeMultipartUpload(): Promise<void> {
      throw new Error('not used in remove/reprocess tests');
    },
    async abortMultipartUpload(): Promise<void> {
      throw new Error('not used in remove/reprocess tests');
    },
  };

  const queue: Partial<Queue<MediaJobData>> = {
    add: (async (
      name: string,
      data: MediaJobData,
      opts?: { jobId?: string },
    ): Promise<unknown> => {
      queueCap.added.push({ name, data, opts });
      // Mirror real BullMQ 5.x jobId validation (job.ts validateOptions):
      // a custom id containing `:` throws unless it splits into exactly 3
      // parts (legacy repeatable-job compat). The mock lacking this check
      // is how the `process:<id>` enqueue regression shipped unnoticed.
      if (opts?.jobId?.includes(':') && opts.jobId.split(':').length !== 3) {
        throw new Error('Custom Id cannot contain :');
      }
      // Mirror real BullMQ: a deterministic jobId becomes the job's id.
      const id =
        input.jobId === undefined
          ? opts?.jobId ?? 'job-' + String(queueCap.added.length)
          : input.jobId;
      return { id };
    }) as unknown as Queue<MediaJobData>['add'],
    getJob: (async (jobId: string): Promise<unknown> => {
      queueCap.getJobIds.push(jobId);
      if (!input.existingJobState) return undefined;
      const state = input.existingJobState;
      return {
        getState: async (): Promise<string> => state,
        remove: queueCap.existingJobRemove,
      };
    }) as unknown as Queue<MediaJobData>['getJob'],
  };

  // Neither path consults the org plan — `remove` only needs the existing
  // row, `reprocess` only the queue. A throwing stub will surface any
  // accidental dependency creep in CI rather than silently passing.
  const organizations: Partial<OrganizationsService> = {
    async findById(): Promise<never> {
      throw new Error('OrganizationsService.findById should not be called');
    },
  };

  const cdnPurge: Pick<CdnPurgeService, 'purge' | 'providerName'> = {
    providerName: 'none',
    async purge(): Promise<void> {
      return;
    },
  };

  // remove/reprocess never touch storage usage; a throwing stub surfaces
  // accidental dependency creep, matching the OrganizationsService stub above.
  const storageUsage = {
    async breakdown(): Promise<never> {
      throw new Error('StorageUsageService.breakdown should not be called');
    },
    async usedBytes(): Promise<never> {
      throw new Error('StorageUsageService.usedBytes should not be called');
    },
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
    storageUsage as never,
    fakeMediaContentRepo(),
    fakeMediaFolderRepo(),
    undefined as never, // ConfigService is not exercised by this fixture.
  );

  return { service, repoCap, queueCap, storageCap };
}

function makeAsset(overrides: Partial<MediaAsset> = {}): MediaAsset {
  const now = new Date('2026-04-25T11:00:00.000Z');
  const base: Partial<MediaAsset> = {
    id: '22222222-2222-4222-8222-222222222222',
    organizationId: 'org-1',
    fileName: 'hero.png',
    originalName: 'hero.png',
    mediaType: MediaType.IMAGE,
    mimeType: 'image/png',
    fileSize: 4 * 1024 * 1024,
    width: 1920,
    height: 1080,
    duration: null,
    url: 'https://cdn.test/raw/org-1/hero.png',
    thumbnailUrl: null,
    storageKey: 'raw/org-1/22222222-2222-4222-8222-222222222222/hero.png',
    checksumSha256: 'a'.repeat(64),
    tags: [],
    status: MediaAssetStatus.READY,
    uploadedByUserId: 'user-1',
    renditions: [],
    hlsManifestKey: null,
    transcodeStatus: 'skipped',
    optimizedVariants: null,
    createdAt: now,
    updatedAt: now,
  };
  return Object.assign(base, overrides) as MediaAsset;
}

const FULL_VARIANTS: OptimizedImageVariants = {
  webp: {
    480: 'optimized/22222222-2222-4222-8222-222222222222/480.webp',
    768: 'optimized/22222222-2222-4222-8222-222222222222/768.webp',
    1280: 'optimized/22222222-2222-4222-8222-222222222222/1280.webp',
    1920: 'optimized/22222222-2222-4222-8222-222222222222/1920.webp',
  },
  avif: {
    480: 'optimized/22222222-2222-4222-8222-222222222222/480.avif',
    768: 'optimized/22222222-2222-4222-8222-222222222222/768.avif',
    1280: 'optimized/22222222-2222-4222-8222-222222222222/1280.avif',
    1920: 'optimized/22222222-2222-4222-8222-222222222222/1920.avif',
  },
};

describe('MediaService — remove (entry-only; blob left for the GC sweep)', () => {
  it('retains a pending upload byte/key hold in the independent retirement journal', async () => {
    const asset = makeAsset({ contentId: null, status: MediaAssetStatus.PENDING_UPLOAD, storageKey: 'private/raw', fileSize: 31612, isSample: false });
    const { service, repoCap, storageCap } = makeService({ asset });
    await service.remove('org-1', asset.id);
    expect(repoCap.retirements).toEqual([expect.objectContaining({ sourceKind: 'pending-upload', sourceId: asset.id, organizationId: 'org-1', chargedBytes: 31612, objectKeys: ['private/raw'] })]);
    expect(repoCap.removed).toHaveLength(1);
    expect(storageCap.deleteCalls).toHaveLength(0);
  });
  it('removes only the media_assets row and NEVER deletes the blob objects', async () => {
    // Content-addressed storage (RFC §6.3): deleting an ENTRY must not delete
    // the bytes — another hard-link may still reference the same blob. The
    // BlobGcSweepService owns reclamation once a blob has zero references.
    const asset = makeAsset({
      contentId: 'content-1',
      optimizedVariants: FULL_VARIANTS,
    });
    const { service, repoCap, storageCap } = makeService({ asset });

    await service.remove('org-1', asset.id);

    // Row delete happened.
    expect(repoCap.removed).toHaveLength(1);
    expect(repoCap.removed[0].id).toBe(asset.id);

    // Crucially: NO object was deleted from storage — not the original, not the
    // thumbnail, not a single optimized variant. The sweep reclaims them later.
    expect(storageCap.deleteCalls).toHaveLength(0);
  });

  it('leaves an EMBED/STREAM entry (contentId null) deletable with no object touch', async () => {
    const asset = makeAsset({
      contentId: null,
      storageKey: null,
      mediaType: MediaType.EMBED,
    });
    const { service, repoCap, storageCap } = makeService({ asset });

    await expect(service.remove('org-1', asset.id)).resolves.toBeUndefined();

    expect(repoCap.removed).toHaveLength(1);
    expect(storageCap.deleteCalls).toHaveLength(0);
  });
});

describe('MediaService — reprocess', () => {
  it('enqueues a media-process job carrying the storageKey + the blob id', async () => {
    const asset = makeAsset({
      mimeType: 'image/jpeg',
      storageKey: 'raw/org-1/asset-keep/hero.jpg',
      contentId: 'content-keep',
    });
    const { service, queueCap } = makeService({ asset, jobId: 'bull-42' });

    const result = await service.reprocess('org-1', asset.id, 'user-99');

    expect(result).toEqual({ jobId: 'bull-42' });
    expect(queueCap.added).toHaveLength(1);
    expect(queueCap.added[0]).toEqual({
      name: 'process',
      data: {
        mediaId: asset.id,
        organizationId: 'org-1',
        mimeType: 'image/jpeg',
        storageKey: 'raw/org-1/asset-keep/hero.jpg',
        // Re-derive onto the blob so every hard-link picks up the new variants.
        contentId: 'content-keep',
      },
      // Phase 4.3 — deterministic dedup key, blob-keyed, IDENTICAL to the one
      // the upload path derives for the same blob.
      opts: { jobId: 'process-content-keep' },
    });
  });

  it('keys the dedup jobId by the ENTRY id for a contentless legacy row', async () => {
    const asset = makeAsset({
      mimeType: 'image/jpeg',
      storageKey: 'raw/org-1/legacy/hero.jpg',
      contentId: null,
    });
    const { service, queueCap } = makeService({ asset });

    const result = await service.reprocess('org-1', asset.id, 'user-99');

    expect(queueCap.added).toHaveLength(1);
    expect(queueCap.added[0].opts).toEqual({ jobId: 'process-' + asset.id });
    // The mock mirrors BullMQ: the deterministic id becomes the job id.
    expect(result).toEqual({ jobId: 'process-' + asset.id });
  });

  it.each(['completed', 'failed'] as const)(
    'removes a stale %s job with the same id first, so a reprocess-after-terminal still enqueues',
    async (state) => {
      // BullMQ gotcha: a terminal job with the same deterministic jobId BLOCKS
      // a re-add until it is removed (removeOnComplete age caps mean it can
      // linger for days) — without this cleanup every operator reprocess after
      // a finished run would be a silent no-op.
      const asset = makeAsset({ contentId: 'content-keep' });
      const { service, queueCap } = makeService({
        asset,
        existingJobState: state,
      });

      await service.reprocess('org-1', asset.id, 'user-99');

      expect(queueCap.getJobIds).toEqual(['process-content-keep']);
      expect(queueCap.existingJobRemove).toHaveBeenCalledTimes(1);
      // The enqueue still happened AFTER the cleanup.
      expect(queueCap.added).toHaveLength(1);
      expect(queueCap.added[0].opts).toEqual({ jobId: 'process-content-keep' });
    },
  );

  it('leaves an ACTIVE job in place — the duplicate add is a queue-level no-op on the shared id', async () => {
    const asset = makeAsset({ contentId: 'content-keep' });
    const { service, queueCap } = makeService({
      asset,
      existingJobState: 'active',
    });

    await service.reprocess('org-1', asset.id, 'user-99');

    // Never remove an in-flight job; the add below carries the SAME jobId, so
    // BullMQ dedups it against the active job — the intended behaviour.
    expect(queueCap.existingJobRemove).not.toHaveBeenCalled();
    expect(queueCap.added).toHaveLength(1);
    expect(queueCap.added[0].opts).toEqual({ jobId: 'process-content-keep' });
  });

  it('is tenant-isolated: a foreign org propagates NotFoundException without enqueueing', async () => {
    const asset = makeAsset();
    const { service, queueCap } = makeService({ asset });

    await expect(
      service.reprocess('other-org', asset.id, 'user-99'),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(queueCap.added).toHaveLength(0);
  });
});
