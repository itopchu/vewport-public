import { ConflictException, Logger, ServiceUnavailableException } from '@nestjs/common';
import { OrgRole } from '@vewport/shared-types';
import { grantAdoptionFixture, adoptionPrincipal as actor, adoptionGrantId as id } from './media-upload-grant-adoption.fixture';

const operation='66666666-6666-4666-8666-666666666666';
function fixture() {
  return grantAdoptionFixture({ copyObjectVerified: async (_from,_to,_mime,bytes) => ({sha256:'a'.repeat(64),contentLength:bytes}),
    verifyObjectDigest: async (_key,_mime,bytes) => ({sha256:'a'.repeat(64),contentLength:bytes}),
    headObject: async () => ({contentLength:128,etag:'"source"'}) });
}
function beforeChunks(rig:ReturnType<typeof fixture>):void {
  Object.assign(rig.row,{transportOffset:0,writeOperationId:null,writeOffset:null,writeBytes:null,writeSha256:null,
    writeStartedAt:null,writeAcknowledgedAt:null,writeETag:null,finishOperationId:null,finishStartedAt:null,
    finishAcknowledgedAt:null,finishETag:null,finishVersionId:null,finishSha256:null,finishVerifiedAt:null});
}

describe('durable controlled upload cancellation admission fence',()=>{
  beforeEach(()=>jest.spyOn(Logger.prototype,'error').mockImplementation(()=>undefined));
  afterEach(()=>jest.restoreAllMocks());
  it.each(['creating','uncertain','prepared'] as const)('latches %s cancellation without deleting ownership or releasing capacity',async state=>{
    const rig=fixture();beforeChunks(rig);rig.row.state=state;if(state!=='prepared')rig.row.transportCreatedAt=null;
    const before=rig.usedBytes(),result=await rig.grants.cancel(actor,id);
    expect(result.state).toBe(state);expect(result.progress?.phase).toBe('cancellation-requested');
    expect(result.cancellationRequestedAt).toEqual(expect.any(String));expect(result.closedAt).toBeNull();
    expect(result.reservedBytes).toBe(before);expect(rig.usedBytes()).toBe(before);expect(rig.jobs.size).toBe(1);
  });
  it('replays the first cancellation and metadata identity without renewing the grant',async()=>{
    const rig=fixture(),first=await rig.grants.cancel(actor,id),expiry=rig.row.expiresAt;
    const second=await rig.grants.cancel(actor,id);expect(second).toEqual(first);expect(rig.row.expiresAt).toEqual(expiry);
    expect(await rig.grants.read(actor,{clientNonce:rig.row.clientNonce})).toEqual(first);
  });
  it('makes create/recovery replays provider-free metadata results after cancellation',async()=>{
    const rig=fixture();beforeChunks(rig);await rig.grants.cancel(actor,id);
    await expect(rig.grants.beginTransport(actor,id)).resolves.toMatchObject({kind:'existing',grant:{progress:{phase:'cancellation-requested'}}});
    await expect(rig.grants.beginTransportRecovery(actor,id)).resolves.toMatchObject({kind:'existing',grant:{progress:{phase:'cancellation-requested'}}});
  });
  it('blocks new chunk, completion and adoption admission while retaining full ownership',async()=>{
    const rig=fixture(),before=rig.usedBytes();await rig.grants.cancel(actor,id);
    await expect(rig.grants.beginChunkWrite(actor,id,operation,0,128,'a'.repeat(64))).rejects.toThrow(ConflictException);
    await expect(rig.grants.beginCompletion(actor,id,operation)).rejects.toThrow('cancellation');
    await expect(rig.grants.beginAdoption(actor,id)).rejects.toThrow('cancellation');
    expect(rig.usedBytes()).toBe(before);expect(rig.assets.size).toBe(0);expect(rig.dispatches.size).toBe(0);
  });
  it('records a late acknowledgement of an already admitted part without reopening admission',async()=>{
    const rig=fixture();beforeChunks(rig);const admitted=await rig.grants.beginChunkWrite(actor,id,operation,0,128,'a'.repeat(64));
    if(admitted.kind!=='write')throw new Error('Missing writer admission');
    const before=rig.usedBytes();await rig.grants.cancel(actor,id);
    await expect(rig.grants.acknowledgeChunkWrite(actor,admitted.plan,'"positive-part"')).resolves.toEqual({operationId:operation,offset:128});
    const snapshot=await rig.grants.read(actor,{id});expect(snapshot.progress).toMatchObject({phase:'cancellation-requested',acceptedBytes:128});
    expect(snapshot.reservedBytes).toBe(before);expect(snapshot.cancellationRequestedAt).not.toBeNull();
    await expect(rig.grants.beginCompletion(actor,id,operation)).rejects.toThrow('cancellation');
  });
  it('captures a late known MPU ID and prepared acknowledgement without clearing cancellation',async()=>{
    const rig=fixture();beforeChunks(rig);rig.row.state='creating';rig.row.transportCreatedAt=null;rig.row.multipartUploadId=null;
    const row=rig.row,plan={orgId:actor.orgId,userId:actor.userId,grantId:id,generation:1 as const,attemptId:row.transportAttemptId!,key:row.stagingPrefix+'source',expectedBytes:128,mimeType:row.mimeType,reservedBytes:row.transportReservedBytes!};
    await rig.grants.cancel(actor,id);await rig.grants.recordMultipartCreated(actor,plan,'late-positive-mpu');
    const snapshot=await rig.grants.markTransportPrepared(actor,plan);
    expect(rig.row.multipartUploadId).toBe('late-positive-mpu');expect(snapshot.progress?.phase).toBe('cancellation-requested');
    expect(snapshot.reservedBytes).toBe(plan.reservedBytes);
  });
  it('retains a completed private copy but forbids a library entry when cancellation wins the adoption race',async()=>{
    const rig=fixture(),admission=await rig.grants.beginAdoption(actor,id);if(admission.kind==='existing')throw new Error('Missing adoption intent');
    const before=rig.usedBytes();await rig.grants.cancel(actor,id);
    await rig.grants.checkpointAdoption(actor,admission.plan,{sha256:'a'.repeat(64),contentLength:128});
    await expect(rig.grants.commitAdoption(actor,admission.plan)).rejects.toThrow('cancellation');
    expect(rig.assets.size).toBe(0);expect(rig.dispatches.size).toBe(0);expect(rig.usedBytes()).toBe(before);
    expect([...rig.jobs.values()]).toContainEqual(expect.objectContaining({sourceKind:'upload-verified',chargedBytes:128}));
  });
  it('does not cancel or remove already adopted media',async()=>{
    const rig=fixture();await rig.transport.adoptForGrant(actor,id);const before=rig.usedBytes();
    await expect(rig.grants.cancel(actor,id)).rejects.toThrow('already adopted');
    expect(rig.row.cancellationRequestedAt).toBeNull();expect(rig.assets.size).toBe(1);expect(rig.usedBytes()).toBe(before);
  });
  it('rolls a failed cancellation commit back without losing ownership or falsely fencing the grant',async()=>{
    const rig=fixture();rig.controls.failCancel=true;const before=rig.usedBytes();
    await expect(rig.grants.cancel(actor,id)).rejects.toThrow(ServiceUnavailableException);
    expect(rig.row.cancellationRequestedAt).toBeNull();expect(rig.usedBytes()).toBe(before);
    await expect(rig.grants.cancel(actor,id)).resolves.toMatchObject({progress:{phase:'cancellation-requested'}});
  });
  it('rechecks tenant, creator and current mutation authority before cancellation',async()=>{
    const rig=fixture();rig.controls.role=OrgRole.VIEWER;await expect(rig.grants.cancel(actor,id)).rejects.toThrow('cannot prepare');
    rig.controls.role=OrgRole.EDITOR;rig.controls.suspended=true;await expect(rig.grants.cancel(actor,id)).rejects.toThrow('unavailable');
    rig.controls.suspended=false;rig.row.createdByUserId='99999999-9999-4999-8999-999999999999';await expect(rig.grants.cancel(actor,id)).rejects.toThrow('not found');
    expect(rig.row.cancellationRequestedAt).toBeNull();
  });
});
