import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { MEDIA_UPLOAD_GRANT_PROGRESS_PHASES, type MediaUploadGrantProgress } from '@vewport/shared-types';
import { MediaUploadGrantResponseDto } from '../dto/media-upload-grant-response.dto';
import { grantAdoptionFixture, adoptionPrincipal as actor, adoptionGrantId as id } from './media-upload-grant-adoption.fixture';

const operation = '66666666-6666-4666-8666-666666666666';
const finishOperation = '77777777-7777-4777-8777-777777777777';
function fixture() {
  const rig = grantAdoptionFixture({ copyObjectVerified: async () => { throw new Error('Status must not copy'); },
    verifyObjectDigest: async () => { throw new Error('Status must not verify storage'); },
    headObject: async () => { throw new Error('Status must not read storage'); } });
  Object.assign(rig.row, { transportOffset: 0, writeOperationId: null, writeOffset: null, writeBytes: null,
    writeSha256: null, writeStartedAt: null, writeAcknowledgedAt: null, writeETag: null,
    finishOperationId: null, finishStartedAt: null, finishAcknowledgedAt: null, finishETag: null,
    finishVersionId: null, finishSha256: null, finishVerifiedAt: null });
  return rig;
}
function written(rig: ReturnType<typeof fixture>, acknowledged = true): void {
  Object.assign(rig.row, { writeOperationId: operation, writeOffset: 0, writeBytes: 128, writeSha256: 'a'.repeat(64),
    writeStartedAt: new Date(), writeAcknowledgedAt: acknowledged ? new Date() : null,
    writeETag: acknowledged ? '"part"' : null, transportOffset: acknowledged ? 128 : 0 });
}
function completed(rig: ReturnType<typeof fixture>, verified = false): void {
  written(rig); Object.assign(rig.row, { finishOperationId: finishOperation, finishStartedAt: new Date(),
    finishAcknowledgedAt: verified ? new Date() : null, finishETag: verified ? '"complete"' : null,
    finishSha256: verified ? 'a'.repeat(64) : null, finishVerifiedAt: verified ? new Date() : null });
}
const read = (rig: ReturnType<typeof fixture>) => rig.grants.read(actor, { id });

describe('creator-scoped durable upload progress', () => {
  beforeEach(() => { jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined); });
  afterEach(() => jest.restoreAllMocks());

  it('reads original acknowledged facts without storage I/O or mutations', async () => {
    const rig = fixture(), result = await read(rig);
    expect(result.progress).toEqual({ phase: 'ready-for-chunks', acceptedBytes: 0, writeOperationId: null, finishOperationId: null });
    expect(result.canUpload).toBe(false); expect(rig.events).toEqual(['commit']);
    expect(Object.keys(result.progress ?? {}).sort()).toEqual(['acceptedBytes', 'finishOperationId', 'phase', 'writeOperationId']);
    expect(JSON.stringify(result)).not.toContain(rig.row.multipartUploadId);
    expect(JSON.stringify(result)).not.toContain(rig.row.stagingPrefix);
    expect(JSON.stringify(result)).not.toContain(rig.row.transportAttemptId);
  });
  it.each(['creating', 'uncertain'] as const)('describes %s without pretending a provider result exists', async state => {
    const rig = fixture(); Object.assign(rig.row, { state, transportCreatedAt: null });
    expect((await read(rig)).progress?.phase).toBe(state === 'creating' ? 'preparing' : 'preparation-unconfirmed');
  });
  it.each(['reserved', 'cancelled', 'expired'] as const)('reports %s with zero acknowledged bytes and no operation authority', async state => {
    const rig = fixture(); Object.assign(rig.row, { state, transportAttemptId: null, transportReservedBytes: null,
      multipartUploadId: null, transportStartedAt: null, transportCreatedAt: null, closedAt: state === 'reserved' ? null : new Date() });
    if (state === 'reserved') for (const job of rig.jobs.values()) Object.assign(job, { sourceKind: 'upload-grant', objectKeys: [], chargedBytes: 128 });
    else rig.jobs.clear();
    expect((await read(rig)).progress).toEqual({ phase: state, acceptedBytes: 0, writeOperationId: null, finishOperationId: null });
  });
  it('exposes an unconfirmed writer without counting its body as accepted', async () => {
    const rig = fixture(); written(rig, false);
    expect((await read(rig)).progress).toEqual({ phase: 'write-unconfirmed', acceptedBytes: 0, writeOperationId: operation, finishOperationId: null });
  });
  it('reports all bytes only after the durable acknowledgement', async () => {
    const rig = fixture(); written(rig);
    expect((await read(rig)).progress).toEqual({ phase: 'bytes-acknowledged', acceptedBytes: 128, writeOperationId: operation, finishOperationId: null });
  });
  it('retains the accepted prefix while the next write is unconfirmed', async () => {
    const rig = fixture(); rig.row.expectedBytes = 10 * 1024 * 1024;
    rig.row.transportReservedBytes = rig.row.expectedBytes + 5 * 1024 * 1024 + 16384;
    for (const job of rig.jobs.values()) job.chargedBytes = rig.row.transportReservedBytes;
    written(rig, false); Object.assign(rig.row, { transportOffset: 5 * 1024 * 1024, writeOffset: 5 * 1024 * 1024, writeBytes: 5 * 1024 * 1024 });
    expect((await read(rig)).progress).toEqual({ phase: 'write-unconfirmed', acceptedBytes: 5 * 1024 * 1024, writeOperationId: operation, finishOperationId: null });
  });
  it('keeps a started completion unconfirmed and returns its original caller identity', async () => {
    const rig = fixture(); completed(rig);
    expect((await read(rig)).progress).toEqual({ phase: 'completion-unconfirmed', acceptedBytes: 128, writeOperationId: operation, finishOperationId: finishOperation });
  });
  it('distinguishes a provider completion acknowledgement from verified bytes', async () => {
    const rig = fixture(); completed(rig); rig.row.finishAcknowledgedAt = new Date(); rig.row.finishETag = '"complete"';
    expect((await read(rig)).progress?.phase).toBe('completion-acknowledged');
    rig.row.finishVerifiedAt = new Date(); rig.row.finishSha256 = 'a'.repeat(64);
    expect((await read(rig)).progress?.phase).toBe('verified');
  });
  it('distinguishes started adoption from durable adoption without releasing the hold', async () => {
    const rig = fixture(); completed(rig, true); rig.row.adoptionStartedAt = new Date();
    const pending = await read(rig); expect(pending.progress?.phase).toBe('adoption-unconfirmed'); expect(pending.reservedBytes).toBeGreaterThan(0);
    rig.row.adoptedAt = new Date(); rig.row.adoptedContentId = '99999999-9999-4999-8999-999999999999';
    expect((await read(rig)).progress?.phase).toBe('adopted');
  });
  it.each([-1, 129, Number.NaN, Number.POSITIVE_INFINITY])('fails closed on corrupt acknowledged offset %s', async offset => {
    const rig = fixture(); rig.row.transportOffset = offset;
    await expect(read(rig)).rejects.toThrow(ServiceUnavailableException); expect(rig.jobs.size).toBe(1);
  });
  it('fails closed on malformed or contradictory operation provenance', async () => {
    const rig = fixture(); rig.row.writeOperationId = operation;
    await expect(read(rig)).rejects.toThrow(ServiceUnavailableException);
    const malformed = fixture(); malformed.row.finishOperationId = 'private/key';
    await expect(read(malformed)).rejects.toThrow(ServiceUnavailableException);
  });
  it('accepts genuine checkpoint dates restored across a transaction rollback context', async () => {
    const rig = fixture(); written(rig); Object.assign(rig.row, structuredClone(rig.row));
    expect((await read(rig)).progress?.phase).toBe('bytes-acknowledged');
  });
  it('rejects invalid dates and objects impersonating dates', async () => {
    const invalid = fixture(); written(invalid); invalid.row.writeStartedAt = new Date(Number.NaN);
    await expect(read(invalid)).rejects.toThrow(ServiceUnavailableException);
    const forged = fixture(); written(forged); forged.row.writeStartedAt = { getTime: () => 0 } as unknown as Date;
    await expect(read(forged)).rejects.toThrow(ServiceUnavailableException);
  });
  it('rechecks current creator, tenant and suspension before exposing progress', async () => {
    const rig = fixture(); rig.row.createdByUserId = '99999999-9999-4999-8999-999999999999';
    await expect(read(rig)).rejects.toThrow('not found');
    await expect(rig.grants.read({ ...actor, orgId: '99999999-9999-4999-8999-999999999999' }, { id })).rejects.toThrow('unavailable');
    const suspended = fixture(); suspended.controls.suspended = true; await expect(read(suspended)).rejects.toThrow('unavailable');
  });
  it('validates nested phase/offset/UUID response fields and requires current-server progress', async () => {
    const snapshot = await read(fixture());
    expect(validateSync(plainToInstance(MediaUploadGrantResponseDto, snapshot))).toEqual([]);
    const bad: Array<unknown> = [undefined, { ...snapshot.progress, acceptedBytes: '0' }, { ...snapshot.progress, acceptedBytes: -1 },
      { ...snapshot.progress, phase: 'running' }, { ...snapshot.progress, writeOperationId: 'provider-secret' }];
    for (const progress of bad) expect(validateSync(plainToInstance(MediaUploadGrantResponseDto, { ...snapshot, progress })).length).toBeGreaterThan(0);
    const phases: ReadonlyArray<MediaUploadGrantProgress['phase']> = MEDIA_UPLOAD_GRANT_PROGRESS_PHASES;
    expect(phases).toContain('write-unconfirmed');
  });
});
