import { createHash } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { OrgRole } from '@vewport/shared-types';
import { MediaContent } from '../entities/media-content.entity';
import { MediaAsset } from '../entities/media-asset.entity';
import { MediaCleanupJob } from '../entities/media-cleanup-job.entity';
import { MediaUploadTransportService } from '../services/media-upload-transport.service';
import { grantAdoptionFixture, adoptionPrincipal as actor, adoptionGrantId as id } from './media-upload-grant-adoption.fixture';

function fixture() {
  const storage = {
    copyObjectVerified: jest.fn(async (_source: string, _destination: string, _type: string, bytes: number) => ({ sha256: 'a'.repeat(64), contentLength: bytes })),
    verifyObjectDigest: jest.fn(async (_key: string, _type: string, bytes: number) => ({ sha256: 'a'.repeat(64), contentLength: bytes })),
    headObject: jest.fn(async () => ({ contentLength: 128, etag: 'opaque' })),
  };
  return Object.assign(grantAdoptionFixture(storage), { storage });
}

describe('controlled verified grant to protected library ownership', () => {
  beforeEach(() => { jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined); jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined); });
  afterEach(() => jest.restoreAllMocks());

  it('commits extra-copy capacity before I/O and atomically creates one stable protected entry/blob', async () => {
    const rig = fixture(), before = rig.usedBytes();
    rig.storage.copyObjectVerified.mockImplementation(async (_source, key, _mime, bytes) => {
      expect(rig.transactionActive).toBe(false); expect(rig.usedBytes()).toBe(before+128);
      expect([...rig.jobs.values()]).toContainEqual(expect.objectContaining({ sourceKind: 'upload-adoption', objectKeys: [key], chargedBytes: 128 }));
      return { sha256: 'a'.repeat(64), contentLength: bytes };
    });
    await expect(rig.transport.adoptForGrant(actor, id)).resolves.toEqual({ mediaId: id });
    expect(rig.assets.size).toBe(1); expect(rig.blobs.size).toBe(1); expect(rig.queue).toHaveLength(0); expect(rig.dispatches.size).toBe(1);
    const entry = rig.assets.get(id); expect(entry?.storageKey).toMatch(/^protected\//); expect(entry?.checksumSha256).toBe('a'.repeat(64));
    expect(rig.usedBytes()).toBe(before+128); expect([...rig.jobs.values()]).toEqual([expect.objectContaining({ sourceKind: 'upload-copy', sourceId: rig.row.transportAttemptId, id: rig.row.stagingCleanupReceiptId })]);
  });

  it('replays the original entry without copy, readback or duplicate queue dispatch', async () => {
    const rig = fixture(); await rig.transport.adoptForGrant(actor, id);
    await expect(rig.transport.adoptForGrant(actor, id)).resolves.toEqual({ mediaId: id });
    expect(rig.storage.copyObjectVerified).toHaveBeenCalledTimes(1); expect(rig.storage.verifyObjectDigest).not.toHaveBeenCalled(); expect(rig.queue).toHaveLength(0); expect(rig.dispatches.size).toBe(1);
  });
  it('rolls back entry/blob adoption and retains verified bytes if its processing intent cannot commit', async () => {
    const rig = fixture(); rig.controls.failDispatch = true;
    await expect(rig.transport.adoptForGrant(actor, id)).rejects.toThrow();
    expect(rig.assets.size).toBe(0); expect(rig.blobs.size).toBe(0); expect(rig.dispatches.size).toBe(0);
    expect(rig.row.adoptedAt).toBeNull(); expect(rig.row.stagingClosedAt).toBeNull();
    expect([...rig.jobs.values()]).toContainEqual(expect.objectContaining({ sourceKind: 'upload-verified' }));
    rig.controls.failDispatch = false;
    await expect(rig.transport.adoptForGrant(actor, id)).resolves.toEqual({ mediaId: id });
    expect(rig.storage.copyObjectVerified).toHaveBeenCalledTimes(1); expect(rig.dispatches.size).toBe(1);
  });

  it('does not recreate an entry removed after adoption', async () => {
    const rig = fixture(); await rig.transport.adoptForGrant(actor, id); rig.assets.delete(id);
    await expect(rig.transport.adoptForGrant(actor, id)).rejects.toThrow('removed'); expect(rig.assets.size).toBe(0); expect(rig.storage.copyObjectVerified).toHaveBeenCalledTimes(1);
  });

  it('refuses insufficient overlap quota before I/O or copy intent', async () => {
    const rig = fixture(); rig.controls.limitBytes = rig.usedBytes()+127;
    await expect(rig.transport.adoptForGrant(actor, id)).rejects.toThrow('overlap'); expect(rig.storage.copyObjectVerified).not.toHaveBeenCalled(); expect(rig.row.adoptionReceiptId).toBeNull();
  });

  it('rolls back failed admission before provider work and permits the same grant to retry', async () => {
    const rig = fixture(); rig.controls.failStage = 'admission';
    await expect(rig.transport.adoptForGrant(actor, id)).rejects.toThrow(); expect(rig.storage.copyObjectVerified).not.toHaveBeenCalled();
    await expect(rig.transport.adoptForGrant(actor, id)).resolves.toEqual({ mediaId: id });
  });

  it('never copies again after a provider error or failed verified checkpoint', async () => {
    const rig = fixture(); rig.controls.failStage = 'checkpoint';
    await expect(rig.transport.adoptForGrant(actor, id)).rejects.toThrow();
    await expect(rig.transport.adoptForGrant(actor, id)).rejects.toThrow('unconfirmed'); expect(rig.storage.copyObjectVerified).toHaveBeenCalledTimes(1);
    expect(rig.assets.size).toBe(0); expect([...rig.jobs.values()]).toContainEqual(expect.objectContaining({ sourceKind: 'upload-adoption', chargedBytes: 128 }));
  });

  it('retains both holds and refuses adoption when protected bytes differ from the staging checkpoint', async () => {
    const rig = fixture(); const before = rig.usedBytes();
    rig.storage.copyObjectVerified.mockResolvedValueOnce({ sha256: 'b'.repeat(64), contentLength: 128 });
    await expect(rig.transport.adoptForGrant(actor, id)).rejects.toThrow('unconfirmed'); expect(rig.usedBytes()).toBe(before+128); expect(rig.assets.size).toBe(0);
  });

  it('recovers a failed final commit read-only using the same copy and stable entry ID', async () => {
    const rig = fixture(); rig.controls.failStage = 'adopt'; const before = rig.usedBytes();
    await expect(rig.transport.adoptForGrant(actor, id)).rejects.toThrow(); expect(rig.assets.size).toBe(0); expect(rig.blobs.size).toBe(0); expect(rig.usedBytes()).toBe(before+128);
    expect(rig.row.stagingClosedAt).toBeNull(); expect(rig.row.stagingCleanupReceiptId).toBeNull();
    expect([...rig.jobs.values()]).toContainEqual(expect.objectContaining({ sourceKind: 'upload-transport', sourceId: id }));
    await expect(rig.transport.adoptForGrant(actor, id)).resolves.toEqual({ mediaId: id });
    expect(rig.storage.copyObjectVerified).toHaveBeenCalledTimes(1); expect(rig.storage.verifyObjectDigest).toHaveBeenCalledTimes(1);
  });

  it('permanently fences chunk and completion writes after the atomic staging handoff', async () => {
    const rig = fixture(); await rig.transport.adoptForGrant(actor, id);
    await expect(rig.transport.appendForGrant(actor, id, id, 0, Buffer.alloc(128))).rejects.toThrow();
    await expect(rig.transport.completeForGrant(actor, id, rig.row.finishOperationId!)).rejects.toThrow();
    await expect(rig.grants.beginTransport(actor, id)).resolves.toMatchObject({ kind: 'existing' });
    await expect(rig.transport.adoptForGrant(actor, id)).resolves.toEqual({ mediaId: id });
    expect(rig.storage.copyObjectVerified).toHaveBeenCalledTimes(1);
  });

  it('reports the full charge during partial cleanup and zero staging reservation after its receipt is removed', async () => {
    const rig = fixture(); await rig.transport.adoptForGrant(actor, id);
    const receipt = rig.jobs.get(rig.row.stagingCleanupReceiptId!); if (!receipt) throw new Error('Missing staged cleanup fixture');
    receipt.objectKeys = receipt.objectKeys.slice(1);
    await expect(rig.grants.read(actor, { id })).resolves.toMatchObject({ reservedBytes: rig.row.transportReservedBytes, canUpload: false });
    rig.jobs.delete(receipt.id);
    await expect(rig.grants.read(actor, { id })).resolves.toMatchObject({ reservedBytes: 0, canUpload: false });
    await expect(rig.transport.adoptForGrant(actor, id)).resolves.toEqual({ mediaId: id });
    expect(rig.storage.copyObjectVerified).toHaveBeenCalledTimes(1);
  });

  it.each(['key', 'charge', 'attempt', 'kind'])('refuses changed closed-staging %s ownership', async field => {
    const rig = fixture(); await rig.transport.adoptForGrant(actor, id);
    const receipt = rig.jobs.get(rig.row.stagingCleanupReceiptId!); if (!receipt) throw new Error('Missing staged cleanup fixture');
    if (field === 'key') receipt.objectKeys = ['protected/'+actor.orgId+'/foreign/source'];
    if (field === 'charge') receipt.chargedBytes = 0;
    if (field === 'attempt') receipt.sourceId = id;
    if (field === 'kind') receipt.sourceKind = 'upload-transport';
    await expect(rig.grants.read(actor, { id })).rejects.toThrow('ownership');
    await expect(rig.transport.adoptForGrant(actor, id)).rejects.toThrow('ownership');
  });

  it('refuses changed protected bytes during recovery and retains the verified receipt', async () => {
    const rig = fixture(); rig.controls.failStage = 'adopt'; await expect(rig.transport.adoptForGrant(actor, id)).rejects.toThrow();
    rig.storage.verifyObjectDigest.mockResolvedValueOnce({ sha256: 'b'.repeat(64), contentLength: 128 });
    await expect(rig.transport.adoptForGrant(actor, id)).rejects.toThrow('readback'); expect(rig.assets.size).toBe(0); expect(rig.storage.copyObjectVerified).toHaveBeenCalledTimes(1);
  });

  it.each(['foreign-creator', 'foreign-org', 'viewer', 'removed'])('rejects %s before copy work', async kind => {
    const rig = fixture(), principal = { ...actor };
    if (kind === 'foreign-creator') principal.userId = id;
    if (kind === 'foreign-org') principal.orgId = id;
    if (kind === 'viewer') rig.controls.role = OrgRole.VIEWER;
    if (kind === 'removed') rig.controls.member = false;
    await expect(rig.transport.adoptForGrant(principal, id)).rejects.toThrow(); expect(rig.storage.copyObjectVerified).not.toHaveBeenCalled();
  });

  it('rechecks authority after copy before allowing its verified checkpoint', async () => {
    const rig = fixture(); rig.storage.copyObjectVerified.mockImplementation(async () => { rig.controls.role = OrgRole.VIEWER; return { sha256: 'a'.repeat(64), contentLength: 128 }; });
    await expect(rig.transport.adoptForGrant(actor, id)).rejects.toThrow(); expect(rig.assets.size).toBe(0); expect(rig.jobs.size).toBe(2);
  });

  it('deduplicates through the existing protected domain and retains the unused verified copy as charged cleanup', async () => {
    const rig = fixture(); const checksum = createHash('sha256').update('vewport:protected-upload:v1\0'+'a'.repeat(64)+'\0image/png').digest('hex');
    const blob = Object.assign(new MediaContent(), { id: '99999999-9999-4999-8999-999999999999', organizationId: actor.orgId, checksumSha256: checksum,
      sourceSha256: 'a'.repeat(64), fileSize: 128, mimeType: 'image/png', storageKey: 'protected/'+actor.orgId+'/existing/source', status: 'ready' as const });
    rig.blobs.set(blob.id, blob); const before = rig.usedBytes();
    await rig.transport.adoptForGrant(actor, id);
    expect(rig.blobs.size).toBe(1); expect(rig.assets.get(id)?.contentId).toBe(blob.id); expect(rig.usedBytes()).toBe(before+128); expect(rig.queue).toHaveLength(0);
    expect([...rig.jobs.values()]).toContainEqual(expect.objectContaining({ sourceKind: 'upload-copy', verifiedSha256: 'a'.repeat(64), chargedBytes: 128 }));
  });

  it('keeps committed adoption when processing delivery fails; no duplicate entry/copy is created', async () => {
    const rig = fixture(); rig.controls.queueFailure = true;
    await expect(rig.transport.adoptForGrant(actor, id)).resolves.toEqual({ mediaId: id });
    await expect(rig.transport.adoptForGrant(actor, id)).resolves.toEqual({ mediaId: id }); expect(rig.assets.size).toBe(1); expect(rig.storage.copyObjectVerified).toHaveBeenCalledTimes(1);
  });

  it('refuses a same-size corrupt dedup destination while retaining the new verified copy', async () => {
    const rig = fixture(); const checksum = createHash('sha256').update('vewport:protected-upload:v1\0'+'a'.repeat(64)+'\0image/png').digest('hex');
    const blob = Object.assign(new MediaContent(), { id: '99999999-9999-4999-8999-999999999999', organizationId: actor.orgId,
      checksumSha256: checksum, sourceSha256: 'a'.repeat(64), fileSize: 128, mimeType: 'image/png', storageKey: 'protected/'+actor.orgId+'/existing/source', status: 'ready' as const });
    rig.blobs.set(blob.id, blob); rig.storage.verifyObjectDigest.mockResolvedValueOnce({ sha256: 'b'.repeat(64), contentLength: 128 });
    await expect(rig.transport.adoptForGrant(actor, id)).rejects.toThrow('readback');
    expect(rig.assets.size).toBe(0); expect(rig.jobs.size).toBe(2); expect(rig.storage.copyObjectVerified).toHaveBeenCalledTimes(1);
  });

  it('refuses an orphaned copy receipt before creating another intent', async () => {
    const rig = fixture();
    const receipt = Object.assign(new MediaCleanupJob(), { id: '99999999-9999-4999-8999-999999999999', organizationId: actor.orgId,
      sourceId: id, sourceKind: 'upload-adoption' as const, objectKeys: ['protected/'+actor.orgId+'/orphan/source'], chargedBytes: 128 });
    rig.jobs.set(receipt.id, receipt);
    await expect(rig.transport.adoptForGrant(actor, id)).rejects.toThrow('Existing copy ownership');
    expect(rig.storage.copyObjectVerified).not.toHaveBeenCalled(); expect(rig.jobs.size).toBe(2);
  });

  it('cannot overwrite a foreign entry even if its UUID conflicts with the planned grant ID', async () => {
    const rig = fixture();
    rig.assets.set(id, Object.assign(new MediaAsset(), { id, organizationId: '99999999-9999-4999-8999-999999999999', fileName: 'foreign.png' }));
    await expect(rig.transport.adoptForGrant(actor, id)).rejects.toThrow();
    expect(rig.assets.get(id)?.organizationId).toBe('99999999-9999-4999-8999-999999999999');
    expect(rig.assets.get(id)?.fileName).toBe('foreign.png'); expect(rig.blobs.size).toBe(0);
  });

  it('uses the existing filename suffix policy without replacing an existing root entry', async () => {
    const rig = fixture(), existingId = '99999999-9999-4999-8999-999999999999';
    rig.assets.set(existingId, Object.assign(new MediaAsset(), { id: existingId, organizationId: actor.orgId, folderId: null, fileName: 'fixture.png' }));
    await rig.transport.adoptForGrant(actor, id);
    expect(rig.assets.get(existingId)?.fileName).toBe('fixture.png'); expect(rig.assets.get(id)?.fileName).toBe('fixture (2).png');
  });

  it('blocks a second service instance while the original copy outcome is unresolved', async () => {
    const rig = fixture(); let finish: ((value: { sha256: string; contentLength: number }) => void) | undefined;
    rig.storage.copyObjectVerified.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = rig.transport.adoptForGrant(actor, id);
    await new Promise(resolve => setImmediate(resolve));
    if (!finish) throw new Error('Copy did not start');
    const second = new MediaUploadTransportService(rig.config, rig.grants);
    await expect(second.adoptForGrant(actor, id)).rejects.toThrow('unconfirmed');
    finish({ sha256: 'a'.repeat(64), contentLength: 128 });
    await expect(pending).resolves.toEqual({ mediaId: id }); expect(rig.storage.copyObjectVerified).toHaveBeenCalledTimes(1);
  });
});
