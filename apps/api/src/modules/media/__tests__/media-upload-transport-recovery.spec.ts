import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { ForbiddenException, Logger, ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource, EntityManager } from 'typeorm';
import { OrgRole } from '@vewport/shared-types';
import type { EnvConfig } from '../../../config/app.config';
import { Organization } from '../../organizations/entities/organization.entity';
import { Membership } from '../../organizations/entities/membership.entity';
import { User } from '../../users/entities/user.entity';
import { MediaUploadGrant } from '../entities/media-upload-grant.entity';
import { MediaCleanupJob } from '../entities/media-cleanup-job.entity';
import type { MediaService } from '../media.service';
import { MediaUploadGrantsService } from '../services/media-upload-grants.service';
import { MediaUploadTransportService } from '../services/media-upload-transport.service';
import { createOwnedTusStore, OWNED_TUS_PART_BYTES, transportReservationBytes, type OwnedTusCreateStore, type OwnedMultipartCompletion, type OwnedObjectDigest } from '../util/owned-tus-store.util';

jest.mock('../util/owned-tus-store.util', () => ({
  ...jest.requireActual<typeof import('../util/owned-tus-store.util')>('../util/owned-tus-store.util'),
  createOwnedTusStore: jest.fn(),
}));

const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const GRANT = '33333333-3333-4333-8333-333333333333';
const principal = { orgId: ORG, userId: USER };
interface Lookup { where: Record<string, unknown> }

/** A controlled repository boundary, not a PostgreSQL/locking proof. */
function fixture() {
  let row: MediaUploadGrant = Object.assign(new MediaUploadGrant(), {
    id: GRANT, organizationId: ORG, createdByUserId: USER,
    clientNonce: '44444444-4444-4444-8444-444444444444', filename: 'fixture.png', mimeType: 'image/png',
    expectedBytes: 128, generation: 1 as const, stagingPrefix: 'uploads/' + ORG + '/' + GRANT + '/1/',
    state: 'uncertain' as const, createdAt: new Date(Date.now()-5000), expiresAt: new Date(Date.now()+60000), closedAt: null,
    transportAttemptId: '55555555-5555-4555-8555-555555555555', transportReservedBytes: transportReservationBytes(128, 16384),
    multipartUploadId: 'synthetic-private-multipart', transportStartedAt: new Date(Date.now()-1000), transportCreatedAt: null,
    transportOffset: 0, writeOperationId: null, writeOffset: null, writeBytes: null, writeSha256: null,
    writeStartedAt: null, writeAcknowledgedAt: null, writeETag: null,
    finishOperationId: null, finishStartedAt: null, finishAcknowledgedAt: null, finishETag: null,
    finishVersionId: null, finishSha256: null, finishVerifiedAt: null,
    adoptionReceiptId: null, adoptionStartedAt: null, adoptedContentId: null, adoptedAt: null,
    stagingCleanupReceiptId: null, stagingClosedAt: null, cancellationRequestedAt: null,
  });
  let hold: MediaCleanupJob = Object.assign(new MediaCleanupJob(), {
    id: '66666666-6666-4666-8666-666666666666', organizationId: ORG, sourceKind: 'upload-transport' as const, sourceId: GRANT,
    objectKeys: [row.stagingPrefix+'source', row.stagingPrefix+'source.info', row.stagingPrefix+'source.part'],
    chargedBytes: row.transportReservedBytes, verifiedBytes: null, verifiedSha256: null, inventoryBytes: 0, expectedRevision: null,
  });
  const authority = { member: true, role: OrgRole.EDITOR, suspended: false, disabled: false, verified: true,
    failPreparedCommit: false, failWriteAdmission: false, failWriteCommit: false,
    failFinishAdmission: false, failFinishAck: false, failFinishVerified: false };
  const queries: Lookup[] = [];
  const grantsRepo = {
    findOne: jest.fn(async (query: Lookup) => {
      queries.push(query);
      return Object.entries(query.where).every(([key, value]) => Reflect.get(row, key) === value) ? row : null;
    }),
    save: jest.fn(async (value: MediaUploadGrant) => { row = value; return value; }),
  };
  const manager = { getRepository(entity: unknown): unknown {
    if (entity === Organization) return { findOne: async (query: Lookup) => query.where['id'] === ORG ? { id: ORG, suspendedAt: authority.suspended ? new Date() : null } : null };
    if (entity === Membership) return { findOne: async (query: Lookup) => authority.member && query.where['organizationId'] === ORG ? { role: authority.role } : null };
    if (entity === User) return { findOne: async () => ({ disabledAt: authority.disabled ? new Date() : null, deletedAt: null, emailVerified: authority.verified, mustSetPassword: false }) };
    if (entity === MediaUploadGrant) return grantsRepo;
    if (entity === MediaCleanupJob) return { find: async (query: Lookup) => query.where['organizationId'] === hold.organizationId && query.where['sourceId'] === hold.sourceId ? [hold] : [] };
    throw new Error('Unexpected repository boundary');
  } } as unknown as EntityManager;
  const source = { transaction: jest.fn(async (work: (manager: EntityManager) => Promise<unknown>) => {
    const previous = structuredClone({ row, hold });
    try {
      const result = await work(manager);
      if (authority.failFinishAdmission && row.finishOperationId !== null && row.finishAcknowledgedAt === null) {
        authority.failFinishAdmission = false; throw new Error('Synthetic completion admission commit failure');
      }
      if (authority.failFinishAck && row.finishAcknowledgedAt !== null) {
        authority.failFinishAck = false; throw new Error('Synthetic completion ACK commit failure');
      }
      if (authority.failFinishVerified && row.finishVerifiedAt !== null) {
        authority.failFinishVerified = false; throw new Error('Synthetic verified completion commit failure');
      }
      if (authority.failWriteAdmission && row.writeOperationId !== null && row.writeAcknowledgedAt === null) {
        authority.failWriteAdmission = false; throw new Error('Synthetic writer admission commit failure');
      }
      if (authority.failWriteCommit && row.writeAcknowledgedAt !== null) {
        authority.failWriteCommit = false; throw new Error('Synthetic chunk ACK commit failure');
      }
      if (authority.failPreparedCommit && row.state === 'prepared') {
        authority.failPreparedCommit = false;
        throw new Error('Synthetic prepared commit failure');
      }
      return result;
    } catch (error: unknown) { row = previous.row; hold = previous.hold; throw error; }
  }) } as unknown as DataSource;
  const values: Record<string, string | number> = { UPLOAD_TRANSPORT_LOCAL_CONCURRENCY: 1, UPLOAD_TRANSPORT_TIMEOUT_MS: 1000,
    UPLOAD_TRANSPORT_METADATA_BYTES: 16384, STORAGE_BUCKET: 'fixture-bucket', STORAGE_REGION: 'us-east-1', STORAGE_DRIVER: 'minio',
    STORAGE_ENDPOINT: 'http://unused.fixture.invalid', STORAGE_ACCESS_KEY: 'synthetic-key', STORAGE_SECRET_KEY: 'synthetic-secret' };
  const config = { get: (key: string) => values[key] } as unknown as ConfigService<EnvConfig, true>;
  const store = { create: jest.fn<Promise<void>, [string, number, string]>(async () => undefined),
    complete: jest.fn<Promise<OwnedObjectDigest>, [string, number, string, string, string, (identity: OwnedMultipartCompletion) => Promise<void>]>(async (_key, bytes, _mime, _mpu, _etag, onCompleted) => {
      await onCompleted({ etag: '"completed-etag"', versionId: 'fixture-version' });
      return { contentLength: bytes, sha256: 'a'.repeat(64) };
    }),
    verifyCompleted: jest.fn<Promise<OwnedObjectDigest>, [string, number, string, OwnedMultipartCompletion]>(async (_key, bytes) => ({ contentLength: bytes, sha256: 'a'.repeat(64) })),
    appendChunk: jest.fn<Promise<string>, [string, number, string, string, number, string | null, Buffer]>(async () => '"synthetic-etag"'),
    retireQuiescent: jest.fn<ReturnType<OwnedTusCreateStore['retireQuiescent']>, Parameters<OwnedTusCreateStore['retireQuiescent']>>(async () => undefined),
    inspectEmpty: jest.fn<Promise<void>, [string, number, string, string]>(async () => undefined), close: jest.fn() };
  const signalState: { signal?: AbortSignal } = {};
  jest.mocked(createOwnedTusStore).mockImplementation((_options, signal) => { signalState.signal = signal; return store as OwnedTusCreateStore; });
  const grants = new MediaUploadGrantsService(source, config, {} as MediaService);
  const transport = new MediaUploadTransportService(config, grants);
  return { grants, transport, store, config, authority, queries, signalState, get row() { return row; }, get hold() { return hold; } };
}

describe('owned empty-creation recovery', () => {
  beforeEach(() => { jest.clearAllMocks(); jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined); });
  afterEach(() => { jest.restoreAllMocks(); });

  it('recovers the same grant after positive inspection, retaining its charged ownership and private identity', async () => {
    const rig = fixture();
    const bytes = rig.hold.chargedBytes;
    const id = rig.row.multipartUploadId;
    const result = await rig.transport.recoverForGrant(principal, GRANT);
    expect(result).toMatchObject({ id: GRANT, state: 'prepared', canUpload: false, reservedBytes: bytes });
    expect(rig.row.multipartUploadId).toBe(id);
    expect(rig.hold.chargedBytes).toBe(bytes);
    expect(rig.store.inspectEmpty).toHaveBeenCalledTimes(1);
    expect(rig.store.create).not.toHaveBeenCalled();
    expect(rig.store.close).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain(id);
    expect(JSON.stringify(result)).not.toContain('uploads/');
    expect(rig.queries.every(query => query.where['organizationId'] === ORG && query.where['createdByUserId'] === USER)).toBe(true);
  });

  it('prepared replay performs no origin I/O or new creation', async () => {
    const rig = fixture();
    await rig.transport.recoverForGrant(principal, GRANT);
    await rig.transport.recoverForGrant(principal, GRANT);
    expect(rig.store.inspectEmpty).toHaveBeenCalledTimes(1);
    expect(rig.store.create).not.toHaveBeenCalled();
  });

  it.each(['foreign-creator', 'foreign-org', 'suspended', 'removed', 'viewer', 'disabled', 'unverified'])('refuses %s before opening the provider', async kind => {
    const rig = fixture();
    const actor = { ...principal };
    if (kind === 'foreign-creator') actor.userId = '77777777-7777-4777-8777-777777777777';
    if (kind === 'foreign-org') actor.orgId = '88888888-8888-4888-8888-888888888888';
    if (kind === 'suspended') rig.authority.suspended = true;
    if (kind === 'removed') rig.authority.member = false;
    if (kind === 'viewer') rig.authority.role = OrgRole.VIEWER;
    if (kind === 'disabled') rig.authority.disabled = true;
    if (kind === 'unverified') rig.authority.verified = false;
    await expect(rig.transport.recoverForGrant(actor, GRANT)).rejects.toThrow();
    expect(createOwnedTusStore).not.toHaveBeenCalled();
    expect(rig.row.state).toBe('uncertain');
    expect(rig.hold.chargedBytes).toBe(transportReservationBytes(128, 16384));
  });

  it('keeps unknown provider identity charged without attempting provider discovery or creation', async () => {
    const rig = fixture(); rig.row.multipartUploadId = null;
    await expect(rig.transport.recoverForGrant(principal, GRANT)).rejects.toThrow('identity is unconfirmed');
    expect(createOwnedTusStore).not.toHaveBeenCalled();
    expect(rig.hold.chargedBytes).toBe(transportReservationBytes(128, 16384));
  });

  it('retains uncertainty after an inspection error and permits a later read-only retry', async () => {
    const rig = fixture();
    rig.store.inspectEmpty.mockRejectedValueOnce(new Error('private provider detail'));
    await expect(rig.transport.recoverForGrant(principal, GRANT)).rejects.toThrow(ServiceUnavailableException);
    expect(rig.row.state).toBe('uncertain');
    expect(JSON.stringify(jest.mocked(Logger.prototype.error).mock.calls)).not.toContain('private provider detail');
    await expect(rig.transport.recoverForGrant(principal, GRANT)).resolves.toMatchObject({ state: 'prepared', canUpload: false });
    expect(rig.store.create).not.toHaveBeenCalled();
  });

  it('rechecks role after origin I/O and refuses promotion after demotion', async () => {
    const rig = fixture();
    rig.store.inspectEmpty.mockImplementation(async () => { rig.authority.role = OrgRole.VIEWER; });
    await expect(rig.transport.recoverForGrant(principal, GRANT)).rejects.toThrow(ForbiddenException);
    expect(rig.row.state).toBe('uncertain');
    expect(rig.row.transportCreatedAt).toBeNull();
    expect(rig.hold.chargedBytes).toBe(transportReservationBytes(128, 16384));
  });

  it('rolls back a failed prepared commit and recovers through the same attempt', async () => {
    const rig = fixture(); rig.authority.failPreparedCommit = true;
    const attempt = rig.row.transportAttemptId;
    await expect(rig.transport.recoverForGrant(principal, GRANT)).rejects.toThrow(ServiceUnavailableException);
    expect(rig.row.state).toBe('uncertain');
    expect(rig.row.transportCreatedAt).toBeNull();
    await rig.transport.recoverForGrant(principal, GRANT);
    expect(rig.row.state).toBe('prepared');
    expect(rig.row.transportAttemptId).toBe(attempt);
    expect(rig.store.create).not.toHaveBeenCalled();
  });

  it('refuses a provider identity changed after inspection without releasing capacity', async () => {
    const rig = fixture();
    rig.store.inspectEmpty.mockImplementation(async () => { rig.row.multipartUploadId = 'replacement-private-id'; });
    await expect(rig.transport.recoverForGrant(principal, GRANT)).rejects.toThrow('recovery identity changed');
    expect(rig.row.state).toBe('uncertain');
    expect(rig.hold.chargedBytes).toBe(transportReservationBytes(128, 16384));
  });

  it('accepts an exact concurrent recovery replay without renewing its prepared checkpoint', async () => {
    const rig = fixture();
    const first = await rig.grants.beginTransportRecovery(principal, GRANT);
    const second = await rig.grants.beginTransportRecovery(principal, GRANT);
    if (first.kind !== 'inspect' || second.kind !== 'inspect') throw new Error('Expected original inspection plans');
    await rig.grants.markTransportRecovered(principal, first.plan);
    const checkpoint = rig.row.transportCreatedAt;
    await rig.grants.markTransportRecovered(principal, second.plan);
    await rig.grants.markTransportPrepared(principal, first.plan);
    expect(rig.row.transportCreatedAt).toBe(checkpoint);
    expect(rig.hold.chargedBytes).toBe(transportReservationBytes(128, 16384));
  });

  it('does not renew an expired physical grant or release its capacity', async () => {
    const rig = fixture(); const expired = new Date(Date.now()-1000); rig.row.expiresAt = expired;
    const result = await rig.transport.recoverForGrant(principal, GRANT);
    expect(result.expiresAt).toBe(expired.toISOString());
    await expect(rig.grants.cancel(principal, GRANT)).resolves.toMatchObject({ progress: { phase: 'cancellation-requested' }, reservedBytes: transportReservationBytes(128, 16384) });
    expect(rig.hold.chargedBytes).toBe(transportReservationBytes(128, 16384));
  });

  it('shares the local concurrency slot and releases it after inspection', async () => {
    const rig = fixture(); let release: (() => void) | undefined;
    rig.store.inspectEmpty.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    const first = rig.transport.recoverForGrant(principal, GRANT);
    await new Promise(resolve => setImmediate(resolve));
    await expect(rig.transport.recoverForGrant(principal, GRANT)).rejects.toThrow('busy');
    if (!release) throw new Error('Inspection not started');
    release(); await first;
    await expect(rig.transport.recoverForGrant(principal, GRANT)).resolves.toMatchObject({ state: 'prepared' });
  });
});

describe('owned chunk writers', () => {
  const operation = '77777777-7777-4777-8777-777777777777';
  const nextOperation = '88888888-8888-4888-8888-888888888888';
  const body = Buffer.alloc(128, 7);
  function prepared(bytes = 128) {
    const rig = fixture();
    rig.row.state = 'prepared'; rig.row.transportCreatedAt = new Date(Date.now()-500);
    rig.row.expectedBytes = bytes;
    rig.row.transportReservedBytes = transportReservationBytes(bytes, 16384);
    rig.hold.chargedBytes = rig.row.transportReservedBytes;
    return rig;
  }
  beforeEach(() => { jest.clearAllMocks(); jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined); });
  afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

  it('commits writer identity and digest before bytes, then advances the same charged grant', async () => {
    const rig = prepared(); const reserved = rig.hold.chargedBytes;
    rig.store.appendChunk.mockImplementation(async (_key, _total, _mime, _mpu, offset, previous, bytes) => {
      expect(rig.row.writeOperationId).toBe(operation);
      expect(rig.row.writeSha256).toBe(createHash('sha256').update(body).digest('hex'));
      expect(rig.row.writeAcknowledgedAt).toBeNull(); expect(rig.row.transportOffset).toBe(0);
      expect(offset).toBe(0); expect(previous).toBeNull(); expect(bytes.equals(body)).toBe(true);
      return '"part-one"';
    });
    await expect(rig.transport.appendForGrant(principal, GRANT, operation, 0, body)).resolves.toEqual({ operationId: operation, offset: 128 });
    expect(rig.row.writeAcknowledgedAt).toBeInstanceOf(Date);
    expect(rig.row.writeETag).toBe('"part-one"'); expect(rig.hold.chargedBytes).toBe(reserved);
    expect(rig.store.create).not.toHaveBeenCalled();
    expect(await rig.grants.read(principal, { id: GRANT })).toMatchObject({ state: 'prepared', canUpload: false });
  });

  it('returns a lost-reply replay without another provider read/write or checkpoint renewal', async () => {
    const rig = prepared();
    const first = await rig.transport.appendForGrant(principal, GRANT, operation, 0, body);
    const acknowledged = rig.row.writeAcknowledgedAt;
    jest.mocked(createOwnedTusStore).mockClear();
    await expect(rig.transport.appendForGrant(principal, GRANT, operation, 0, body)).resolves.toEqual(first);
    expect(createOwnedTusStore).not.toHaveBeenCalled(); expect(rig.row.writeAcknowledgedAt).toBe(acknowledged);
  });

  it('normalizes UUID casing so a canonical replay cannot become an unresolved new operation', async () => {
    const rig = prepared(); const upper = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
    await rig.transport.appendForGrant(principal, GRANT, upper, 0, body);
    await expect(rig.transport.appendForGrant(principal, GRANT, upper.toLowerCase(), 0, body)).resolves.toEqual({ operationId: upper.toLowerCase(), offset: 128 });
    expect(rig.store.appendChunk).toHaveBeenCalledTimes(1);
  });

  it('refuses changed bytes under the same acknowledged operation', async () => {
    const rig = prepared(); await rig.transport.appendForGrant(principal, GRANT, operation, 0, body);
    await expect(rig.transport.appendForGrant(principal, GRANT, operation, 0, Buffer.alloc(128, 8))).rejects.toThrow('input changed');
    expect(rig.store.appendChunk).toHaveBeenCalledTimes(1);
  });

  it('rejects stale offsets and fresh IDs after all bytes have been acknowledged', async () => {
    const rig = prepared(); await rig.transport.appendForGrant(principal, GRANT, operation, 0, body);
    await expect(rig.transport.appendForGrant(principal, GRANT, nextOperation, 0, body)).rejects.toThrow('offset');
    await expect(rig.transport.appendForGrant(principal, GRANT, nextOperation, 128, body)).rejects.toThrow('offset');
    expect(rig.store.appendChunk).toHaveBeenCalledTimes(1);
  });

  it('resumes a next fixed chunk using the prior durable ETag, retaining total capacity', async () => {
    const rig = prepared(OWNED_TUS_PART_BYTES + 128); const reserved = rig.hold.chargedBytes;
    await rig.transport.appendForGrant(principal, GRANT, operation, 0, Buffer.alloc(OWNED_TUS_PART_BYTES, 3));
    await rig.transport.appendForGrant(principal, GRANT, nextOperation, OWNED_TUS_PART_BYTES, body);
    expect(rig.store.appendChunk.mock.calls[1]?.[4]).toBe(OWNED_TUS_PART_BYTES);
    expect(rig.store.appendChunk.mock.calls[1]?.[5]).toBe('"synthetic-etag"');
    expect(rig.row.transportOffset).toBe(OWNED_TUS_PART_BYTES + 128);
    expect(rig.hold.chargedBytes).toBe(reserved);
  });

  it('does no provider I/O when the durable writer admission fails to commit', async () => {
    const rig = prepared(); rig.authority.failWriteAdmission = true;
    await expect(rig.transport.appendForGrant(principal, GRANT, operation, 0, body)).rejects.toThrow(ServiceUnavailableException);
    expect(createOwnedTusStore).not.toHaveBeenCalled(); expect(rig.row.writeOperationId).toBeNull();
    await expect(rig.transport.appendForGrant(principal, GRANT, operation, 0, body)).resolves.toMatchObject({ offset: 128 });
  });

  it('retains the original writer after a positive provider ACK and failed DB checkpoint', async () => {
    const rig = prepared(); rig.authority.failWriteCommit = true;
    await expect(rig.transport.appendForGrant(principal, GRANT, operation, 0, body)).rejects.toThrow(ServiceUnavailableException);
    expect(rig.row.transportOffset).toBe(0); expect(rig.row.writeOperationId).toBe(operation);
    expect(rig.row.writeAcknowledgedAt).toBeNull();
    await expect(rig.transport.appendForGrant(principal, GRANT, operation, 0, body)).rejects.toThrow('unconfirmed');
    await expect(rig.transport.appendForGrant(principal, GRANT, nextOperation, 0, body)).rejects.toThrow('unresolved');
    expect(rig.store.appendChunk).toHaveBeenCalledTimes(1);
  });

  it('blocks replacement after provider failure even if the writer is old or the grant expires', async () => {
    const rig = prepared(); const reserved = rig.hold.chargedBytes;
    rig.store.appendChunk.mockRejectedValueOnce(new Error('private provider detail'));
    await expect(rig.transport.appendForGrant(principal, GRANT, operation, 0, body)).rejects.toThrow(ServiceUnavailableException);
    rig.row.writeStartedAt = new Date(0); rig.row.expiresAt = new Date(1);
    await expect(rig.transport.appendForGrant(principal, GRANT, nextOperation, 0, body)).rejects.toThrow('unresolved');
    await rig.transport.recoverForGrant(principal, GRANT);
    expect(rig.row.writeOperationId).toBe(operation); expect(rig.row.writeAcknowledgedAt).toBeNull();
    expect(rig.hold.chargedBytes).toBe(reserved);
    expect(JSON.stringify(jest.mocked(Logger.prototype.error).mock.calls)).not.toContain('private provider detail');
  });

  it('fences a second transport instance through the shared durable writer boundary', async () => {
    const rig = prepared(); let finish: ((value: string) => void) | undefined;
    rig.store.appendChunk.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const first = rig.transport.appendForGrant(principal, GRANT, operation, 0, body);
    await new Promise(resolve => setImmediate(resolve));
    if (!finish) throw new Error('Provider write not started');
    const second = new MediaUploadTransportService(rig.config, rig.grants);
    await expect(second.appendForGrant(principal, GRANT, nextOperation, 0, body)).rejects.toThrow('unresolved');
    finish('"part-one"'); await first;
    expect(rig.store.appendChunk).toHaveBeenCalledTimes(1);
  });

  it('rejects a late ACK after its writer identity has changed', async () => {
    const rig = prepared(OWNED_TUS_PART_BYTES + 128);
    const digest = createHash('sha256').update(Buffer.alloc(OWNED_TUS_PART_BYTES)).digest('hex');
    const first = await rig.grants.beginChunkWrite(principal, GRANT, operation, 0, OWNED_TUS_PART_BYTES, digest);
    if (first.kind !== 'write') throw new Error('Expected first writer');
    await rig.grants.acknowledgeChunkWrite(principal, first.plan, '"part-one"');
    await rig.grants.beginChunkWrite(principal, GRANT, nextOperation, OWNED_TUS_PART_BYTES, 128, createHash('sha256').update(body).digest('hex'));
    await expect(rig.grants.acknowledgeChunkWrite(principal, first.plan, '"part-one"')).rejects.toThrow('identity changed');
    expect(rig.row.writeOperationId).toBe(nextOperation); expect(rig.row.transportOffset).toBe(OWNED_TUS_PART_BYTES);
  });

  it('rechecks current authority after a provider ACK and leaves the writer held after demotion', async () => {
    const rig = prepared();
    rig.store.appendChunk.mockImplementation(async () => { rig.authority.role = OrgRole.VIEWER; return '"part-one"'; });
    await expect(rig.transport.appendForGrant(principal, GRANT, operation, 0, body)).rejects.toThrow(ForbiddenException);
    expect(rig.row.writeAcknowledgedAt).toBeNull(); expect(rig.row.transportOffset).toBe(0);
  });

  it('keeps a timed-out writer held when its provider later acknowledges', async () => {
    jest.useFakeTimers();
    const rig = prepared(); let finish: ((value: string) => void) | undefined;
    rig.store.appendChunk.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = rig.transport.appendForGrant(principal, GRANT, operation, 0, body);
    // Flush the repository promise chain until the physical write starts.
    for (let turn = 0; turn < 40 && !finish; turn++) await Promise.resolve();
    if (!finish) throw new Error('Provider write not started');
    jest.advanceTimersByTime(1001);
    expect(rig.signalState.signal?.aborted).toBe(true);
    finish('"late-ack"');
    await expect(pending).rejects.toThrow(ServiceUnavailableException);
    expect(rig.row.writeAcknowledgedAt).toBeNull(); expect(rig.row.transportOffset).toBe(0);
    await expect(rig.transport.appendForGrant(principal, GRANT, nextOperation, 0, body)).rejects.toThrow('unresolved');
    expect(rig.store.appendChunk).toHaveBeenCalledTimes(1);
  });

  it('refuses changed capacity ownership before admitting a writer', async () => {
    const rig = prepared(); rig.hold.chargedBytes = 1;
    await expect(rig.transport.appendForGrant(principal, GRANT, operation, 0, body)).rejects.toThrow('ownership');
    expect(rig.row.writeOperationId).toBeNull(); expect(createOwnedTusStore).not.toHaveBeenCalled();
  });

  it.each(['foreign-creator', 'foreign-org', 'viewer', 'suspended'])('refuses %s before opening the provider for bytes', async kind => {
    const rig = prepared(); const actor = { ...principal };
    if (kind === 'foreign-creator') actor.userId = nextOperation;
    if (kind === 'foreign-org') actor.orgId = nextOperation;
    if (kind === 'viewer') rig.authority.role = OrgRole.VIEWER;
    if (kind === 'suspended') rig.authority.suspended = true;
    await expect(rig.transport.appendForGrant(actor, GRANT, operation, 0, body)).rejects.toThrow();
    expect(createOwnedTusStore).not.toHaveBeenCalled(); expect(rig.row.writeOperationId).toBeNull();
  });

  it('refuses expired new work, while allowing a durable acknowledged replay after expiry', async () => {
    const rig = prepared(); rig.row.expiresAt = new Date(1);
    await expect(rig.transport.appendForGrant(principal, GRANT, operation, 0, body)).rejects.toThrow('expired');
    rig.row.expiresAt = new Date(Date.now()+60000);
    await rig.transport.appendForGrant(principal, GRANT, operation, 0, body);
    rig.row.expiresAt = new Date(1);
    await expect(rig.transport.appendForGrant(principal, GRANT, operation, 0, body)).resolves.toMatchObject({ offset: 128 });
    expect(rig.store.appendChunk).toHaveBeenCalledTimes(1);
  });

  it('snapshots caller bytes before awaiting durable admission', async () => {
    const rig = prepared(); const callerBody = Buffer.from(body);
    const pending = rig.transport.appendForGrant(principal, GRANT, operation, 0, callerBody);
    callerBody.fill(9); await pending;
    expect(rig.store.appendChunk.mock.calls[0]?.[6].equals(body)).toBe(true);
    expect(rig.row.writeSha256).toBe(createHash('sha256').update(body).digest('hex'));
  });

  it.each([0, OWNED_TUS_PART_BYTES + 1])('refuses an invalid %i-byte body before durable admission', async bytes => {
    const rig = prepared();
    await expect(rig.transport.appendForGrant(principal, GRANT, operation, 0, Buffer.alloc(bytes))).rejects.toThrow('boundary');
    expect(createOwnedTusStore).not.toHaveBeenCalled(); expect(rig.row.writeOperationId).toBeNull();
  });
});

describe('owned multipart completion', () => {
  const chunkOperation = '77777777-7777-4777-8777-777777777777';
  const operation = '88888888-8888-4888-8888-888888888888';
  const other = '99999999-9999-4999-8999-999999999999';
  async function uploaded() {
    const rig = fixture(); rig.row.state = 'prepared'; rig.row.transportCreatedAt = new Date(Date.now()-500);
    await rig.transport.appendForGrant(principal, GRANT, chunkOperation, 0, Buffer.alloc(128, 7));
    jest.mocked(createOwnedTusStore).mockClear(); return rig;
  }
  beforeEach(() => { jest.clearAllMocks(); jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined); });
  afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

  it('commits completion before origin work and its positive ACK before the digest checkpoint, retaining capacity', async () => {
    const rig = await uploaded(); const reserved = rig.hold.chargedBytes;
    rig.store.complete.mockImplementation(async (_key, bytes, _mime, _mpu, _last, onCompleted) => {
      expect(rig.row.finishOperationId).toBe(operation); expect(rig.row.finishAcknowledgedAt).toBeNull();
      await onCompleted({ etag: '"completed"', versionId: 'version-one' });
      expect(rig.row.finishETag).toBe('"completed"'); expect(rig.row.finishVerifiedAt).toBeNull();
      return { contentLength: bytes, sha256: 'a'.repeat(64) };
    });
    await expect(rig.transport.completeForGrant(principal, GRANT, operation)).resolves.toEqual({ operationId: operation, contentLength: 128, sha256: 'a'.repeat(64) });
    expect(rig.row.finishVerifiedAt).toBeInstanceOf(Date); expect(rig.hold.chargedBytes).toBe(reserved);
    expect(await rig.grants.read(principal, { id: GRANT })).toMatchObject({ state: 'prepared', canUpload: false });
  });

  it('replays an exact verified completion without provider I/O or timestamp renewal', async () => {
    const rig = await uploaded(); const first = await rig.transport.completeForGrant(principal, GRANT, operation);
    const checkpoint = rig.row.finishVerifiedAt; jest.mocked(createOwnedTusStore).mockClear();
    await expect(rig.transport.completeForGrant(principal, GRANT, operation)).resolves.toEqual(first);
    expect(createOwnedTusStore).not.toHaveBeenCalled(); expect(rig.row.finishVerifiedAt).toBe(checkpoint);
  });

  it('refuses completion while bytes or their writer ACK are still incomplete', async () => {
    const rig = fixture(); rig.row.state = 'prepared';
    await expect(rig.transport.completeForGrant(principal, GRANT, operation)).rejects.toThrow('acknowledged bytes');
    expect(createOwnedTusStore).not.toHaveBeenCalled(); expect(rig.row.finishOperationId).toBeNull();
  });

  it('performs no origin I/O if completion admission does not commit', async () => {
    const rig = await uploaded(); rig.authority.failFinishAdmission = true;
    await expect(rig.transport.completeForGrant(principal, GRANT, operation)).rejects.toThrow(ServiceUnavailableException);
    expect(createOwnedTusStore).not.toHaveBeenCalled(); expect(rig.row.finishOperationId).toBeNull();
    await expect(rig.transport.completeForGrant(principal, GRANT, operation)).resolves.toMatchObject({ contentLength: 128 });
  });

  it('retains a completion with a lost ACK commit and never resends it or infers success from an object', async () => {
    const rig = await uploaded(); rig.authority.failFinishAck = true;
    await expect(rig.transport.completeForGrant(principal, GRANT, operation)).rejects.toThrow(ServiceUnavailableException);
    expect(rig.row.finishOperationId).toBe(operation); expect(rig.row.finishAcknowledgedAt).toBeNull();
    await expect(rig.transport.completeForGrant(principal, GRANT, operation)).rejects.toThrow('unconfirmed');
    await expect(rig.transport.completeForGrant(principal, GRANT, other)).rejects.toThrow('Original');
    expect(rig.store.complete).toHaveBeenCalledTimes(1); expect(rig.store.verifyCompleted).not.toHaveBeenCalled();
  });

  it('recovers a failed verified checkpoint using only the saved object identity and a read', async () => {
    const rig = await uploaded(); rig.authority.failFinishVerified = true;
    await expect(rig.transport.completeForGrant(principal, GRANT, operation)).rejects.toThrow(ServiceUnavailableException);
    expect(rig.row.finishAcknowledgedAt?.getTime()).toBeGreaterThan(0); expect(rig.row.finishVerifiedAt).toBeNull();
    await expect(rig.transport.completeForGrant(principal, GRANT, operation)).resolves.toMatchObject({ sha256: 'a'.repeat(64) });
    expect(rig.store.complete).toHaveBeenCalledTimes(1);
    expect(rig.store.verifyCompleted).toHaveBeenCalledWith(rig.row.stagingPrefix+'source', 128, 'image/png', { etag: '"completed-etag"', versionId: 'fixture-version' });
  });

  it('permits read-only recovery after an ACK even after expiry without renewing the grant', async () => {
    const rig = await uploaded();
    rig.store.complete.mockImplementationOnce(async (_key, _bytes, _mime, _mpu, _last, onCompleted) => {
      await onCompleted({ etag: '"completed"', versionId: null }); throw new Error('Synthetic read failure');
    });
    await expect(rig.transport.completeForGrant(principal, GRANT, operation)).rejects.toThrow(ServiceUnavailableException);
    rig.row.expiresAt = new Date(1);
    await expect(rig.transport.completeForGrant(principal, GRANT, operation)).resolves.toMatchObject({ contentLength: 128 });
    expect(rig.row.expiresAt.getTime()).toBe(1); expect(rig.store.complete).toHaveBeenCalledTimes(1);
  });

  it.each(['foreign-creator', 'foreign-org', 'viewer', 'removed'])('refuses %s before opening completion storage', async kind => {
    const rig = await uploaded(); const actor = { ...principal };
    if (kind === 'foreign-creator') actor.userId = other;
    if (kind === 'foreign-org') actor.orgId = other;
    if (kind === 'viewer') rig.authority.role = OrgRole.VIEWER;
    if (kind === 'removed') rig.authority.member = false;
    await expect(rig.transport.completeForGrant(actor, GRANT, operation)).rejects.toThrow();
    expect(createOwnedTusStore).not.toHaveBeenCalled();
  });

  it('rechecks authority after source readback and retains the acknowledged capacity after role loss', async () => {
    const rig = await uploaded();
    rig.store.complete.mockImplementation(async (_key, bytes, _mime, _mpu, _last, onCompleted) => {
      await onCompleted({ etag: '"completed"', versionId: null }); rig.authority.role = OrgRole.VIEWER;
      return { contentLength: bytes, sha256: 'a'.repeat(64) };
    });
    await expect(rig.transport.completeForGrant(principal, GRANT, operation)).rejects.toThrow(ForbiddenException);
    expect(rig.row.finishVerifiedAt).toBeNull(); expect(rig.row.finishAcknowledgedAt?.getTime()).toBeGreaterThan(0);
  });

  it('refuses an object identity changed during verification', async () => {
    const rig = await uploaded(); rig.authority.failFinishVerified = true;
    await expect(rig.transport.completeForGrant(principal, GRANT, operation)).rejects.toThrow();
    rig.store.verifyCompleted.mockImplementationOnce(async () => {
      rig.row.finishETag = '"changed-object"'; return { sha256: 'a'.repeat(64), contentLength: 128 };
    });
    await expect(rig.transport.completeForGrant(principal, GRANT, operation)).rejects.toThrow('acknowledgement changed');
    expect(rig.row.finishVerifiedAt).toBeNull();
  });

  it('retains a rejected provider completion and blocks new chunks and replacement completion', async () => {
    const rig = await uploaded(); rig.store.complete.mockRejectedValueOnce(new Error('private provider detail'));
    await expect(rig.transport.completeForGrant(principal, GRANT, operation)).rejects.toThrow(ServiceUnavailableException);
    await expect(rig.transport.appendForGrant(principal, GRANT, other, 128, Buffer.alloc(128))).rejects.toThrow('completion owns');
    await expect(rig.transport.completeForGrant(principal, GRANT, other)).rejects.toThrow('Original');
    expect(rig.row.finishOperationId).toBe(operation); expect(rig.row.finishVerifiedAt).toBeNull();
    expect(JSON.stringify(jest.mocked(Logger.prototype.error).mock.calls)).not.toContain('private provider detail');
  });
});
