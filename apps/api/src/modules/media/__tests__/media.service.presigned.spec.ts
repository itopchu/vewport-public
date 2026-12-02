import 'reflect-metadata';
import {
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { EntityManager, EntityTarget, FindOneOptions, Repository, SelectQueryBuilder } from 'typeorm';
import { FindOperator } from 'typeorm';
import {
  MediaAssetStatus,
  MediaType,
  OrgPlan,
  type MediaErrorCode,
} from '@vewport/shared-types';
import { MediaService } from '../media.service';
import type { CdnPurgeService } from '../cdn-purge.service';
import { MediaAsset } from '../entities/media-asset.entity';
import type { PresignedUploadDto } from '../dto/presigned-upload.dto';
import type { OrganizationsService } from '../../organizations/organizations.service';
import { Organization } from '../../organizations/entities/organization.entity';
import type { MediaJobData } from '../../../workers/media.constants';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';
import { MediaContent } from '../entities/media-content.entity';
import { MediaCleanupJob } from '../entities/media-cleanup-job.entity';
import { MediaProcessingDispatch } from '../entities/media-processing-dispatch.entity';
import { fakeSecretCipher, fakeStreamConnectionRepo } from './stream-test-helpers';

/**
 * Unit tests for the presigned-upload flow (Track B, Session 6.3).
 *
 * We mock:
 *   - `Repository<MediaAsset>` — `create`, `save`, `findOne`, `delete`,
 *     and the `createQueryBuilder` used by `getUsage`.
 *   - `Queue<MediaJobData>` — only `add` is exercised.
 *   - `MediaStorage` — `getPresignedUploadUrl`, `headObject`, `deleteObject`.
 *   - `OrganizationsService.findById` — returns a stub org on the FREE plan
 *     so the quota check has something real to consult.
 *
 * Style matches `templates.service.spec.ts` and `analytics.service.spec.ts`:
 * no TypeORM DB boot, no NestJS testing module — hand-rolled mocks that
 * capture what was called with what.
 */

interface RepoCapture {
  createdEntities: Array<Partial<MediaAsset>>;
  savedEntities: MediaAsset[];
  deletedIds: string[];
  deletedCriteria: Array<{ id: string; organizationId: string }>;
  updatedEntities: MediaAsset[];
  transactionActive: boolean;
  committed: number;
  locks: unknown[];
  usageManagers: Array<EntityManager | undefined>;
  retirements: MediaCleanupJob[];
  dispatches: MediaProcessingDispatch[];
  isolationLevels: string[];
}

interface QueueCapture {
  added: Array<{
    name: string;
    data: MediaJobData;
    opts?: { jobId?: string };
  }>;
}

interface StorageCapture {
  presignCalls: Array<{
    key: string;
    contentType: string;
    contentLength: number;
    ttlSeconds: number | undefined;
  }>;
  headCalls: string[];
  deleteCalls: string[];
  copyCalls: Array<{ source: string; destination: string; bytes: number }>;
  verificationCalls: string[];
}

interface MakeServiceInput {
  /** Used-bytes figure returned by `getUsage`. */
  usedBytes: number;
  /** Row returned by `findOne` for finalize-path tests. `null` → 404. */
  existingAsset: MediaAsset | null;
  /** Object returned by `storage.headObject`. `null` → pretend S3 404. */
  headResult: { contentLength: number; etag: string } | null;
  /** Override the plan under test (defaults to FREE — 500 MB limit). */
  plan?: OrgPlan;
  /** Force the presign call to throw (to test the rollback branch). */
  presignError?: Error;
  cleanupError?: Error;
  suspended?: boolean;
  commitError?: Error;
  lockedAsset?: MediaAsset | null;
  existingBlob?: MediaContent | null;
  headError?: unknown;
  lockedHead?: { contentLength: number; etag: string } | null;
  copyError?: Error;
  adoptionCommitError?: Error;
  checkpointCommitError?: Error;
  verificationError?: Error;
  readbackSha256?: string;
  orgLockError?: Error;
}

function makeService(input: MakeServiceInput): {
  service: MediaService;
  repoCap: RepoCapture;
  queueCap: QueueCapture;
  storageCap: StorageCapture;
} {
  const repoCap: RepoCapture = {
    createdEntities: [],
    savedEntities: [],
    deletedIds: [],
    deletedCriteria: [],
    updatedEntities: [],
    transactionActive: false, committed: 0, locks: [], usageManagers: [], retirements: [], dispatches: [], isolationLevels: [],
  };
  const queueCap: QueueCapture = { added: [] };
  const storageCap: StorageCapture = {
    presignCalls: [],
    headCalls: [],
    deleteCalls: [],
    copyCalls: [],
    verificationCalls: [],
  };

  const usageQb: Partial<SelectQueryBuilder<MediaAsset>> = {
    select: () => usageQb as SelectQueryBuilder<MediaAsset>,
    where: () => usageQb as SelectQueryBuilder<MediaAsset>,
    andWhere: () => usageQb as SelectQueryBuilder<MediaAsset>,
    async getRawOne<T = { used: string | number | null }>(): Promise<T> {
      return { used: input.usedBytes } as T;
    },
  };

  const repo: Partial<Repository<MediaAsset>> = {
    manager: {
      async transaction<T>(levelOrRun: string | ((manager: EntityManager) => Promise<T>), callback?: (manager: EntityManager) => Promise<T>): Promise<T> {
        const run = typeof levelOrRun === 'function' ? levelOrRun : callback;
        if (!run) throw new Error('Missing fixture transaction callback');
        if (typeof levelOrRun === 'string') repoCap.isolationLevels.push(levelOrRun);
        repoCap.transactionActive = true;
        const priorJobs = structuredClone(repoCap.retirements);
        const priorDispatches = structuredClone(repoCap.dispatches);
        const manager = {
          queryRunner: { isTransactionActive: true },
          getRepository: (target: EntityTarget<unknown>) => {
            if (target === MediaAsset) return repo;
            if (target === MediaContent) return contentRepo;
            if (target === MediaProcessingDispatch) return {
              findOne: async (options: { where: { contentId: string; organizationId: string } }) => repoCap.dispatches.find(value => value.contentId === options.where.contentId && value.organizationId === options.where.organizationId) ?? null,
              insert: async (partial: Partial<MediaProcessingDispatch>) => {
                if (!repoCap.transactionActive) throw new Error('Delivery intent was recorded outside adoption');
                repoCap.dispatches.push(Object.assign(new MediaProcessingDispatch(), partial)); return { identifiers: [] };
              },
            };
            if (target === MediaCleanupJob) {
              const matches = (row: MediaCleanupJob, where: Record<string, unknown>) => Object.entries(where).every(([key, value]) => {
                const actual = (row as unknown as Record<string, unknown>)[key];
                return value instanceof FindOperator && value.type === 'in' && Array.isArray(value.value) ? value.value.includes(actual) : actual === value;
              });
              return {
              findOne: async (options: { where: Record<string, unknown> }) => structuredClone(repoCap.retirements.find(row => matches(row, options.where)) ?? null),
              find: async (options: { where: Record<string, unknown> }) => structuredClone(repoCap.retirements.filter(row => matches(row, options.where))),
              count: async (options: { where: Record<string, unknown> }) => repoCap.retirements.filter(row => matches(row, options.where)).length,
              create: (partial: Partial<MediaCleanupJob>) => Object.assign(new MediaCleanupJob(), partial),
              save: async (row: MediaCleanupJob) => {
                const index = repoCap.retirements.findIndex(value => value.id === row.id);
                if (index < 0) repoCap.retirements.push(row); else repoCap.retirements[index] = row;
                return row;
              },
              delete: async (where: { id: string; organizationId: string }) => {
                const before = repoCap.retirements.length;
                repoCap.retirements = repoCap.retirements.filter(row => !(row.id === where.id && row.organizationId === where.organizationId));
                return { affected: before - repoCap.retirements.length };
              },
            }; }
            if (target === Organization) return { findOne: async (options: unknown) => { repoCap.locks.push(options); if (input.orgLockError) throw input.orgLockError; return org; } };
            throw new Error('Unexpected repository in direct-upload fixture');
          },
        } as unknown as EntityManager;
        try {
          const result = await run(manager);
          if (typeof levelOrRun === 'function') {
            if (input.commitError) throw input.commitError;
            if (repoCap.committed === 1 && input.checkpointCommitError) throw input.checkpointCommitError;
            if (repoCap.committed === 2 && input.adoptionCommitError) throw input.adoptionCommitError;
            repoCap.committed++;
          }
          return result;
        } catch (error: unknown) { repoCap.retirements = priorJobs; repoCap.dispatches = priorDispatches; throw error; }
        finally { repoCap.transactionActive = false; }
      },
    } as unknown as EntityManager,

    create: ((data: Partial<MediaAsset>): MediaAsset => {
      repoCap.createdEntities.push(data);
      return { ...data } as MediaAsset;
    }) as Repository<MediaAsset>['create'],
    save: (async (entity: MediaAsset | MediaAsset[]): Promise<MediaAsset | MediaAsset[]> => {
      if (Array.isArray(entity)) {
        repoCap.savedEntities.push(...entity);
        return entity;
      }
      repoCap.savedEntities.push(entity);
      return entity;
    }) as unknown as Repository<MediaAsset>['save'],
    findOne: (async (options: FindOneOptions<MediaAsset>): Promise<MediaAsset | null> => {
      if (options.lock) {
        repoCap.locks.push(options);
        return structuredClone(input.lockedAsset === undefined ? input.existingAsset : input.lockedAsset);
      }
      return structuredClone(input.existingAsset);
    }) as Repository<MediaAsset>['findOne'],
    delete: (async (criteria: { id: string; organizationId: string }): Promise<{ affected: number; raw: unknown }> => {
      repoCap.deletedCriteria.push(criteria);
      if (input.cleanupError) throw input.cleanupError;
      repoCap.deletedIds.push(criteria.id);
      return { affected: 1, raw: [] };
    }) as unknown as Repository<MediaAsset>['delete'],
    createQueryBuilder: (() =>
      usageQb as SelectQueryBuilder<MediaAsset>) as Repository<MediaAsset>['createQueryBuilder'],
  };

  const queue: Partial<Queue<MediaJobData>> = {
    add: (async (
      name: string,
      data: MediaJobData,
      opts?: { jobId?: string },
    ): Promise<unknown> => {
      if (repoCap.transactionActive || repoCap.committed < 1) throw new Error('Worker enqueued before commit');
      queueCap.added.push({ name, data, opts });
      return { id: opts?.jobId ?? 'job-1' };
    }) as unknown as Queue<MediaJobData>['add'],
  };

  const storage: MediaStorage = {
    async verifyObjectDigest(key, _type, bytes) {
      storageCap.verificationCalls.push(key);
      if (input.verificationError) throw input.verificationError;
      return { sha256: input.readbackSha256 ?? 'a'.repeat(64), contentLength: bytes };
    },
    async copyObjectVerified(source, destination, _type, bytes) {
      if (repoCap.transactionActive || repoCap.committed < 1 || !repoCap.retirements.some(row => row.sourceKind === 'upload-adoption' && row.objectKeys.includes(destination))) throw new Error('Unowned copy before commit');
      storageCap.copyCalls.push({ source, destination, bytes });
      if (input.copyError) throw input.copyError;
      return { sha256: 'a'.repeat(64), contentLength: bytes };
    },
    async putObject() {
      throw new Error('not used in presigned-path tests');
    },
    async putObjectStream() {
      throw new Error('not used in presigned-path tests');
    },
    async getObject() {
      throw new Error('not used in presigned-path tests');
    },
    async deleteObject(key: string) {
      if (repoCap.transactionActive || repoCap.committed < 1) throw new Error('Object deleted before commit');
      storageCap.deleteCalls.push(key);
    },
    async getPresignedUrl() {
      throw new Error('not used in presigned-path tests');
    },
    async getPresignedUploadUrl(
      key: string,
      contentType: string,
      contentLength: number,
      ttlSeconds?: number,
    ) {
      if (repoCap.transactionActive || repoCap.committed < 1) throw new Error('URL exposed before transaction commit');
      storageCap.presignCalls.push({ key, contentType, contentLength, ttlSeconds });
      if (input.presignError) {
        throw input.presignError;
      }
      return 'https://s3.test/' + key + '?X-Amz-Signature=stub';
    },
    async headObject(key: string) {
      storageCap.headCalls.push(key);
      if (input.headError) throw input.headError;
      if (storageCap.headCalls.length > 1 && input.lockedHead !== undefined) return input.lockedHead;
      return input.headResult;
    },
    async createMultipartUpload(): Promise<string> {
      throw new Error('not used in presigned-path tests');
    },
    async getPresignedPartUrl(): Promise<string> {
      throw new Error('not used in presigned-path tests');
    },
    async completeMultipartUpload(): Promise<void> {
      throw new Error('not used in presigned-path tests');
    },
    async abortMultipartUpload(): Promise<void> {
      throw new Error('not used in presigned-path tests');
    },
  };

  const org: Partial<Organization> = {
    id: 'org-1',
    plan: input.plan ?? OrgPlan.FREE,
    suspendedAt: input.suspended ? new Date() : null,
  };

  const organizations: Partial<OrganizationsService> = {
    async findById(): Promise<Organization> {
      return org as Organization;
    },
  };

  // Session 6.3 / Track C — MediaService also depends on CdnPurgeService
  // (fire-and-forget purge on delete). The presigned tests never exercise
  // the delete path, so a stub that resolves immediately is sufficient.
  const cdnPurge: Pick<CdnPurgeService, 'purge' | 'providerName'> = {
    providerName: 'none',
    async purge(): Promise<void> {
      return;
    },
  };

  // getUsage now sums the structural breakdown via StorageUsageService;
  // mirror the quota figure under `media` so the quota branch behaves as before.
  const storageUsage = {
    async breakdown(_orgId: string, manager?: EntityManager) {
      repoCap.usageManagers.push(manager);
      return {
        media: input.usedBytes,
        designs: 0,
        compositions: 0,
        playlists: 0,
        videoWalls: 0,
        recordings: 0,
      };
    },
    async usedBytes() {
      return input.usedBytes;
    },
  };

  // Capturing media_contents repo: findOne → null (mint a fresh blob on
  // finalize), create/save echo the input so the finalize-success path links a
  // new blob keyed by `etag:<etag>`.
  const contentRepo: Partial<Repository<MediaContent>> = {
    findOne: (async (): Promise<MediaContent | null> => input.existingBlob ?? null) as Repository<
      MediaContent
    >['findOne'],
    create: ((data: Partial<MediaContent>): MediaContent =>
      ({ ...data }) as MediaContent) as Repository<MediaContent>['create'],
    save: (async (entity: MediaContent): Promise<MediaContent> =>
      entity) as unknown as Repository<MediaContent>['save'],
    update: (async (): Promise<{ affected: number }> => ({
      affected: 1,
    })) as unknown as Repository<MediaContent>['update'],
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
    contentRepo as Repository<MediaContent>,
    {} as never, // mediaFolderRepo — the move()/folders path is not exercised here
    { get: (key: string) => {
      if (key === 'MEDIA_CLEANUP_IO_TIMEOUT_MS') return 15_000;
      throw new Error('Unexpected upload fixture configuration');
    } } as never,
  );

  return { service, repoCap, queueCap, storageCap };
}

function makeDto(overrides: Partial<PresignedUploadDto> = {}): PresignedUploadDto {
  return {
    filename: 'big-video.mp4',
    size: 300 * 1024 * 1024,
    mimeType: 'video/mp4',
    ...overrides,
  };
}

function makeAsset(overrides: Partial<MediaAsset> = {}): MediaAsset {
  const now = new Date('2026-04-24T00:00:00.000Z');
  const base: Partial<MediaAsset> = {
    id: '11111111-1111-4111-8111-111111111111',
    organizationId: 'org-1',
    fileName: 'big-video.mp4',
    originalName: 'big-video.mp4',
    mediaType: MediaType.VIDEO,
    mimeType: 'video/mp4',
    fileSize: 300 * 1024 * 1024,
    width: null,
    height: null,
    duration: null,
    url: '',
    thumbnailUrl: null,
    storageKey: 'raw/org-1/11111111-1111-4111-8111-111111111111/big-video.mp4',
    checksumSha256: 'pending:11111111111141118111111111111111',
    tags: [],
    status: MediaAssetStatus.PENDING_UPLOAD,
    uploadedByUserId: 'user-1',
    renditions: [],
    hlsManifestKey: null,
    transcodeStatus: 'pending',
    createdAt: now,
    updatedAt: now,
  };
  return Object.assign(base, overrides) as MediaAsset;
}

describe('MediaService — presigned upload', () => {
  describe('createPendingUpload', () => {
    it('locks the workspace and reads usage on that transaction before issuing a URL', async () => {
      const { service, repoCap, storageCap } = makeService({ usedBytes: 0, existingAsset: null, headResult: null });
      await service.createPendingUpload('org-1', 'user-1', makeDto({ size: 4096 }));
      expect(repoCap.locks).toContainEqual({ where: { id: 'org-1' }, lock: { mode: 'pessimistic_write' } });
      expect(repoCap.usageManagers[0]?.queryRunner?.isTransactionActive).toBe(true);
      expect(repoCap.committed).toBe(1);
      expect(storageCap.presignCalls).toHaveLength(1);
    });

    it('does not sign after a failed commit or a fresh suspension', async () => {
      const failed = makeService({ usedBytes: 0, existingAsset: null, headResult: null, commitError: new Error('synthetic commit failure') });
      await expect(failed.service.createPendingUpload('org-1', 'user-1', makeDto({ size: 4096 }))).rejects.toBeInstanceOf(InternalServerErrorException);
      expect(failed.storageCap.presignCalls).toHaveLength(0);
      const suspended = makeService({ usedBytes: 0, existingAsset: null, headResult: null, suspended: true });
      await expect(suspended.service.createPendingUpload('org-1', 'user-1', makeDto({ size: 4096 }))).rejects.toBeInstanceOf(ForbiddenException);
      expect(suspended.repoCap.savedEntities).toHaveLength(0);
      expect(suspended.storageCap.presignCalls).toHaveLength(0);
    });

    it('keeps filenames, native signer/cleanup errors and identity out of presign diagnostics', async () => {
      const marker = 'synthetic_private_filename@example.invalid';
      const spies = [jest.spyOn(Logger.prototype, 'log'), jest.spyOn(Logger.prototype, 'warn'), jest.spyOn(Logger.prototype, 'error')];
      for (const spy of spies) spy.mockImplementation(() => undefined);
      try {
        const successful = makeService({ usedBytes: 0, existingAsset: null, headResult: null });
        await successful.service.createPendingUpload('org-1', marker, makeDto({ filename: marker + '.mp4', size: 1024 }));
        const failing = makeService({ usedBytes: 0, existingAsset: null, headResult: null, presignError: new Error(marker), cleanupError: new Error(marker) });
        await expect(failing.service.createPendingUpload('org-1', marker, makeDto({ filename: marker + '.mp4', size: 1024 }))).rejects.toBeInstanceOf(InternalServerErrorException);
        expect(failing.repoCap.deletedCriteria).toEqual([{ id: failing.repoCap.savedEntities[0].id, organizationId: 'org-1' }]);
        expect(spies[0]).toHaveBeenCalled();
        expect(spies[1]).toHaveBeenCalled();
        expect(spies[2]).toHaveBeenCalled();
        expect(JSON.stringify(spies.map((spy) => spy.mock.calls))).not.toContain(marker);
      } finally { for (const spy of spies) spy.mockRestore(); }
    });

    it('signs and stores canonical audio MIME when the browser reports octet-stream', async () => {
      const { service, storageCap } = makeService({ usedBytes: 0, existingAsset: null, headResult: null });
      const result = await service.createPendingUpload('org-1', 'user-1', makeDto({ filename: 'menu.mp3', mimeType: 'application/octet-stream', size: 4096 }));
      expect(result.asset.mimeType).toBe('audio/mpeg');
      expect(storageCap.presignCalls[0]).toMatchObject({ contentType: 'audio/mpeg', contentLength: 4096 });
    });

    it('enforces the org storage quota and never touches S3 when over', async () => {
      // STARTER plan = 5000 MB storage, 200 MB per-file. Already used
      // 4950 MB, asking for 100 MB more → blocks on quota (well within
      // the per-file cap, so we exercise the quota branch specifically).
      const { service, storageCap, repoCap } = makeService({
        usedBytes: 4950 * 1024 * 1024,
        existingAsset: null,
        headResult: null,
        plan: OrgPlan.STARTER,
      });

      await expect(
        service.createPendingUpload('org-1', 'user-1', makeDto({ size: 100 * 1024 * 1024 })),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'STORAGE_QUOTA_EXCEEDED' satisfies MediaErrorCode,
        }),
      } as const);

      expect(storageCap.presignCalls).toHaveLength(0);
      expect(repoCap.savedEntities).toHaveLength(0);
    });

    it('rejects a mime type outside the image/video allow-list', async () => {
      const { service, storageCap, repoCap } = makeService({
        usedBytes: 0,
        existingAsset: null,
        headResult: null,
      });

      await expect(
        service.createPendingUpload(
          'org-1',
          'user-1',
          makeDto({ mimeType: 'application/pdf' }),
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(storageCap.presignCalls).toHaveLength(0);
      expect(repoCap.savedEntities).toHaveLength(0);
    });

    it('inserts a pending_upload row and returns a signed PUT URL', async () => {
      // STARTER plan → 200 MB per-file cap; 150 MB is comfortably under.
      const { service, storageCap, repoCap } = makeService({
        usedBytes: 0,
        existingAsset: null,
        headResult: null,
        plan: OrgPlan.STARTER,
      });

      const result = await service.createPendingUpload(
        'org-1',
        'user-1',
        makeDto({ size: 150 * 1024 * 1024 }),
      );

      expect(result.uploadUrl).toContain('X-Amz-Signature');
      expect(result.asset.status).toBe(MediaAssetStatus.PENDING_UPLOAD);
      expect(result.asset.storageKey?.startsWith('raw/org-1/')).toBe(true);
      expect(result.asset.fileSize).toBe(150 * 1024 * 1024);
      expect(result.expiresAt.getTime()).toBeGreaterThan(Date.now());

      expect(storageCap.presignCalls).toHaveLength(1);
      expect(storageCap.presignCalls[0]).toMatchObject({
        contentType: 'video/mp4',
        contentLength: 150 * 1024 * 1024,
        ttlSeconds: 3600,
      });
      expect(repoCap.createdEntities).toHaveLength(1);
      expect(repoCap.createdEntities[0].status).toBe(MediaAssetStatus.PENDING_UPLOAD);
      expect(repoCap.savedEntities).toHaveLength(1);
    });

    it('rolls the row back when the presign call fails', async () => {
      const { service, repoCap } = makeService({
        usedBytes: 0,
        existingAsset: null,
        headResult: null,
        plan: OrgPlan.STARTER,
        presignError: new Error('SignatureDoesNotMatch'),
      });

      await expect(
        service.createPendingUpload(
          'org-1',
          'user-1',
          makeDto({ size: 150 * 1024 * 1024 }),
        ),
      ).rejects.toBeInstanceOf(InternalServerErrorException);

      // Row was saved first, then deleted in the cleanup branch.
      expect(repoCap.savedEntities).toHaveLength(1);
      expect(repoCap.deletedIds).toEqual([repoCap.savedEntities[0].id]);
    });
  });

  describe('finalizePendingUpload', () => {
    it('refuses SVG issuance and legacy finalization before storage IO or reservation', async () => {
      const f = makeService({ usedBytes: 0, existingAsset: makeAsset({ mimeType: 'image/svg+xml' }), headResult: null });
      await expect(f.service.createPendingUpload('org-1', 'user-1', makeDto({ filename: 'a.svg', mimeType: 'image/svg+xml' }))).rejects.toMatchObject({ status: 400 });
      await expect(f.service.finalizePendingUpload('org-1', 'media-1')).rejects.toMatchObject({ status: 400 });
      expect(f.storageCap.presignCalls).toHaveLength(0);
      expect(f.storageCap.headCalls).toHaveLength(0);
      expect(f.storageCap.copyCalls).toHaveLength(0);
      expect(f.repoCap.retirements).toHaveLength(0);
    });

    it('retains an uncertain copy reservation and refuses another write on replay', async () => {
      const asset = makeAsset({ fileSize: 1024 });
      const f = makeService({ usedBytes: 1024, existingAsset: asset, headResult: { contentLength: 1024, etag: 'fixture' }, copyError: new Error('private lost acknowledgement') });
      await expect(f.service.finalizePendingUpload('org-1', asset.id)).rejects.toMatchObject({ status: 409 });
      await expect(f.service.finalizePendingUpload('org-1', asset.id)).rejects.toMatchObject({ status: 409 });
      expect(f.storageCap.copyCalls).toHaveLength(1);
      expect(f.repoCap.retirements).toEqual([expect.objectContaining({ sourceKind: 'upload-adoption', chargedBytes: 1024 })]);
      expect(f.repoCap.savedEntities).toHaveLength(0);
      expect(f.queueCap.added).toHaveLength(0);
    });

    it('admits private-copy overlap before any copy IO and preserves the pending source on quota refusal', async () => {
      const f = makeService({ usedBytes: 400 * 1024 * 1024, existingAsset: makeAsset(), headResult: { contentLength: 300 * 1024 * 1024, etag: 'fixture' } });
      await expect(f.service.finalizePendingUpload('org-1', 'media-1')).rejects.toMatchObject({ status: 403 });
      expect(f.storageCap.copyCalls).toHaveLength(0);
      expect(f.repoCap.retirements).toHaveLength(0);
      expect(f.repoCap.savedEntities).toHaveLength(0);
    });

    it('retains the committed copy receipt after a later adoption commit failure', async () => {
      const f = makeService({ usedBytes: 0, existingAsset: makeAsset({ fileSize: 1024 }), headResult: { contentLength: 1024, etag: 'fixture' }, adoptionCommitError: new Error('private commit cause') });
      await expect(f.service.finalizePendingUpload('org-1', 'media-1')).rejects.toMatchObject({ status: 500 });
      expect(f.storageCap.copyCalls).toHaveLength(1);
      expect(f.repoCap.retirements).toEqual([expect.objectContaining({ sourceKind: 'upload-verified', chargedBytes: 1024, verifiedSha256: 'a'.repeat(64), verifiedBytes: 1024 })]);
      expect(f.queueCap.added).toHaveLength(0);
      expect(f.storageCap.deleteCalls).toHaveLength(0);
    });

    it('reads durable status without storage IO and recovers a checkpoint without another copy', async () => {
      const input: MakeServiceInput = { usedBytes: 0, existingAsset: makeAsset({ fileSize: 1024 }), headResult: { contentLength: 1024, etag: 'fixture' }, adoptionCommitError: new Error('Fixture adoption commit failure') };
      const f = makeService(input);
      await expect(f.service.finalizePendingUpload('org-1', input.existingAsset!.id)).rejects.toMatchObject({ status: 500 });
      expect(await f.service.getUploadStatus('org-1', input.existingAsset!.id)).toEqual({ mediaId: input.existingAsset!.id, phase: 'verified-copy', canRecover: true });
      expect(f.repoCap.isolationLevels).toContain('REPEATABLE READ');
      expect(f.storageCap.verificationCalls).toHaveLength(0);
      input.adoptionCommitError = undefined;
      const recovered = await f.service.recoverPendingUpload('org-1', input.existingAsset!.id);
      expect(recovered.checksumSha256).toBe('a'.repeat(64));
      expect(f.storageCap.copyCalls).toHaveLength(1);
      expect(f.storageCap.verificationCalls).toHaveLength(1);
      expect(f.repoCap.retirements).toEqual([expect.objectContaining({ sourceKind: 'pending-upload', chargedBytes: 1024 })]);
    });

    it('reports unconfirmed copies and refuses recovery without reading or copying their objects', async () => {
      const asset = makeAsset({ fileSize: 1024 });
      const f = makeService({ usedBytes: 0, existingAsset: asset, headResult: { contentLength: 1024, etag: 'fixture' }, copyError: new Error('Fixture lost copy reply') });
      await expect(f.service.finalizePendingUpload('org-1', asset.id)).rejects.toMatchObject({ status: 409 });
      expect(await f.service.getUploadStatus('org-1', asset.id)).toEqual({ mediaId: asset.id, phase: 'verification-unconfirmed', canRecover: false });
      await expect(f.service.recoverPendingUpload('org-1', asset.id)).rejects.toMatchObject({ status: 409 });
      expect(f.storageCap.copyCalls).toHaveLength(1);
      expect(f.storageCap.verificationCalls).toHaveLength(0);
    });

    it('retains an unconfirmed receipt if the separate verified-checkpoint transaction rolls back', async () => {
      const asset = makeAsset({ fileSize: 1024 });
      const f = makeService({ usedBytes: 0, existingAsset: asset, headResult: { contentLength: 1024, etag: 'fixture' }, checkpointCommitError: new Error('Fixture checkpoint failure') });
      await expect(f.service.finalizePendingUpload('org-1', asset.id)).rejects.toMatchObject({ status: 500 });
      expect(f.repoCap.retirements).toEqual([expect.objectContaining({ sourceKind: 'upload-adoption', verifiedSha256: null, verifiedBytes: null })]);
      expect(f.queueCap.added).toHaveLength(0);
    });

    it.each([false, true])('retains verified ownership after failed or mismatched readback (%s)', async mismatch => {
      const input: MakeServiceInput = { usedBytes: 0, existingAsset: makeAsset({ fileSize: 1024 }), headResult: { contentLength: 1024, etag: 'fixture' }, adoptionCommitError: new Error('Fixture adoption failure') };
      const f = makeService(input);
      await expect(f.service.finalizePendingUpload('org-1', input.existingAsset!.id)).rejects.toMatchObject({ status: 500 });
      input.adoptionCommitError = undefined;
      if (mismatch) input.readbackSha256 = 'b'.repeat(64); else input.verificationError = new Error('private provider details');
      await expect(f.service.recoverPendingUpload('org-1', input.existingAsset!.id)).rejects.toMatchObject({ status: 409 });
      expect(f.repoCap.retirements).toEqual([expect.objectContaining({ sourceKind: 'upload-verified', chargedBytes: 1024 })]);
      expect(f.storageCap.copyCalls).toHaveLength(1);
      expect(f.queueCap.added).toHaveLength(0);
    });

    it('returns fresh protected completed state idempotently without copying or reading storage', async () => {
      const blob = Object.assign(new MediaContent(), { id: 'blob-1', organizationId: 'org-1', storageKey: 'protected/org-1/fixture/source', sourceSha256: 'a'.repeat(64), mimeType: 'video/mp4', fileSize: 1024 });
      const asset = makeAsset({ status: MediaAssetStatus.PROCESSING, contentId: blob.id, storageKey: blob.storageKey, fileSize: blob.fileSize, checksumSha256: blob.sourceSha256 });
      const f = makeService({ usedBytes: 0, existingAsset: asset, existingBlob: blob, headResult: null });
      expect((await f.service.recoverPendingUpload('org-1', asset.id)).contentId).toBe(blob.id);
      expect((await f.service.recoverPendingUpload('org-1', asset.id)).contentId).toBe(blob.id);
      expect(f.storageCap.copyCalls).toHaveLength(0);
      expect(f.storageCap.verificationCalls).toHaveLength(0);
    });

    it('maps a busy recovery lock privately to409 before storage work', async () => {
      const f = makeService({ usedBytes: 0, existingAsset: makeAsset(), headResult: null, orgLockError: Object.assign(new Error('private query text'), { code: '55P03' }) });
      await expect(f.service.recoverPendingUpload('org-1', 'media-1')).rejects.toMatchObject({ status: 409 });
      expect(f.storageCap.copyCalls).toHaveLength(0);
      expect(f.storageCap.verificationCalls).toHaveLength(0);
    });

    it('refuses a missing object under the row lock even if the preflight HEAD succeeded', async () => {
      const f = makeService({ usedBytes: 0, existingAsset: makeAsset(),
        headResult: { contentLength: 1024, etag: 'verified' }, lockedHead: null });
      await expect(f.service.finalizePendingUpload('org-1', 'media-1')).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'UPLOAD_NOT_FOUND' }),
      });
      expect(f.storageCap.headCalls).toHaveLength(2);
      expect(f.repoCap.savedEntities).toHaveLength(0);
      expect(f.queueCap.added).toHaveLength(0);
    });
    it('rechecks the row under a tenant and uploader scoped write lock after HEAD', async () => {
      const f = makeService({ usedBytes: 0, existingAsset: makeAsset(), lockedAsset: null,
        headResult: { contentLength: 1024, etag: 'verified' } });
      await expect(f.service.finalizePendingUpload('org-1', 'media-1', { userId: 'user-1', isSuperAdmin: false }))
        .rejects.toBeInstanceOf(NotFoundException);
      expect(f.storageCap.headCalls).toHaveLength(1);
      expect(f.repoCap.locks).toContainEqual({ where: {
        id: 'media-1', organizationId: 'org-1', uploadedByUserId: 'user-1',
      }, lock: { mode: 'pessimistic_write' } });
      expect(f.repoCap.savedEntities).toHaveLength(0);
      expect(f.queueCap.added).toHaveLength(0);
      expect(f.storageCap.deleteCalls).toHaveLength(0);
    });

    it('rejects a row that finalized or changed key after the first read without saving it', async () => {
      for (const lockedAsset of [makeAsset({ status: MediaAssetStatus.PROCESSING }), makeAsset({ storageKey: 'changed/key' })]) {
        const f = makeService({ usedBytes: 0, existingAsset: makeAsset(), lockedAsset,
          headResult: { contentLength: 1024, etag: 'verified' } });
        await expect(f.service.finalizePendingUpload('org-1', 'media-1')).rejects.toMatchObject({ status: 409 });
        expect(f.repoCap.savedEntities).toHaveLength(0);
        expect(f.queueCap.added).toHaveLength(0);
      }
    });

    it('keeps duplicate input and worker side effects untouched when commit fails', async () => {
      const candidate = makeAsset();
      const blob = Object.assign(new MediaContent(), { id: 'blob-1', organizationId: 'org-1',
        storageKey: 'existing/key', fileSize: candidate.fileSize, mimeType: candidate.mimeType,
        checksumSha256: 'etag:verified', status: 'ready' });
      const f = makeService({ usedBytes: 0, existingAsset: candidate, existingBlob: blob,
        plan: OrgPlan.STARTER, headResult: { contentLength: candidate.fileSize, etag: 'verified' }, commitError: new Error('private-driver-cause') });
      const errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      try {
        await expect(f.service.finalizePendingUpload('org-1', 'media-1')).rejects.toBeInstanceOf(InternalServerErrorException);
        expect(f.storageCap.deleteCalls).toHaveLength(0);
        expect(f.queueCap.added).toHaveLength(0);
        expect(JSON.stringify(errorLog.mock.calls)).not.toContain('private-driver-cause');
      } finally { errorLog.mockRestore(); }
    });

    it('commits protected reuse and both raw/duplicate retirement owners without immediate deletion', async () => {
      const candidate = makeAsset();
      const originalKey = candidate.storageKey;
      const blob = Object.assign(new MediaContent(), { id: 'blob-1', organizationId: 'org-1',
        storageKey: 'protected/org-1/existing/source', fileSize: candidate.fileSize, mimeType: candidate.mimeType,
        checksumSha256: 'protected-identity', sourceSha256: 'a'.repeat(64), status: 'ready' });
      const f = makeService({ usedBytes: 0, existingAsset: candidate, existingBlob: blob,
        plan: OrgPlan.STARTER, headResult: { contentLength: candidate.fileSize, etag: 'verified' } });
      const saved = await f.service.finalizePendingUpload('org-1', 'media-1');
      expect(saved.status).toBe(MediaAssetStatus.READY);
      expect(saved.contentId).toBe('blob-1');
      expect(f.repoCap.savedEntities).toHaveLength(1);
      expect(f.storageCap.deleteCalls).toEqual([]);
      expect(f.repoCap.retirements).toEqual(expect.arrayContaining([
        expect.objectContaining({ sourceKind: 'pending-upload', objectKeys: [originalKey], chargedBytes: candidate.fileSize }),
        expect.objectContaining({ sourceKind: 'upload-copy', chargedBytes: candidate.fileSize }),
      ]));
      expect(f.queueCap.added).toHaveLength(0);
    });

    it('omits private object paths and provider causes from verification failure responses and logs', async () => {
      const f = makeService({ usedBytes: 0, existingAsset: makeAsset(), headResult: null,
        headError: new Error('private-provider-cause') });
      const errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      try {
        await expect(f.service.finalizePendingUpload('org-1', 'media-1')).rejects.toBeInstanceOf(InternalServerErrorException);
        expect(JSON.stringify(errorLog.mock.calls)).not.toContain('private-provider-cause');
        expect(JSON.stringify(errorLog.mock.calls)).not.toContain('raw/org-1');
      } finally { errorLog.mockRestore(); }
    });

    it('throws NotFoundException when the asset does not exist in the org', async () => {
      const { service } = makeService({
        usedBytes: 0,
        existingAsset: null,
        headResult: null,
      });

      await expect(
        service.finalizePendingUpload('org-1', '22222222-2222-4222-8222-222222222222'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('throws ConflictException(ALREADY_FINALIZED) when the row has moved past pending_upload', async () => {
      const { service } = makeService({
        usedBytes: 0,
        existingAsset: makeAsset({ status: MediaAssetStatus.PROCESSING }),
        headResult: null,
      });

      await expect(
        service.finalizePendingUpload('org-1', '11111111-1111-4111-8111-111111111111'),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'ALREADY_FINALIZED' satisfies MediaErrorCode,
        }),
      } as const);
    });

    it('throws ConflictException(UPLOAD_NOT_FOUND) when HeadObject returns null after retries', async () => {
      const { service, storageCap } = makeService({
        usedBytes: 0,
        existingAsset: makeAsset(),
        headResult: null,
      });

      await expect(
        service.finalizePendingUpload('org-1', '11111111-1111-4111-8111-111111111111'),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'UPLOAD_NOT_FOUND' satisfies MediaErrorCode,
        }),
      } as const);

      // Three attempts were spent trying to HEAD the object.
      expect(storageCap.headCalls).toHaveLength(3);
    });

    it('adopts a private source with its processing intent in the same transaction and no request-side Redis wait', async () => {
      const asset = makeAsset({ fileSize: 300 * 1024 * 1024 });
      const { service, storageCap, repoCap, queueCap } = makeService({
        usedBytes: 0,
        plan: OrgPlan.STARTER,
        existingAsset: asset,
        headResult: { contentLength: 300 * 1024 * 1024, etag: 'deadbeefcafef00d' },
      });

      const updated = await service.finalizePendingUpload(
        'org-1',
        '11111111-1111-4111-8111-111111111111',
      );

      expect(updated.status).toBe(MediaAssetStatus.PROCESSING);
      expect(updated.fileSize).toBe(300 * 1024 * 1024);
      expect(updated.checksumSha256).toBe('a'.repeat(64));
      expect(updated.storageKey).toMatch(/^protected\/org-1\//);
      expect(updated.contentId).toBeDefined();

      expect(storageCap.headCalls).toEqual([asset.storageKey, asset.storageKey]);
      expect(repoCap.savedEntities).toHaveLength(1);
      expect(queueCap.added).toHaveLength(0);
      expect(repoCap.dispatches).toEqual([expect.objectContaining({ organizationId: 'org-1', contentId: updated.contentId, state: 'pending', attempts: 0, attemptToken: null })]);
    });
  });

  /* `ForbiddenException` is imported above to ensure `@nestjs/common` typings
   * resolve even when no test block triggers it directly. */
  void ForbiddenException;
});
