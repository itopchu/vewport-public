import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { OrgRole } from '@vewport/shared-types';
import { createOwnedTusStore, type OwnedTusCreateStore } from '../util/owned-tus-store.util';
import { grantAdoptionFixture, adoptionPrincipal as actor, adoptionGrantId as id } from './media-upload-grant-adoption.fixture';

jest.mock('../util/owned-tus-store.util', () => ({
  ...jest.requireActual<typeof import('../util/owned-tus-store.util')>('../util/owned-tus-store.util'), createOwnedTusStore: jest.fn(),
}));

function fixture() {
  const rig = grantAdoptionFixture({ copyObjectVerified: async (_from, _to, _mime, bytes) => ({ sha256: 'a'.repeat(64), contentLength: bytes }),
    verifyObjectDigest: async (_key, _mime, bytes) => ({ sha256: 'a'.repeat(64), contentLength: bytes }),
    headObject: async () => ({ contentLength: 128, etag: '"source"' }) });
  const retire = jest.fn<ReturnType<OwnedTusCreateStore['retireQuiescent']>, Parameters<OwnedTusCreateStore['retireQuiescent']>>(async () => undefined);
  const inspect = jest.fn<ReturnType<OwnedTusCreateStore['inspectEmpty']>, Parameters<OwnedTusCreateStore['inspectEmpty']>>(async () => undefined);
  const close = jest.fn();
  const store: OwnedTusCreateStore = { create: async () => { throw new Error('Unexpected create'); }, inspectEmpty: inspect,
    appendChunk: async () => { throw new Error('Unexpected append'); }, complete: async () => { throw new Error('Unexpected complete'); },
    verifyCompleted: async () => { throw new Error('Unexpected verify'); }, retireQuiescent: retire, close };
  jest.mocked(createOwnedTusStore).mockReturnValue(store);
  return { rig, retire, inspect, close };
}
function unfinished(rig: ReturnType<typeof grantAdoptionFixture>): void {
  Object.assign(rig.row, { finishOperationId: null, finishStartedAt: null, finishAcknowledgedAt: null,
    finishETag: null, finishVersionId: null, finishSha256: null, finishVerifiedAt: null });
}
function creating(rig: ReturnType<typeof grantAdoptionFixture>, state: 'creating' | 'uncertain'): void {
  unfinished(rig); Object.assign(rig.row, { state, transportCreatedAt: null, transportOffset: 0,
    writeOperationId: null, writeOffset: null, writeBytes: null, writeSha256: null, writeStartedAt: null, writeAcknowledgedAt: null, writeETag: null });
}

describe('cancelled upload quiescent writer retirement and durable cleanup handoff', () => {
  beforeEach(() => jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());
  it.each(['creating', 'uncertain'] as const)('retains %s creation with no positive creation ACK and performs no retirement I/O', async state => {
    const { rig, retire, inspect } = fixture(); creating(rig, state); rig.row.multipartUploadId = null;
    const before = rig.usedBytes(), result = await rig.transport.cancelForGrant(actor, id);
    expect(result.progress?.phase).toBe('cancellation-requested'); expect(result.reservedBytes).toBe(before); expect(retire).not.toHaveBeenCalled(); expect(inspect).not.toHaveBeenCalled();
  });
  it.each(['creating', 'uncertain'] as const)('recovers positively inspected known empty %s creation before retirement with the same hold and expiry', async state => {
    const { rig, retire, inspect } = fixture(); creating(rig, state); const before = rig.usedBytes(), expiry = rig.row.expiresAt;
    const result = await rig.transport.cancelForGrant(actor, id);
    expect(inspect).toHaveBeenCalledWith(rig.row.stagingPrefix + 'source', 128, 'image/png', 'synthetic-multipart');
    expect(retire).toHaveBeenCalledTimes(1); expect(rig.row.transportCreatedAt).not.toBeNull(); expect(rig.row.state).toBe('prepared');
    expect(result.progress?.phase).toBe('cancellation-cleanup'); expect(result.reservedBytes).toBe(before); expect(rig.row.expiresAt).toEqual(expiry);
    expect(rig.row.multipartUploadId).toBe('synthetic-multipart'); expect(rig.assets.size).toBe(0);
  });
  it('keeps uncertain creation charged and does no abort when metadata inspection is missing or contradictory', async () => {
    const { rig, retire, inspect } = fixture(); creating(rig, 'uncertain'); const before = rig.usedBytes();
    inspect.mockRejectedValueOnce(new Error('Synthetic missing metadata'));
    await expect(rig.transport.cancelForGrant(actor, id)).rejects.toThrow(ServiceUnavailableException);
    expect(retire).not.toHaveBeenCalled(); expect(rig.row.state).toBe('uncertain'); expect(rig.row.transportCreatedAt).toBeNull();
    expect(rig.row.cancellationRequestedAt).not.toBeNull(); expect(rig.row.stagingClosedAt).toBeNull(); expect(rig.usedBytes()).toBe(before);
    await expect(rig.transport.cancelForGrant(actor, id)).resolves.toMatchObject({ progress: { phase: 'cancellation-cleanup' }, reservedBytes: before });
  });
  it('rechecks current authority after positive creation inspection and refuses retirement when membership was lost', async () => {
    const { rig, retire, inspect } = fixture(); creating(rig, 'uncertain'); inspect.mockImplementationOnce(async () => { rig.controls.member = false; });
    await expect(rig.transport.cancelForGrant(actor, id)).rejects.toThrow('cannot prepare');
    expect(retire).not.toHaveBeenCalled(); expect(rig.row.state).toBe('uncertain'); expect(rig.row.stagingClosedAt).toBeNull();
    rig.controls.member = true; await expect(rig.transport.cancelForGrant(actor, id)).resolves.toMatchObject({ progress: { phase: 'cancellation-cleanup' } });
  });
  it('does not retire a part until its original admitted ACK has committed', async () => {
    const { rig, retire } = fixture(); unfinished(rig); rig.row.transportOffset = 0; rig.row.writeAcknowledgedAt = null; rig.row.writeETag = null;
    await rig.transport.cancelForGrant(actor, id); expect(retire).not.toHaveBeenCalled(); expect(rig.row.stagingClosedAt).toBeNull();
  });
  it('does not retire an unconfirmed multipart completion', async () => {
    const { rig, retire } = fixture(); rig.row.finishAcknowledgedAt = null; rig.row.finishETag = null; rig.row.finishVerifiedAt = null; rig.row.finishSha256 = null;
    await rig.transport.cancelForGrant(actor, id); expect(retire).not.toHaveBeenCalled();
  });
  it('retains an unconfirmed protected copy and exposes both charges', async () => {
    const { rig, retire } = fixture(); await rig.grants.beginAdoption(actor, id); const before = rig.usedBytes();
    const result = await rig.transport.cancelForGrant(actor, id); expect(retire).not.toHaveBeenCalled();
    expect(result.reservedBytes).toBe(before); expect(rig.row.stagingClosedAt).toBeNull();
  });
  it('checks exact known identity before handing confirmed inactive multipart ownership to cleanup', async () => {
    const { rig, retire, close } = fixture(); unfinished(rig); const before = rig.usedBytes();
    const result = await rig.transport.cancelForGrant(actor, id);
    expect(retire).toHaveBeenCalledWith(rig.row.stagingPrefix + 'source', 128, 'image/png', 'synthetic-multipart', null);
    expect(close).toHaveBeenCalledTimes(1); expect(result.progress?.phase).toBe('cancellation-cleanup'); expect(result.reservedBytes).toBe(before);
    expect([...rig.jobs.values()]).toEqual([expect.objectContaining({ sourceKind: 'upload-copy', sourceId: rig.row.transportAttemptId, chargedBytes: before })]);
    expect(rig.row.stagingClosedAt).not.toBeNull(); expect(rig.assets.size).toBe(0);
  });
  it('retires a verified completion using its exact ETag, optional version and digest', async () => {
    const { rig, retire } = fixture(); const result = await rig.transport.cancelForGrant(actor, id);
    expect(retire).toHaveBeenCalledWith(rig.row.stagingPrefix + 'source', 128, 'image/png', 'synthetic-multipart', { etag: '"completed"', versionId: null, sha256: 'a'.repeat(64) });
    expect(result.progress?.phase).toBe('cancellation-cleanup');
  });
  it('keeps verified protected-copy overlap charged through separate partial cleanup owners', async () => {
    const { rig } = fixture(), admission = await rig.grants.beginAdoption(actor, id); if (admission.kind === 'existing') throw new Error('Missing copy admission');
    await rig.grants.checkpointAdoption(actor, admission.plan, { sha256: 'a'.repeat(64), contentLength: 128 });
    const before = rig.usedBytes(), result = await rig.transport.cancelForGrant(actor, id);
    expect(result.reservedBytes).toBe(before); expect([...rig.jobs.values()].every(row => row.sourceKind === 'upload-copy')).toBe(true);
    rig.jobs.delete(rig.row.stagingCleanupReceiptId!);
    const remaining = await rig.grants.read(actor, { id }); expect(remaining.reservedBytes).toBe(128); expect(remaining.progress?.phase).toBe('cancellation-cleanup');
    rig.jobs.delete(rig.row.adoptionReceiptId!);
    const done = await rig.grants.read(actor, { id }); expect(done.reservedBytes).toBe(0); expect(done.progress?.phase).toBe('cancelled');
    expect(rig.assets.size).toBe(0); expect(rig.dispatches.size).toBe(0);
  });
  it('keeps the complete raw charge through a partially checkpointed key list', async () => {
    const { rig } = fixture(); unfinished(rig); await rig.transport.cancelForGrant(actor, id);
    const receipt = rig.jobs.get(rig.row.stagingCleanupReceiptId!)!; receipt.objectKeys = receipt.objectKeys.slice(1);
    expect((await rig.grants.read(actor, { id })).reservedBytes).toBe(rig.row.transportReservedBytes);
    rig.jobs.delete(receipt.id); expect((await rig.grants.read(actor, { id })).progress?.phase).toBe('cancelled');
  });
  it('retains the original hold on provider uncertainty and safely retries the same identity', async () => {
    const { rig, retire, close } = fixture(); unfinished(rig); const before = rig.usedBytes(); retire.mockRejectedValueOnce(new Error('Synthetic lost abort ACK'));
    await expect(rig.transport.cancelForGrant(actor, id)).rejects.toThrow(ServiceUnavailableException);
    expect(rig.row.cancellationRequestedAt).not.toBeNull(); expect(rig.row.stagingClosedAt).toBeNull(); expect(rig.usedBytes()).toBe(before);
    await expect(rig.transport.cancelForGrant(actor, id)).resolves.toMatchObject({ progress: { phase: 'cancellation-cleanup' }, reservedBytes: before });
    expect(retire).toHaveBeenCalledTimes(2); expect(close).toHaveBeenCalledTimes(2);
  });
  it('preserves cancellation and full charge when SQL handoff fails after confirmed remote closure', async () => {
    const { rig, retire } = fixture(); unfinished(rig); rig.controls.failRetirement = true; const before = rig.usedBytes();
    await expect(rig.transport.cancelForGrant(actor, id)).rejects.toThrow(ServiceUnavailableException);
    expect(rig.row.cancellationRequestedAt).not.toBeNull(); expect(rig.row.stagingClosedAt).toBeNull(); expect(rig.usedBytes()).toBe(before);
    expect([...rig.jobs.values()][0]?.sourceKind).toBe('upload-transport');
    await rig.transport.cancelForGrant(actor, id); expect(retire).toHaveBeenCalledTimes(2);
  });
  it('replays closed cancellation without another provider call or renewed dates', async () => {
    const { rig, retire } = fixture(); const first = await rig.transport.cancelForGrant(actor, id), closed = rig.row.stagingClosedAt;
    expect(await rig.transport.cancelForGrant(actor, id)).toEqual(first); expect(rig.row.stagingClosedAt).toEqual(closed); expect(retire).toHaveBeenCalledTimes(1);
  });
  it('denies changed current authority before retirement and before committing its handoff', async () => {
    const { rig, retire } = fixture(); await rig.grants.cancel(actor, id); rig.controls.role = OrgRole.VIEWER;
    await expect(rig.transport.cancelForGrant(actor, id)).rejects.toThrow('cannot prepare'); expect(retire).not.toHaveBeenCalled();
    rig.controls.role = OrgRole.EDITOR; const admission = await rig.grants.beginCancellationRetirement(actor, id); if (admission.kind !== 'retire') throw new Error('Missing retirement plan');
    rig.controls.member = false; await expect(rig.grants.commitCancellationRetirement(actor, admission.plan)).rejects.toThrow('cannot prepare'); expect(rig.row.stagingClosedAt).toBeNull();
  });
});
