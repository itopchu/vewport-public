import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { In, IsNull, LessThan, MoreThan, type EntityManager, type FindManyOptions, type FindOneOptions, type FindOptionsWhere, type Repository } from 'typeorm';
import { MediaAssetStatus } from '@vewport/shared-types';
import type { SweepCoordinatorService } from '../../../common/sweeps/sweep-coordinator.service';
import type { EnvConfig } from '../../../config/app.config';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';
import { MediaAsset } from '../entities/media-asset.entity';
import { MediaCleanupJob } from '../entities/media-cleanup-job.entity';
import { PendingUploadSweepService } from '../services/pending-upload-sweep.service';

const now = Date.parse('2026-11-02T10:00:00.000Z');
const privateMarker = 'private-filename-signed-url-and-database-parameter';
const cutoff = new Date(now - 24 * 60 * 60 * 1000);
function asset(id: string, storageKey: string | null = 'private/' + id): MediaAsset {
  return Object.assign(new MediaAsset(), { id, organizationId: 'org-' + id, storageKey, fileSize: 10, isSample: false });
}

function fixture(batches: MediaAsset[][], options: {
  originError?: unknown; metadataError?: unknown; queryError?: unknown;
  affected?: Record<string, number>; batchSize?: number; keyBudget?: number;
  enabled?: boolean; coordinationError?: unknown;
  vanished?: boolean; commitError?: unknown;
  activeCopies?: number;
} = {}) {
  const find = jest.fn(async (_options?: FindManyOptions<MediaAsset>) => {
    if (options.queryError) throw options.queryError;
    return batches.shift() ?? [];
  });
  const remove = jest.fn(async (criteria: FindOptionsWhere<MediaAsset>) => {
    if (options.metadataError) throw options.metadataError;
    return { affected: options.affected?.[String(criteria.id)] ?? 1, raw: [] };
  });
  const findOne = jest.fn(async (query: FindOneOptions<MediaAsset>) => {
    if (options.vanished) return null;
    const where = query.where as FindOptionsWhere<MediaAsset>;
    return asset(typeof where.id === 'string' ? where.id : 'locked', typeof where.storageKey === 'string' ? where.storageKey : undefined);
  });
  const journal = { create: (row: Partial<MediaCleanupJob>) => Object.assign(new MediaCleanupJob(), row), save: jest.fn(async (row: MediaCleanupJob) => row), count: jest.fn(async () => options.activeCopies ?? 0) };
  const deleteObject = jest.fn(async (_key: string, _signal?: AbortSignal) => {
    if (options.originError) throw options.originError;
  });
  const withLeaderLock = jest.fn(async (_key: string, _ttl: number, run: () => Promise<number>) => {
    if (options.coordinationError) throw options.coordinationError;
    return run();
  });
  const config = { get: (key: string) => {
    if (key === 'MEDIA_CLEANUP_BATCH_SIZE') return options.batchSize ?? 10;
    if (key === 'MEDIA_CLEANUP_KEYS_PER_SWEEP') return options.keyBudget ?? 25;
    if (key === 'MEDIA_CLEANUP_IO_TIMEOUT_MS') return 1000;
    if (key === 'BACKGROUND_SCHEDULERS_ENABLED') return options.enabled ?? false;
    throw new Error('Unexpected fixture config');
  } } as unknown as ConfigService<EnvConfig, true>;
  const repo = { find, findOne, delete: remove, manager: {
    transaction: async <T>(run: (manager: EntityManager) => Promise<T>): Promise<T> => {
      const result = await run({ getRepository: (entity: unknown) => entity === MediaCleanupJob ? journal : repo } as unknown as EntityManager);
      if (options.commitError) throw options.commitError;
      return result;
    },
  } };
  const service = new PendingUploadSweepService(
    repo as unknown as Repository<MediaAsset>,
    { deleteObject } as unknown as MediaStorage,
    config,
    { withLeaderLock } as unknown as SweepCoordinatorService,
  );
  return { service, find, findOne, remove, deleteObject, withLeaderLock, options, journal };
}

describe('PendingUploadSweepService retention and bounded retries', () => {
  it('preserves the recovery entry and raw object before origin IO when a copy phase is active', async () => {
    const f = fixture([[asset('a')]], { activeCopies: 1 });
    expect(await f.service.sweep()).toBe(0);
    expect(f.journal.count).toHaveBeenCalledWith({ where: { organizationId: 'org-a', sourceId: 'a', sourceKind: In(['upload-adoption', 'upload-verified']) } });
    expect(f.deleteObject).not.toHaveBeenCalled();
    expect(f.remove).not.toHaveBeenCalled();
    expect(f.journal.save).not.toHaveBeenCalled();
  });
  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(now);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

  it('retains the pending row and its hold when origin deletion fails', async () => {
    const f = fixture([[asset('a')]], { originError: new Error(privateMarker) });
    expect(await f.service.sweep()).toBe(0);
    expect(f.remove).not.toHaveBeenCalled();
    expect(f.deleteObject).toHaveBeenCalledWith('private/a', expect.any(AbortSignal));
    expect(Logger.prototype.error).toHaveBeenCalledWith(
      'Pending-upload origin deletion failed; reservation retained for retry', expect.any(String),
    );
    expect(JSON.stringify(jest.mocked(Logger.prototype.error).mock.calls)).not.toContain(privateMarker);
  });

  it('retains metadata after an aborted origin operation too', async () => {
    const f = fixture([[asset('a')]], { originError: new DOMException(privateMarker, 'AbortError') });
    expect(await f.service.sweep()).toBe(0);
    expect(f.remove).not.toHaveBeenCalled();
  });

  it('takes a fresh scoped row lock before any origin deletion and skips a stale candidate', async () => {
    const f = fixture([[asset('a')]], { vanished: true });
    expect(await f.service.sweep()).toBe(0);
    expect(f.findOne).toHaveBeenCalledWith({
      select: { id: true, organizationId: true, storageKey: true, fileSize: true, isSample: true }, lock: { mode: 'pessimistic_write' },
      where: { id: 'a', organizationId: 'org-a', storageKey: 'private/a',
        status: MediaAssetStatus.PENDING_UPLOAD, contentId: IsNull(), createdAt: LessThan(cutoff) },
    });
    expect(f.deleteObject).not.toHaveBeenCalled();
    expect(f.remove).not.toHaveBeenCalled();
  });

  it('does not count a deletion whose transaction failed to commit', async () => {
    const f = fixture([[asset('a')]], { commitError: new Error(privateMarker) });
    expect(await f.service.sweep()).toBe(0);
    expect(f.remove).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(jest.mocked(Logger.prototype.error).mock.calls)).not.toContain(privateMarker);
  });

  it('counts actual removals and scopes them to the selected org, key, status, age and linkage', async () => {
    const f = fixture([[asset('a'), asset('b')]], { affected: { a: 0, b: 1 } });
    expect(await f.service.sweep()).toBe(1);
    expect(f.remove.mock.calls.map(([where]) => where)).toEqual(['a', 'b'].map(id => ({
      id, organizationId: 'org-' + id, storageKey: 'private/' + id,
      status: MediaAssetStatus.PENDING_UPLOAD, contentId: IsNull(), createdAt: LessThan(cutoff),
    })));
    expect(Logger.prototype.log).toHaveBeenCalledWith(
      'Pending-upload sweep reaped 1 of 2 rows older than ' + cutoff.toISOString(),
    );
  });

  it('moves a successfully deleted pending row into durable quarantined writer debt', async () => {
    const f = fixture([[asset('a')]]);
    expect(await f.service.sweep()).toBe(1);
    expect(f.journal.save).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-a', sourceKind: 'pending-upload', sourceId: 'a', objectKeys: ['private/a'], chargedBytes: 10 }));
  });

  it('retains the hold when metadata deletion fails and retries on a later pass', async () => {
    const a = asset('a');
    const f = fixture([[a], [], [a]], { metadataError: new Error(privateMarker) });
    expect(await f.service.sweep()).toBe(0);
    f.options.metadataError = undefined;
    expect(await f.service.sweep()).toBe(1);
    expect(f.deleteObject).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(jest.mocked(Logger.prototype.error).mock.calls)).not.toContain(privateMarker);
  });

  it('bounds and projects discovery using existing configured row and key budgets', async () => {
    const f = fixture([[]], { batchSize: 7, keyBudget: 3 });
    expect(await f.service.sweep()).toBe(0);
    expect(f.find).toHaveBeenCalledWith({
      select: { id: true, organizationId: true, storageKey: true },
      where: { status: MediaAssetStatus.PENDING_UPLOAD, contentId: IsNull(), createdAt: LessThan(cutoff) },
      order: { id: 'ASC' }, take: 3,
    });
    expect(f.deleteObject).not.toHaveBeenCalled();
  });

  it('moves past failed entries and wraps without an unbounded catch-up loop', async () => {
    const f = fixture([[asset('a')], [asset('b')], [], [asset('a')]], {
      originError: new Error(privateMarker), batchSize: 1,
    });
    expect(await f.service.sweep()).toBe(0);
    f.options.originError = undefined;
    expect(await f.service.sweep()).toBe(1);
    expect(await f.service.sweep()).toBe(1);
    expect(f.find).toHaveBeenCalledTimes(4);
    expect(f.find.mock.calls[1]?.[0]?.where).toMatchObject({ id: MoreThan('a') });
    expect(f.find.mock.calls[2]?.[0]?.where).toMatchObject({ id: MoreThan('b') });
    expect(f.find.mock.calls[3]?.[0]?.where).not.toHaveProperty('id');
    expect(f.deleteObject.mock.calls.map(([key]) => key)).toEqual(['private/a', 'private/b', 'private/a']);
  });

  it('keeps malformed pending entries with missing object keys', async () => {
    const f = fixture([[asset('a', null)]]);
    expect(await f.service.sweep()).toBe(0);
    expect(f.deleteObject).not.toHaveBeenCalled();
    expect(f.remove).not.toHaveBeenCalled();
    expect(Logger.prototype.error).toHaveBeenCalledWith(
      'Pending upload has no object key; reservation retained', expect.any(String),
    );
  });

  it('releases its local guard after a private query error', async () => {
    const f = fixture([[asset('a')]], { queryError: { detail: privateMarker } });
    expect(await f.service.sweep()).toBe(0);
    f.options.queryError = undefined;
    expect(await f.service.sweep()).toBe(1);
    expect(JSON.stringify(jest.mocked(Logger.prototype.error).mock.calls)).not.toContain(privateMarker);
  });

  it('prevents overlapping local ticks while an origin operation is pending', async () => {
    const f = fixture([[asset('a')]]);
    let release: (() => void) | undefined;
    const pending = new Promise<void>(resolve => { release = resolve; });
    f.deleteObject.mockImplementationOnce(async () => pending);
    const first = f.service.sweep();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(f.deleteObject).toHaveBeenCalledTimes(1);
    expect(await f.service.sweep()).toBe(0);
    release?.();
    expect(await first).toBe(1);
    expect(f.find).toHaveBeenCalledTimes(1);
  });

  it('handles a rejected coordinator tick without an unhandled promise or private cause', async () => {
    jest.useFakeTimers();
    const f = fixture([[]], { enabled: true, coordinationError: new Error(privateMarker) });
    f.service.onModuleInit();
    await jest.advanceTimersByTimeAsync(3_600_000);
    expect(f.withLeaderLock).toHaveBeenCalledTimes(1);
    expect(f.find).not.toHaveBeenCalled();
    expect(Logger.prototype.error).toHaveBeenCalledWith('Pending-upload sweep coordination failed', expect.any(String));
    expect(JSON.stringify(jest.mocked(Logger.prototype.error).mock.calls)).not.toContain(privateMarker);
    await f.service.onApplicationShutdown();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('leaves scheduling disarmed on request-only API replicas', async () => {
    jest.useFakeTimers();
    const f = fixture([[]]);
    f.service.onModuleInit();
    expect(jest.getTimerCount()).toBe(0);
    await f.service.onApplicationShutdown();
  });
});
