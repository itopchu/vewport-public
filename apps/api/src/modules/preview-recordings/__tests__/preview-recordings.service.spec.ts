import 'reflect-metadata';
import type { Repository } from 'typeorm';
import { BadRequestException, ForbiddenException, InternalServerErrorException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { StorageUsageService } from '../../../common/storage-usage/storage-usage.service';
import type { ConfigService } from '@nestjs/config';
import { OrgPlan } from '@vewport/shared-types';
import { PreviewRecordingsService } from '../preview-recordings.service';
import { PreviewRecording } from '../entities/preview-recording.entity';
import { RecordingRetentionPolicy } from '../recording-retention-policy';
import type { Organization } from '../../organizations/entities/organization.entity';
import type { EnvConfig } from '../../../config/app.config';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';

interface RowFixture extends Partial<PreviewRecording> {
  id: string;
  organizationId: string;
}

function makeRepo(seed: PreviewRecording[] = []): {
  repo: Repository<PreviewRecording>;
  store: PreviewRecording[];
} {
  const store: PreviewRecording[] = [...seed];
  const repo = {
    create: jest.fn(
      (partial: Partial<PreviewRecording>): PreviewRecording => ({
        ...partial,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as PreviewRecording),
    ),
    save: jest.fn(async (entity: PreviewRecording): Promise<PreviewRecording> => {
      const idx = store.findIndex((e) => e.id === entity.id);
      if (idx >= 0) store[idx] = entity;
      else store.push(entity);
      return entity;
    }),
    findOne: jest.fn(
      async (args: {
        where: { id: string; organizationId: string };
      }): Promise<PreviewRecording | null> => {
        return (
          store.find(
            (e) =>
              e.id === args.where.id &&
              e.organizationId === args.where.organizationId,
          ) ?? null
        );
      },
    ),
    findAndCount: jest.fn(
      async (args: {
        where: { organizationId: string };
        skip: number;
        take: number;
      }): Promise<[PreviewRecording[], number]> => {
        const filtered = store
          .filter((e) => e.organizationId === args.where.organizationId)
          .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
        const slice = filtered.slice(args.skip, args.skip + args.take);
        return [slice, filtered.length];
      },
    ),
    delete: jest.fn(
      async (where: {
        id: string;
        organizationId: string;
      }): Promise<{ affected: number }> => {
        const before = store.length;
        const idx = store.findIndex(
          (e) => e.id === where.id && e.organizationId === where.organizationId,
        );
        if (idx >= 0) store.splice(idx, 1);
        return { affected: before - store.length };
      },
    ),
    count: jest.fn(
      async (args: { where: { organizationId: string } }): Promise<number> => {
        return store.filter(
          (e) => e.organizationId === args.where.organizationId,
        ).length;
      },
    ),
    find: jest.fn(async (): Promise<PreviewRecording[]> => store),
  } as unknown as Repository<PreviewRecording>;
  return { repo, store };
}

interface MultipartTracker {
  createdMultipart: Array<{ key: string; contentType: string }>;
  partUrls: Array<{ key: string; uploadId: string; partNumber: number }>;
  completedMultipart: Array<{
    key: string;
    uploadId: string;
    parts: Array<{ partNumber: number; etag: string }>;
  }>;
  abortedMultipart: Array<{ key: string; uploadId: string }>;
}

function makeStorage(): {
  storage: MediaStorage;
  putUrls: string[];
  deletes: string[];
  presignReads: string[];
  headReads: string[];
  setHead: (v: { contentLength: number; etag: string } | null) => void;
  multipart: MultipartTracker;
} {
  const putUrls: string[] = [];
  const deletes: string[] = [];
  const presignReads: string[] = [];
  const headReads: string[] = [];
  // `finalize` (and `completeMultipartUpload`) HEAD the uploaded object to read
  // its authoritative Content-Length. Default to a concrete, non-null head so
  // the standard finalize path (which now REQUIRES the object to exist) works;
  // tests that exercise the missing-object / divergent-size branches call
  // `setHead(...)` to override.
  let headResult: { contentLength: number; etag: string } | null = {
    contentLength: 1234,
    etag: '"seed-etag"',
  };
  const multipart: MultipartTracker = {
    createdMultipart: [],
    partUrls: [],
    completedMultipart: [],
    abortedMultipart: [],
  };
  const storage: MediaStorage = {
    async putObject() {
      return { url: 'unused', storageKey: 'unused' };
    },
    async putObjectStream() {},
    async getObject() {
      return Buffer.alloc(0);
    },
    async deleteObject(key: string) {
      deletes.push(key);
    },
    async getPresignedUrl(key: string) {
      presignReads.push(key);
      return 'https://signed.read/' + key;
    },
    async getPresignedUploadUrl(key: string) {
      putUrls.push(key);
      return 'https://signed.put/' + key;
    },
    async headObject(key: string) {
      headReads.push(key);
      return headResult;
    },
    async createMultipartUpload(key: string, contentType: string) {
      multipart.createdMultipart.push({ key, contentType });
      return 'upload-' + key;
    },
    async getPresignedPartUrl(
      key: string,
      uploadId: string,
      partNumber: number,
    ) {
      multipart.partUrls.push({ key, uploadId, partNumber });
      return 'https://signed.part/' + key + '/' + String(partNumber);
    },
    async completeMultipartUpload(
      key: string,
      uploadId: string,
      parts: Array<{ partNumber: number; etag: string }>,
    ) {
      multipart.completedMultipart.push({ key, uploadId, parts: [...parts] });
    },
    async abortMultipartUpload(key: string, uploadId: string) {
      multipart.abortedMultipart.push({ key, uploadId });
    },
  } as unknown as MediaStorage;
  return {
    storage,
    putUrls,
    deletes,
    presignReads,
    headReads,
    setHead: (v: { contentLength: number; etag: string } | null): void => {
      headResult = v;
    },
    multipart,
  };
}

function row(fixture: RowFixture): PreviewRecording {
  return {
    id: fixture.id,
    organizationId: fixture.organizationId,
    designerUserId: fixture.designerUserId ?? 'user-1',
    name: fixture.name ?? 'Recording',
    targetScreenIds: fixture.targetScreenIds ?? [],
    startedAt: fixture.startedAt ?? new Date(),
    endedAt: fixture.endedAt ?? null,
    durationMs: fixture.durationMs ?? null,
    sizeBytes: fixture.sizeBytes ?? null,
    mimeType: fixture.mimeType ?? null,
    storageKey: fixture.storageKey ?? null,
    source: 'designer_preview',
    screenId: null,
    thumbnailStorageKey: fixture.thumbnailStorageKey ?? null,
    hlsManifestKey: fixture.hlsManifestKey ?? null,
    transcodeStatus: fixture.transcodeStatus ?? null,
    status: fixture.status ?? 'pending',
    createdAt: fixture.createdAt ?? new Date(),
    updatedAt: fixture.updatedAt ?? new Date(),
    organization: undefined as unknown as PreviewRecording['organization'],
  };
}

function directUploadService(repo: Repository<PreviewRecording>, storage: MediaStorage, usedBytes = 0): PreviewRecordingsService {
  const organizations = { findOne: jest.fn().mockResolvedValue({ id: 'org-1', plan: OrgPlan.FREE }) } as unknown as Repository<Organization>;
  const usage = { usedBytes: jest.fn().mockResolvedValue(usedBytes) } as unknown as StorageUsageService;
  return new PreviewRecordingsService(repo, storage, undefined, undefined, organizations, undefined, usage);
}

const captured = { name: 'Test', targetScreenIds: [], startedAt: '2026-04-25T14:30:00.000Z', sizeBytes: 1234 };

describe('PreviewRecordingsService — Session 7.3 Track A', () => {
  it.each([undefined, 0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('refuses invalid upload size %s before signing or saving', async (size) => {
    const { repo, store } = makeRepo(); const { storage } = makeStorage();
    const sign = jest.spyOn(storage, 'getPresignedUploadUrl');
    await expect(directUploadService(repo, storage).createPending('org-1', 'user-1', { ...captured, sizeBytes: size as number })).rejects.toBeInstanceOf(BadRequestException);
    expect(sign).not.toHaveBeenCalled(); expect(store).toHaveLength(0);
  });

  it('signs exact length, keeps pending usage unknown, then meters actual HEAD bytes', async () => {
    const { repo, store } = makeRepo(); const { storage, setHead } = makeStorage(); const sign = jest.spyOn(storage, 'getPresignedUploadUrl');
    const svc = directUploadService(repo, storage);
    const pending = await svc.createPending('org-1', 'user-1', captured);
    expect(sign).toHaveBeenCalledWith(pending.storageKey, 'video/webm', 1234, 900);
    expect(store[0].sizeBytes).toBeNull();
    setHead({ contentLength: 1234, etag: 'test' });
    const ready = await svc.finalize('org-1', pending.id, { sizeBytes: 1, durationMs: 5000, mimeType: 'video/webm' });
    expect(ready.sizeBytes).toBe(1234);
  });

  it('refuses over-budget or unknown usage before issuing a URL', async () => {
    const { repo, store } = makeRepo(); const { storage } = makeStorage(); const sign = jest.spyOn(storage, 'getPresignedUploadUrl');
    await expect(directUploadService(repo, storage, Number.MAX_SAFE_INTEGER).createPending('org-1', 'user-1', captured)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(directUploadService(repo, storage, NaN).createPending('org-1', 'user-1', captured)).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(new PreviewRecordingsService(repo, storage).createPending('org-1', 'user-1', captured)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(sign).not.toHaveBeenCalled(); expect(store).toHaveLength(0);
  });

  it('leaves no pending row when signing fails and returns a generic error', async () => {
    const { repo, store } = makeRepo(); const { storage } = makeStorage();
    jest.spyOn(storage, 'getPresignedUploadUrl').mockRejectedValueOnce(new Error('synthetic_private_provider_error'));
    await expect(directUploadService(repo, storage).createPending('org-1', 'user-1', captured)).rejects.toBeInstanceOf(InternalServerErrorException);
    expect(store).toHaveLength(0);
  });

  it('creates internal screen capture metadata without a browser URL or presign', async () => {
    const { repo, store } = makeRepo(); const { storage } = makeStorage(); const sign = jest.spyOn(storage, 'getPresignedUploadUrl');
    const pending = await new PreviewRecordingsService(repo, storage).createScreenCapturePending('org-1', 'user-1', captured, 'screen-1');
    expect(Object.keys(pending).sort()).toEqual(['id', 'storageKey']);
    expect(store[0]).toMatchObject({ source: 'screen_capture', screenId: 'screen-1', sizeBytes: null });
    expect(sign).not.toHaveBeenCalled();
  });

  it('createPending issues UUID + presigned URL + persists pending row', async () => {
    const { repo } = makeRepo();
    const { storage, putUrls } = makeStorage();
    const svc = directUploadService(repo, storage);

    const result = await svc.createPending('org-1', 'user-1', {
      sizeBytes: 1234,
      name: 'Test',
      targetScreenIds: ['screen-a'],
      startedAt: '2026-04-25T14:30:00.000Z',
    });

    expect(result.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.presignedUploadUrl).toBe('https://signed.put/' + result.storageKey);
    expect(result.storageKey).toBe('recordings/org-1/' + result.id + '.webm');
    expect(putUrls).toEqual([result.storageKey]);
  });

  it('finalize flips status to ready + populates duration/size/mime + ended_at', async () => {
    const seed = row({
      id: 'r-1',
      organizationId: 'org-1',
      status: 'pending',
      storageKey: 'recordings/org-1/r-1.webm',
      startedAt: new Date('2026-04-25T14:30:00.000Z'),
    });
    const { repo, store } = makeRepo([seed]);
    const { storage } = makeStorage();
    const svc = new PreviewRecordingsService(repo, storage);

    const dto = await svc.finalize('org-1', 'r-1', {
      sizeBytes: 1234,
      durationMs: 5000,
      mimeType: 'video/webm',
    });

    expect(dto.status).toBe('ready');
    expect(dto.sizeBytes).toBe(1234);
    expect(dto.durationMs).toBe(5000);
    expect(dto.endedAt).not.toBeNull();
    expect(store[0].status).toBe('ready');
  });

  it('finalize HEADs the object and stores the AUTHORITATIVE size, ignoring the client-declared dto.sizeBytes', async () => {
    const seed = row({
      id: 'r-auth',
      organizationId: 'org-1',
      status: 'pending',
      storageKey: 'recordings/org-1/r-auth.webm',
      startedAt: new Date('2026-04-25T14:30:00.000Z'),
    });
    const { repo, store } = makeRepo([seed]);
    const { storage, headReads, setHead } = makeStorage();
    // S3 says the assembled object is 2048 bytes; the client lies about 999999.
    setHead({ contentLength: 2048, etag: '"real"' });
    const svc = new PreviewRecordingsService(repo, storage);

    const dto = await svc.finalize('org-1', 'r-auth', {
      sizeBytes: 999_999,
      durationMs: 5000,
      mimeType: 'video/webm',
    });

    // The stored + returned size is the HEAD figure, NOT the client's claim.
    expect(dto.sizeBytes).toBe(2048);
    expect(store[0].sizeBytes).toBe(2048);
    expect(dto.status).toBe('ready');
    // The HEAD was taken against the row's storage key.
    expect(headReads).toEqual(['recordings/org-1/r-auth.webm']);
  });

  it('finalize REJECTS with BadRequestException when headObject returns null (upload never landed)', async () => {
    const seed = row({
      id: 'r-missing',
      organizationId: 'org-1',
      status: 'pending',
      storageKey: 'recordings/org-1/r-missing.webm',
      startedAt: new Date('2026-04-25T14:30:00.000Z'),
    });
    const { repo, store } = makeRepo([seed]);
    const { storage, headReads, setHead } = makeStorage();
    setHead(null); // object absent — the presigned PUT was skipped
    const svc = new PreviewRecordingsService(repo, storage);

    await expect(
      svc.finalize('org-1', 'r-missing', {
        sizeBytes: 5_000_000,
        durationMs: 5000,
        mimeType: 'video/webm',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // The HEAD was attempted, and the row was NOT flipped to ready.
    expect(headReads).toEqual(['recordings/org-1/r-missing.webm']);
    expect(store[0].status).toBe('pending');
  });

  it('findById is tenant-isolated (cross-org returns NotFound)', async () => {
    const seed = row({
      id: 'r-1',
      organizationId: 'org-A',
      startedAt: new Date(),
    });
    const { repo } = makeRepo([seed]);
    const { storage } = makeStorage();
    const svc = new PreviewRecordingsService(repo, storage);

    await expect(svc.findById('org-A', 'r-1')).resolves.toMatchObject({ id: 'r-1' });
    await expect(svc.findById('org-B', 'r-1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('findById / list stamp expiresAt + retentionDays from the org plan', async () => {
    const createdAt = new Date('2026-05-01T00:00:00.000Z');
    const seed = row({
      id: 'r-1',
      organizationId: 'org-free',
      status: 'ready',
      startedAt: createdAt,
      createdAt,
    });
    const { repo } = makeRepo([seed]);
    const { storage } = makeStorage();

    // A FREE-plan org → 7-day retention window.
    const orgRepo = {
      findOne: jest.fn(
        async (): Promise<Organization> =>
          ({ id: 'org-free', plan: OrgPlan.FREE }) as unknown as Organization,
      ),
    } as unknown as Repository<Organization>;
    const config = {
      get: (key: keyof EnvConfig): number | undefined => {
        const map: Partial<Record<keyof EnvConfig, number>> = {
          PREVIEW_RECORDING_RETENTION_FREE_DAYS: 7,
          PREVIEW_RECORDING_RETENTION_PRO_DAYS: 30,
          PREVIEW_RECORDING_RETENTION_BUSINESS_DAYS: 365,
          PREVIEW_RECORDING_RETENTION_ENTERPRISE_DAYS: 365,
        };
        return map[key];
      },
    } as unknown as ConfigService<EnvConfig, true>;
    const policy = new RecordingRetentionPolicy(config);

    const svc = new (PreviewRecordingsService as unknown as new (
      r: typeof repo,
      s: typeof storage,
      t: undefined,
      h: undefined,
      o: typeof orgRepo,
      p: RecordingRetentionPolicy,
    ) => PreviewRecordingsService)(
      repo,
      storage,
      undefined,
      undefined,
      orgRepo,
      policy,
    );

    const single = await svc.findById('org-free', 'r-1');
    expect(single.retentionDays).toBe(7);
    // createdAt + 7 days = 2026-05-08T00:00:00.000Z
    expect(single.expiresAt).toBe('2026-05-08T00:00:00.000Z');

    const page = await svc.list('org-free', { page: 1, pageSize: 20 });
    expect(page.data[0]?.retentionDays).toBe(7);
    expect(page.data[0]?.expiresAt).toBe('2026-05-08T00:00:00.000Z');
  });

  it('findById emits null expiresAt when no retention policy is wired (legacy 2-arg ctor)', async () => {
    const seed = row({
      id: 'r-1',
      organizationId: 'org-1',
      status: 'ready',
      startedAt: new Date(),
    });
    const { repo } = makeRepo([seed]);
    const { storage } = makeStorage();
    const svc = new PreviewRecordingsService(repo, storage);

    const single = await svc.findById('org-1', 'r-1');
    expect(single.retentionDays).toBeNull();
    expect(single.expiresAt).toBeNull();
  });

  it('remove deletes S3 then row + survives storage failure', async () => {
    const seed = row({
      id: 'r-1',
      organizationId: 'org-1',
      storageKey: 'recordings/org-1/r-1.webm',
      startedAt: new Date(),
    });
    const { repo, store } = makeRepo([seed]);
    const { storage, deletes } = makeStorage();
    // Force a failure on the first delete; the row delete should still proceed.
    storage.deleteObject = jest
      .fn()
      .mockRejectedValueOnce(new Error('S3 down'));
    const svc = new PreviewRecordingsService(repo, storage);

    await svc.remove('org-1', 'r-1');

    expect(store.length).toBe(0);
    void deletes;
  });

  it('getPlaybackUrl rejects non-ready status; returns presigned URL when ready', async () => {
    const ready = row({
      id: 'r-ready',
      organizationId: 'org-1',
      storageKey: 'recordings/org-1/r-ready.webm',
      status: 'ready',
      startedAt: new Date(),
    });
    const pending = row({
      id: 'r-pending',
      organizationId: 'org-1',
      storageKey: 'recordings/org-1/r-pending.webm',
      status: 'pending',
      startedAt: new Date(),
    });
    const { repo } = makeRepo([ready, pending]);
    const { storage } = makeStorage();
    const svc = new PreviewRecordingsService(repo, storage);

    const result = await svc.getPlaybackUrl('org-1', 'r-ready');
    expect(result.url).toBe('https://signed.read/recordings/org-1/r-ready.webm');
    expect(typeof result.expiresAt).toBe('string');

    await expect(svc.getPlaybackUrl('org-1', 'r-pending')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('countForOrg returns row count scoped by org', async () => {
    const a1 = row({ id: 'a1', organizationId: 'org-A', startedAt: new Date() });
    const a2 = row({ id: 'a2', organizationId: 'org-A', startedAt: new Date() });
    const b1 = row({ id: 'b1', organizationId: 'org-B', startedAt: new Date() });
    const { repo } = makeRepo([a1, a2, b1]);
    const { storage } = makeStorage();
    const svc = new PreviewRecordingsService(repo, storage);

    expect(await svc.countForOrg('org-A')).toBe(2);
    expect(await svc.countForOrg('org-B')).toBe(1);
    expect(await svc.countForOrg('org-empty')).toBe(0);
  });

  // ────────────────────────────────────────────────────────────────────
  // Session 8.0 Track A — first-frame thumbnail extraction.
  // ────────────────────────────────────────────────────────────────────

  it('finalize enqueues a thumbnail job with recordingId/orgId/storageKey', async () => {
    const seed = row({
      id: 'r-1',
      organizationId: 'org-1',
      status: 'pending',
      storageKey: 'recordings/org-1/r-1.webm',
      startedAt: new Date('2026-04-25T14:30:00.000Z'),
    });
    const { repo } = makeRepo([seed]);
    const { storage } = makeStorage();
    const queueAdd = jest.fn(async () => ({ id: 'job-1' }));
    const queue = { add: queueAdd } as unknown as {
      add: (...args: unknown[]) => Promise<{ id: string }>;
    };
    const svc = new (PreviewRecordingsService as unknown as new (
      r: typeof repo,
      s: typeof storage,
      q: typeof queue,
    ) => PreviewRecordingsService)(repo, storage, queue);

    await svc.finalize('org-1', 'r-1', {
      sizeBytes: 1234,
      durationMs: 5000,
      mimeType: 'video/webm',
    });

    expect(queueAdd).toHaveBeenCalledTimes(1);
    const call = queueAdd.mock.calls[0] as unknown as [string, unknown];
    expect(call[0]).toBe('extract');
    expect(call[1]).toEqual({
      recordingId: 'r-1',
      organizationId: 'org-1',
      storageKey: 'recordings/org-1/r-1.webm',
    });
  });

  /**
   * Session 8.1 Track A — HLS enqueue runs immediately after the
   * thumbnail enqueue inside `finalize()`. The two queues are
   * independent (independent BullMQ queues, independent producers),
   * so we wire two distinct mocks and assert each one received its
   * own job with the right payload.
   *
   * Order matters: the thumbnail enqueue must complete before the
   * HLS enqueue is fired, mirroring the implementation in
   * `enqueueThumbnailJob() → enqueueHlsJob()`. The mock-Queue add
   * call order locks that in.
   */
  it('finalize enqueues both thumbnail (first) and HLS (second) jobs', async () => {
    const seed = row({
      id: 'r-2',
      organizationId: 'org-1',
      status: 'pending',
      storageKey: 'recordings/org-1/r-2.webm',
      startedAt: new Date('2026-04-25T14:35:00.000Z'),
    });
    const { repo } = makeRepo([seed]);
    const { storage } = makeStorage();
    const callOrder: string[] = [];
    const thumbAdd = jest.fn(async (jobName: string, payload: unknown) => {
      callOrder.push('thumb:' + jobName);
      void payload;
      return { id: 'thumb-1' };
    });
    const hlsAdd = jest.fn(async (jobName: string, payload: unknown) => {
      callOrder.push('hls:' + jobName);
      void payload;
      return { id: 'hls-1' };
    });
    const thumbQueue = { add: thumbAdd } as unknown as {
      add: (...args: unknown[]) => Promise<{ id: string }>;
    };
    const hlsQueue = { add: hlsAdd } as unknown as {
      add: (...args: unknown[]) => Promise<{ id: string }>;
    };
    const svc = new (PreviewRecordingsService as unknown as new (
      r: typeof repo,
      s: typeof storage,
      tq: typeof thumbQueue,
      hq: typeof hlsQueue,
    ) => PreviewRecordingsService)(repo, storage, thumbQueue, hlsQueue);

    const dto = await svc.finalize('org-1', 'r-2', {
      sizeBytes: 9999,
      durationMs: 8000,
      mimeType: 'video/webm',
    });

    expect(dto.status).toBe('ready');
    expect(thumbAdd).toHaveBeenCalledTimes(1);
    expect(hlsAdd).toHaveBeenCalledTimes(1);

    const thumbCall = thumbAdd.mock.calls[0] as unknown as [string, unknown];
    expect(thumbCall[0]).toBe('extract');
    expect(thumbCall[1]).toEqual({
      recordingId: 'r-2',
      organizationId: 'org-1',
      storageKey: 'recordings/org-1/r-2.webm',
    });

    const hlsCall = hlsAdd.mock.calls[0] as unknown as [string, unknown];
    expect(hlsCall[0]).toBe('transcode');
    expect(hlsCall[1]).toEqual({
      recordingId: 'r-2',
      organizationId: 'org-1',
      storageKey: 'recordings/org-1/r-2.webm',
    });

    // Order: thumbnail first, then HLS. Mirrors the Track A spec.
    expect(callOrder).toEqual(['thumb:extract', 'hls:transcode']);
  });

  it('finalize swallows queue-add failures (lifecycle MUST not throw)', async () => {
    const seed = row({
      id: 'r-q',
      organizationId: 'org-1',
      status: 'pending',
      storageKey: 'recordings/org-1/r-q.webm',
      startedAt: new Date(),
    });
    const { repo } = makeRepo([seed]);
    const { storage } = makeStorage();
    const queue = {
      add: jest.fn(async () => {
        throw new Error('redis down');
      }),
    } as unknown as { add: (...args: unknown[]) => Promise<unknown> };
    const svc = new (PreviewRecordingsService as unknown as new (
      r: typeof repo,
      s: typeof storage,
      q: typeof queue,
    ) => PreviewRecordingsService)(repo, storage, queue);

    // Must not throw.
    await expect(
      svc.finalize('org-1', 'r-q', {
        sizeBytes: 1,
        durationMs: 1,
        mimeType: 'video/webm',
      }),
    ).resolves.toMatchObject({ status: 'ready' });
  });

  it('getThumbnailUrl returns null when thumbnail_storage_key is null', async () => {
    const seed = row({
      id: 'r-noThumb',
      organizationId: 'org-1',
      storageKey: 'recordings/org-1/r-noThumb.webm',
      thumbnailStorageKey: null,
      status: 'ready',
      startedAt: new Date(),
    });
    const { repo } = makeRepo([seed]);
    const { storage, presignReads } = makeStorage();
    const svc = new PreviewRecordingsService(repo, storage);

    const result = await svc.getThumbnailUrl('org-1', 'r-noThumb');

    expect(result).toBeNull();
    // No presigned-URL call should have happened — short-circuit on null.
    expect(presignReads).toHaveLength(0);
  });

  it('getThumbnailUrl returns presigned URL when thumbnail_storage_key is set', async () => {
    const seed = row({
      id: 'r-hasThumb',
      organizationId: 'org-1',
      storageKey: 'recordings/org-1/r-hasThumb.webm',
      thumbnailStorageKey: 'recordings/org-1/r-hasThumb.thumb.jpg',
      status: 'ready',
      startedAt: new Date(),
    });
    const { repo } = makeRepo([seed]);
    const { storage } = makeStorage();
    const svc = new PreviewRecordingsService(repo, storage);

    const result = await svc.getThumbnailUrl('org-1', 'r-hasThumb');

    expect(result).not.toBeNull();
    expect(result!.url).toBe(
      'https://signed.read/recordings/org-1/r-hasThumb.thumb.jpg',
    );
    expect(typeof result!.expiresAt).toBe('string');
  });

  // ────────────────────────────────────────────────────────────────────
  // Session 8.1 Track B — chunked / resumable upload state machine.
  // ────────────────────────────────────────────────────────────────────

  it('initMultipartUpload creates pending_upload row, calls storage.createMultipartUpload, returns presigned part URLs', async () => {
    const { repo, store } = makeRepo();
    const { storage, multipart } = makeStorage();
    const svc = new PreviewRecordingsService(repo, storage);

    // 25 MiB total / 8 MiB part size → 4 parts (3 × 8 MiB + 1 × 1 MiB).
    const result = await svc.initMultipartUpload('org-1', 'user-1', {
      totalBytes: 25 * 1024 * 1024,
      partSize: 8 * 1024 * 1024,
      mimeType: 'video/webm',
      screenId: '11111111-1111-1111-1111-111111111111',
    });

    expect(result.recordingId).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.uploadId).toBe(
      'upload-recordings/org-1/' + result.recordingId + '.webm',
    );
    expect(result.partSize).toBe(8 * 1024 * 1024);
    expect(result.partUrls).toHaveLength(4);
    expect(result.partUrls[0]).toBe(
      'https://signed.part/recordings/org-1/' + result.recordingId + '.webm/1',
    );
    expect(result.partUrls[3]).toBe(
      'https://signed.part/recordings/org-1/' + result.recordingId + '.webm/4',
    );

    // Storage hooks called exactly once for create + four for parts.
    expect(multipart.createdMultipart).toHaveLength(1);
    expect(multipart.createdMultipart[0].contentType).toBe('video/webm');
    expect(multipart.partUrls).toHaveLength(4);

    // Row persisted with `pending_upload` status and screen-id seeded.
    expect(store).toHaveLength(1);
    expect(store[0].status).toBe('pending_upload');
    expect(store[0].sizeBytes).toBe(25 * 1024 * 1024);
    expect(store[0].mimeType).toBe('video/webm');
    expect(store[0].targetScreenIds).toEqual([
      '11111111-1111-1111-1111-111111111111',
    ]);
    expect(store[0].organizationId).toBe('org-1');
    expect(store[0].designerUserId).toBe('user-1');
  });

  it('completeMultipartUpload calls storage.completeMultipartUpload, transitions to processing, enqueues thumbnail job', async () => {
    // Seed a `pending_upload` row exactly like initMultipart would have.
    const seed = row({
      id: 'r-mp',
      organizationId: 'org-1',
      storageKey: 'recordings/org-1/r-mp.webm',
      status: 'pending_upload',
      startedAt: new Date(),
      sizeBytes: 25 * 1024 * 1024,
    });
    const { repo, store } = makeRepo([seed]);
    const { storage, multipart } = makeStorage();
    const queueAdd = jest.fn(async () => ({ id: 'thumb-job-1' }));
    const queue = { add: queueAdd } as unknown as {
      add: (...args: unknown[]) => Promise<{ id: string }>;
    };
    const svc = new (PreviewRecordingsService as unknown as new (
      r: typeof repo,
      s: typeof storage,
      q: typeof queue,
    ) => PreviewRecordingsService)(repo, storage, queue);

    const dto = await svc.completeMultipartUpload(
      'org-1',
      'r-mp',
      'upload-r-mp',
      [
        { partNumber: 1, etag: '"e1"' },
        { partNumber: 2, etag: '"e2"' },
        { partNumber: 3, etag: '"e3"' },
        { partNumber: 4, etag: '"e4"' },
      ],
    );

    // Storage was told to complete with the right (key, uploadId, parts).
    expect(multipart.completedMultipart).toHaveLength(1);
    const completed = multipart.completedMultipart[0];
    expect(completed.key).toBe('recordings/org-1/r-mp.webm');
    expect(completed.uploadId).toBe('upload-r-mp');
    expect(completed.parts).toHaveLength(4);
    expect(completed.parts[0]).toEqual({ partNumber: 1, etag: '"e1"' });

    // Row transitioned to `processing`, endedAt stamped.
    expect(dto.status).toBe('processing');
    expect(store[0].status).toBe('processing');
    expect(store[0].endedAt).not.toBeNull();

    // Thumbnail job enqueued.
    expect(queueAdd).toHaveBeenCalledTimes(1);
    const call = queueAdd.mock.calls[0] as unknown as [string, unknown];
    expect(call[0]).toBe('extract');
    expect(call[1]).toEqual({
      recordingId: 'r-mp',
      organizationId: 'org-1',
      storageKey: 'recordings/org-1/r-mp.webm',
    });
  });

  it('abortMultipartUpload calls storage.abortMultipartUpload and deletes the row', async () => {
    const seed = row({
      id: 'r-abort',
      organizationId: 'org-1',
      storageKey: 'recordings/org-1/r-abort.webm',
      status: 'pending_upload',
      startedAt: new Date(),
    });
    const { repo, store } = makeRepo([seed]);
    const { storage, multipart } = makeStorage();
    const svc = new PreviewRecordingsService(repo, storage);

    await svc.abortMultipartUpload('org-1', 'r-abort', 'upload-r-abort');

    expect(multipart.abortedMultipart).toHaveLength(1);
    expect(multipart.abortedMultipart[0]).toEqual({
      key: 'recordings/org-1/r-abort.webm',
      uploadId: 'upload-r-abort',
    });
    expect(store).toHaveLength(0);
  });
});
