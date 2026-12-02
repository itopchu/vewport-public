import { ConflictException, ForbiddenException, GoneException, Logger, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { MediaAssetStatus, OrgRole, serializeAgentMediaRequest } from '@vewport/shared-types';
import { safeFetch } from '../../../common/net/safe-fetch';
import { createStorageFixture } from '../../media/__tests__/widget-storage.fixture';
import { MediaService } from '../../media/media.service';
import { ImmutableMediaLoaderService } from '../../media/services/immutable-media-loader.service';
import { AgentMediaImport } from '../../media/entities/agent-media-import.entity';
import { MediaAsset } from '../../media/entities/media-asset.entity';
import { MediaContent } from '../../media/entities/media-content.entity';
import { MediaCleanupJob } from '../../media/entities/media-cleanup-job.entity';
import { ApiKey } from '../../api-keys/entities/api-key.entity';
import { Membership } from '../../organizations/entities/membership.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import { User } from '../../users/entities/user.entity';
import { AgentOperation } from '../entities/agent-operation.entity';
import { AgentOperationsService } from '../agent-operations.service';
import { AccountDeletionService } from '../../users/account-deletion.service';

jest.mock('../../../common/net/safe-fetch', () => ({
  ...jest.requireActual<typeof import('../../../common/net/safe-fetch')>('../../../common/net/safe-fetch'),
  safeFetch: jest.fn(),
}));
const fetchImage = jest.mocked(safeFetch);
const principal = { orgId: 'org-1', userId: 'user-1', apiKeyId: 'key-1' };
const input = { url: 'https://example.invalid/poster.png?signature=private-fixture', name: 'Poster' };

async function setup() {
  const f = createStorageFixture();
  Object.assign(f.settings, { AGENT_OPERATION_TTL_SECONDS: 86400, AGENT_OPERATION_RETENTION_SECONDS: 604800,
    AGENT_OPERATION_MAX_ACTIVE:20, AGENT_OPERATION_MAX_RETAINED:1000, AGENT_OPERATION_SWEEP_BATCH_SIZE:100,
    AGENT_MEDIA_MAX_DOWNLOAD_BYTES:1024*1024, AGENT_MEDIA_MAX_STORED_BYTES:2*1024*1024,
    AGENT_MEDIA_MAX_PIXELS:1024*1024, AGENT_MEDIA_MAX_DIMENSION:1024,
    AGENT_MEDIA_DOWNLOAD_TIMEOUT_MS:1000, AGENT_MEDIA_PROCESS_TIMEOUT_SECONDS:2,
    AGENT_MEDIA_PUT_TIMEOUT_MS:1000, AGENT_MEDIA_ATTEMPT_TTL_SECONDS:60,
    AGENT_MEDIA_LOCAL_CONCURRENCY:1, AGENT_MEDIA_MAX_PENDING_PER_ORG:1 });
  f.rows(ApiKey).push(Object.assign(new ApiKey(), {id:principal.apiKeyId,organizationId:principal.orgId,createdByUserId:principal.userId,revokedAt:null,scopes:['media:write']}));
  f.rows(Membership).push(Object.assign(new Membership(), {id:'member-1',organizationId:principal.orgId,userId:principal.userId,isActive:true,role:OrgRole.EDITOR}));
  f.rows(User).push(Object.assign(new User(), {id:principal.userId,disabledAt:null,deletedAt:null,emailVerified:true,mustSetPassword:false}));
  const media=Object.create(MediaService.prototype) as MediaService;
  Object.defineProperty(media,'logger',{value:new Logger('SyntheticMediaEntryProvider')});
  const loader=new ImmutableMediaLoaderService(f.config,f.storage);
  const operations=new AgentOperationsService(f.db,f.config,f.sweeps,{} as never,media,loader,f.usage);
  let source:Buffer=await sharp({create:{width:16,height:8,channels:4,background:{r:200,g:20,b:30,alpha:1}}}).png().toBuffer();
  fetchImage.mockImplementation(async()=>new Response(new Uint8Array(source),{status:200,headers:{'content-type':'application/octet-stream'}}));
  const reserve=async(request=input)=>operations.reserve(principal,{clientNonce:randomUUID(),action:'import_media',requestFingerprint:createHash('sha256').update(serializeAgentMediaRequest(request)).digest('hex')});
  return {...f,media,loader,operations,reserve,setSource:(bytes:Buffer)=>{source=bytes;},getSource:()=>Buffer.from(source)};
}

describe('reserved immutable image import — synthetic DB/storage, real decoder/domain code',()=>{
  beforeEach(()=>{jest.clearAllMocks();jest.spyOn(Logger.prototype,'error').mockImplementation(()=>undefined);});
  afterEach(()=>{jest.restoreAllMocks();});

  it('commits known key/bytes before PUT, then attaches one creator-owned entry and result together',async()=>{
    const f=await setup(), operation=await f.reserve();
    f.hooks.beforePut=async key=>{
      expect(f.rows(AgentMediaImport)).toHaveLength(1);
      expect(f.rows(AgentMediaImport)[0]).toMatchObject({phase:'prepared',reservedBytes:0,operationId:operation.id});
      expect(f.rows(MediaContent)[0]).toMatchObject({storageKey:key,isImmutable:true,status:'processing'});
      expect(await f.usage.usedBytes(principal.orgId)).toBe(f.rows(MediaContent)[0].fileSize);
      expect(f.rows(MediaAsset)).toHaveLength(0);expect(f.rows(AgentOperation)[0].result).toBeNull();
    };
    const result=await f.operations.materializeMedia(principal,operation.id,input);
    expect(result).toMatchObject({state:'completed',action:'import_media',result:{kind:'media',media:{id:operation.id,width:16,height:8,mediaType:'image'}}});
    expect(f.rows(MediaAsset)).toHaveLength(1);expect(f.rows(AgentMediaImport)).toHaveLength(0);
    const asset=f.rows(MediaAsset)[0],blob=f.rows(MediaContent)[0],bytes=f.objects.get(blob.storageKey);
    expect(asset).toMatchObject({uploadedByUserId:principal.userId,organizationId:principal.orgId,status:MediaAssetStatus.READY,contentId:blob.id});
    expect(blob.immutableSha256).toBe(createHash('sha256').update(bytes!).digest('hex'));
    expect(asset.checksumSha256).toBe(blob.immutableSha256);
  });

  it('exact replay/readback survives expiry or library deletion without fetching/creating a replacement',async()=>{
    const f=await setup(),operation=await f.reserve();
    const first=await f.operations.materializeMedia(principal,operation.id,input);
    // Advance the observed clock without editing the immutable identity times.
    jest.spyOn(Date,'now').mockReturnValue(Date.parse(operation.expiresAt)+1);
    f.rows(MediaAsset).splice(0);
    expect(await f.operations.materializeMedia(principal,operation.id,input)).toEqual(first);
    expect(await f.operations.read(principal,{id:operation.id})).toEqual(first);
    expect(fetchImage).toHaveBeenCalledTimes(1);expect(f.rows(MediaAsset)).toHaveLength(0);
  });

  it('new intent at the same changed URL preserves the original raw bytes/entry',async()=>{
    const f=await setup(),first=await f.reserve();await f.operations.materializeMedia(principal,first.id,input);
    const original=f.rows(MediaContent)[0],raw=Buffer.from(f.objects.get(original.storageKey)!);
    f.setSource(await sharp({create:{width:16,height:8,channels:4,background:{r:10,g:30,b:220,alpha:1}}}).png().toBuffer());
    const second=await f.reserve();await f.operations.materializeMedia(principal,second.id,input);
    expect(f.rows(MediaAsset)).toHaveLength(2);expect(f.rows(MediaContent)).toHaveLength(2);
    expect(f.objects.get(original.storageKey)).toEqual(raw);expect(fetchImage).toHaveBeenCalledTimes(2);
    expect(f.rows(MediaAsset).map(row=>row.fileName)).toEqual(['Poster.png','Poster ('+second.id+').png']);
  });

  it('deduplicates only equal verified canonical bytes within the org without another PUT',async()=>{
    const f=await setup();for(let i=0;i<2;i++){const operation=await f.reserve();await f.operations.materializeMedia(principal,operation.id,input);}
    expect(f.rows(MediaAsset)).toHaveLength(2);expect(f.rows(MediaContent)).toHaveLength(1);
    expect(f.events.filter(event=>event.startsWith('put:'))).toHaveLength(1);
    expect(await f.usage.usedBytes(principal.orgId)).toBe(f.rows(MediaContent)[0].fileSize);
  });

  it('concurrent exact retry returns pending and performs no second fetch/PUT',async()=>{
    const f=await setup(),operation=await f.reserve();
    let release:(()=>void)|undefined,started:(()=>void)|undefined;
    const holding=new Promise<void>(resolve=>{release=resolve;}),ready=new Promise<void>(resolve=>{started=resolve;});
    f.hooks.beforePut=async()=>{started?.();await holding;};
    const first=f.operations.materializeMedia(principal,operation.id,input);await ready;
    try{
      expect(await f.operations.materializeMedia(principal,operation.id,input)).toMatchObject({state:'processing',phase:'storing'});
      expect(await f.operations.read(principal,{id:operation.id})).toMatchObject({state:'processing'});
      expect(fetchImage).toHaveBeenCalledTimes(1);
    }finally{release?.();}
    expect(await first).toHaveProperty('state','completed');expect(f.rows(MediaAsset)).toHaveLength(1);
  });

  it('failed final commit retains staged bytes/lease, then transfers charge to durable cleanup',async()=>{
    const f=await setup(),operation=await f.reserve();
    f.hooks.beforeSave=(target,row)=>{if(target===AgentOperation&&row.result)throw new Error('Synthetic receipt commit failure');};
    await expect(f.operations.materializeMedia(principal,operation.id,input)).rejects.toMatchObject({status:500});
    expect(f.rows(MediaAsset)).toHaveLength(0);expect(f.rows(AgentOperation)[0].result).toBeNull();
    expect(f.rows(AgentMediaImport)).toHaveLength(1);expect(f.objects.size).toBe(1);
    const bytes=f.rows(MediaContent)[0].fileSize;
    expect(await f.usage.usedBytes(principal.orgId)).toBe(bytes);
    delete f.hooks.beforeSave;
    const ticket=f.rows(AgentMediaImport)[0];ticket.expiresAt=new Date(Date.now()-2000);ticket.retireAfter=new Date(Date.now()-1);
    await f.operations.expireMediaImports();
    expect(f.rows(AgentMediaImport)).toHaveLength(0);expect(f.rows(MediaContent)).toHaveLength(0);
    expect(f.rows(MediaCleanupJob)[0].chargedBytes).toBe(bytes);expect(await f.usage.usedBytes(principal.orgId)).toBe(bytes);
    await f.cleanup.sweep();expect(f.objects.size).toBe(0);expect(await f.usage.usedBytes(principal.orgId)).toBe(0);
  });

  it('unknown PUT failure leaves a known charged key; cleanup failure retains it for retry',async()=>{
    const f=await setup(),operation=await f.reserve();f.failures.put.add('*');
    await expect(f.operations.materializeMedia(principal,operation.id,input)).rejects.toBeInstanceOf(ConflictException);
    expect(f.rows(AgentMediaImport)[0].phase).toBe('prepared');expect(f.rows(MediaAsset)).toHaveLength(0);
    const ticket=f.rows(AgentMediaImport)[0];ticket.expiresAt=new Date(Date.now()-2000);ticket.retireAfter=new Date(Date.now()-1);
    await f.operations.expireMediaImports();f.failures.delete.add('*');await f.cleanup.sweep();
    expect(f.rows(MediaCleanupJob)).toHaveLength(1);expect(f.rows(MediaCleanupJob)[0].attempts).toBe(1);
    expect(await f.usage.usedBytes(principal.orgId)).toBeGreaterThan(0);
  });

  it('receipt retention cannot prune an unresolved media lease',async()=>{
    const f=await setup(),operation=await f.reserve();f.failures.put.add('*');
    await expect(f.operations.materializeMedia(principal,operation.id,input)).rejects.toThrow();
    f.rows(AgentOperation)[0].retainedUntil=new Date(Date.now()-1);
    await f.operations.pruneReservations();expect(f.rows(AgentOperation)).toHaveLength(1);
    expect(f.rows(AgentMediaImport)).toHaveLength(1);
  });

  it('refuses changed input, another valid key, expiry and quota before download',async()=>{
    const f=await setup(),operation=await f.reserve();
    await expect(f.operations.materializeMedia(principal,operation.id,{...input,name:'Changed'})).rejects.toBeInstanceOf(ConflictException);
    f.rows(ApiKey).push(Object.assign(new ApiKey(),{...f.rows(ApiKey)[0],id:'other-key'}));
    await expect(f.operations.materializeMedia({...principal,apiKeyId:'other-key'},operation.id,input)).rejects.toBeInstanceOf(NotFoundException);
    jest.spyOn(f.usage,'usedBytes').mockResolvedValue(Number.MAX_SAFE_INTEGER);
    await expect(f.operations.materializeMedia(principal,operation.id,input)).rejects.toBeInstanceOf(ForbiddenException);
    f.rows(AgentOperation)[0].expiresAt=new Date(Date.now()-1);
    await expect(f.operations.materializeMedia(principal,operation.id,input)).rejects.toBeInstanceOf(GoneException);
    expect(fetchImage).not.toHaveBeenCalled();expect(f.objects.size).toBe(0);
  });

  it('rechecks authority after decoding and refuses storage after revocation',async()=>{
    const f=await setup(),operation=await f.reserve(),load=f.loader.load.bind(f.loader);
    jest.spyOn(f.loader,'load').mockImplementation(async(...args)=>{const result=await load(...args);f.rows(ApiKey)[0].revokedAt=new Date();return result;});
    await expect(f.operations.materializeMedia(principal,operation.id,input)).rejects.toMatchObject({status:401});
    expect(f.objects.size).toBe(0);expect(f.rows(MediaAsset)).toHaveLength(0);
  });

  it('rejects SVG/PDF/animated and malformed bytes, never trusting the remote MIME header',async()=>{
    const f=await setup();
    for(const bytes of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),Buffer.from('%PDF-1.7'),Buffer.from('bad bytes')]){
      f.setSource(bytes);const operation=await f.reserve();
      await expect(f.operations.materializeMedia(principal,operation.id,input)).rejects.toMatchObject({status:400});
      const ticket=f.rows(AgentMediaImport)[0];ticket.expiresAt=new Date(Date.now()-2000);ticket.retireAfter=new Date(Date.now()-1);await f.operations.expireMediaImports();
    }
    expect(f.objects.size).toBe(0);expect(f.rows(MediaAsset)).toHaveLength(0);
  });

  it('strips source metadata and bounds download, dimensions and canonical output',async()=>{
    const f=await setup();
    f.setSource(await sharp({create:{width:16,height:8,channels:3,background:'red'}}).withMetadata({exif:{IFD0:{Artist:'private-person'}}}).jpeg().toBuffer());
    const operation=await f.reserve();await f.operations.materializeMedia(principal,operation.id,input);
    expect((await sharp(f.objects.get(f.rows(MediaContent)[0].storageKey)!).metadata()).exif).toBeUndefined();
    const g=await setup();g.settings.AGENT_MEDIA_MAX_PIXELS=1;const tooLarge=await g.reserve();
    await expect(g.operations.materializeMedia(principal,tooLarge.id,input)).rejects.toMatchObject({status:400});expect(g.objects.size).toBe(0);
  });

  it('never returns or logs a signed URL from a native network failure',async()=>{
    const f=await setup(),operation=await f.reserve();fetchImage.mockRejectedValueOnce(new Error('Native URL '+input.url));
    let failure:unknown;try{await f.operations.materializeMedia(principal,operation.id,input);}catch(error:unknown){failure=error;}
    expect(String(failure)).not.toContain('private-fixture');
    expect(JSON.stringify(jest.mocked(Logger.prototype.error).mock.calls)).not.toContain('private-fixture');
  });
  it('rejects known PNG/WebP animation markers before decoding',async()=>{
    const f=await setup(),png=f.getSource();
    const marker=Buffer.alloc(20);marker.writeUInt32BE(8,0);marker.write('acTL',4,'ascii');marker.writeUInt32BE(2,8);
    const apng=Buffer.concat([png.subarray(0,33),marker,png.subarray(33)]);
    f.setSource(apng);await expect(f.loader.load({url:input.url,name:'Poster'},1024*1024,new Date(Date.now()+10000)))
      .rejects.toMatchObject({response:{code:'AGENT_MEDIA_FORMAT_UNSUPPORTED'}});
    const webp=Buffer.alloc(20);webp.write('RIFF',0,'ascii');webp.writeUInt32LE(12,4);webp.write('WEBPANIM',8,'ascii');
    f.setSource(webp);await expect(f.loader.load({url:input.url,name:'Poster'},1024*1024,new Date(Date.now()+10000)))
      .rejects.toMatchObject({response:{code:'AGENT_MEDIA_FORMAT_UNSUPPORTED'}});
  });
  it('rolls back attachment if its deadline elapses during the final save',async()=>{
    const f=await setup(),operation=await f.reserve();let clock:jest.SpyInstance|undefined;
    f.hooks.beforeSave=(target,row)=>{if(target===AgentOperation&&row.result)clock=jest.spyOn(Date,'now').mockReturnValue(Date.now()+120000);};
    try{await expect(f.operations.materializeMedia(principal,operation.id,input)).rejects.toMatchObject({status:409});}
    finally{clock?.mockRestore();}
    expect(f.rows(MediaAsset)).toHaveLength(0);expect(f.rows(AgentOperation)[0].result).toBeNull();expect(f.rows(AgentMediaImport)).toHaveLength(1);
  });
  it('teardown preserves an in-flight key and defers cleanup until its retirement fence',async()=>{
    const f=await setup(),operation=await f.reserve();f.rows(Membership)[0].role=OrgRole.OWNER;
    let release:(()=>void)|undefined,started:(()=>void)|undefined;
    const hold=new Promise<void>(resolve=>{release=resolve;}),ready=new Promise<void>(resolve=>{started=resolve;});
    f.hooks.beforePut=async()=>{started?.();await hold;};
    const pending=f.operations.materializeMedia(principal,operation.id,input);
    // Install the rejection handler before forcing teardown, avoiding an
    // unhandled rejection while the original writer is deliberately paused.
    const outcome=pending.then(value=>({value}),error=>({error: error as unknown}));await ready;
    const fence=f.rows(AgentMediaImport)[0].retireAfter.getTime();
    const deletion=new AccountDeletionService(f.db,f.repo(Membership),{revokeAllForUser:async()=>undefined} as never,{purgeForUser:async()=>undefined} as never);
    try{
      await deletion.deleteAccount(principal.userId);
      expect(f.rows(AgentMediaImport)).toHaveLength(0);
      expect(f.rows(MediaCleanupJob)[0].nextAttemptAt.getTime()).toBeGreaterThanOrEqual(fence);
      await f.cleanup.sweep();expect(f.rows(MediaCleanupJob)).toHaveLength(1);
    }finally{release?.();}
    expect(await outcome).toHaveProperty('error');expect(f.rows(MediaAsset)).toHaveLength(0);
    expect(f.objects.size).toBe(1);expect(f.rows(MediaCleanupJob)[0].objectKeys).toHaveLength(1);
    f.rows(MediaCleanupJob)[0].nextAttemptAt=new Date(Date.now()-1);await f.cleanup.sweep();expect(f.objects.size).toBe(0);
  });
  it('bounds declared/chunked downloads and encoded output before any PUT',async()=>{
    const f=await setup(),deadline=new Date(Date.now()+10000);
    fetchImage.mockResolvedValueOnce(new Response(new Uint8Array(f.getSource()),{headers:{'content-length':String(2*1024*1024)}}));
    await expect(f.loader.load({url:input.url,name:'Poster'},1024*1024,deadline)).rejects.toMatchObject({status:400});
    fetchImage.mockResolvedValueOnce(new Response(new Uint8Array(1024*1024+1)));
    await expect(f.loader.load({url:input.url,name:'Poster'},1024*1024,deadline)).rejects.toMatchObject({status:400});
    await expect(f.loader.load({url:input.url,name:'Poster'},1,deadline)).rejects.toMatchObject({status:400});
    expect(f.objects.size).toBe(0);
  });
  it.each(['key','creator','member','role','scope','organization'] as const)('fresh %s refusal stops an already reserved import before download',async kind=>{
    const f=await setup(),operation=await f.reserve();
    if(kind==='key')f.rows(ApiKey)[0].revokedAt=new Date();
    if(kind==='creator')f.rows(User)[0].disabledAt=new Date();
    if(kind==='member')f.rows(Membership)[0].isActive=false;
    if(kind==='role')f.rows(Membership)[0].role=OrgRole.VIEWER;
    if(kind==='scope')f.rows(ApiKey)[0].scopes=[];
    if(kind==='organization')f.rows(Organization)[0].suspendedAt=new Date();
    await expect(f.operations.materializeMedia(principal,operation.id,input)).rejects.toMatchObject({status:['key','creator','member'].includes(kind)?401:403});
    expect(fetchImage).not.toHaveBeenCalled();expect(f.objects.size).toBe(0);expect(f.rows(AgentMediaImport)).toHaveLength(0);
  });
  it.each(['jpeg','webp'] as const)('fully decodes supported %s bytes and returns a measured PNG',async format=>{
    const f=await setup();f.setSource(await sharp(f.getSource()).toFormat(format).toBuffer());
    const operation=await f.reserve();await f.operations.materializeMedia(principal,operation.id,input);
    const blob=f.rows(MediaContent)[0],metadata=await sharp(f.objects.get(blob.storageKey)!).metadata();
    expect(metadata).toMatchObject({format:'png',width:16,height:8});expect(blob.fileSize).toBe(f.objects.get(blob.storageKey)!.length);
  });

  it('cancel before execution is terminal across exact nonce replay and never starts download',async()=>{
    const f=await setup(),operation=await f.reserve();
    const stopped=await f.operations.cancel(principal,operation.id);
    expect(stopped).toMatchObject({...operation,state:'cancelled',stagingHeld:false,retryAfterSeconds:0});
    expect(await f.operations.cancel(principal,operation.id)).toEqual(stopped);
    expect(await f.operations.reserve(principal,{clientNonce:operation.clientNonce,action:operation.action,requestFingerprint:operation.requestFingerprint})).toEqual(stopped);
    await expect(f.operations.materializeMedia(principal,operation.id,input)).rejects.toMatchObject({status:409,response:{code:'AGENT_OPERATION_CANCELLED'}});
    expect(fetchImage).not.toHaveBeenCalled();expect(f.rows(AgentMediaImport)).toHaveLength(0);expect(f.objects.size).toBe(0);
  });

  it('cancels a paused download without allowing its decoded result to create storage ownership',async()=>{
    const f=await setup(),operation=await f.reserve(),load=f.loader.load.bind(f.loader);
    let release:(()=>void)|undefined,started:(()=>void)|undefined;
    const hold=new Promise<void>(resolve=>{release=resolve;}),ready=new Promise<void>(resolve=>{started=resolve;});
    jest.spyOn(f.loader,'load').mockImplementation(async(...args)=>{started?.();await hold;return load(...args);});
    const outcome=f.operations.materializeMedia(principal,operation.id,input).then(value=>({value}),error=>({error:error as unknown}));await ready;
    const ticket=structuredClone(f.rows(AgentMediaImport)[0]),charged=await f.usage.usedBytes(principal.orgId);
    try{
      expect(await f.operations.cancel(principal,operation.id)).toMatchObject({state:'cancelled',stagingHeld:true});
      expect(f.rows(AgentMediaImport)[0]).toEqual(ticket);expect(await f.usage.usedBytes(principal.orgId)).toBe(charged);
    }finally{release?.();}
    expect(await outcome).toMatchObject({error:{status:409,response:{code:'AGENT_OPERATION_CANCELLED'}}});
    expect(f.rows(MediaContent)).toHaveLength(0);expect(f.rows(MediaAsset)).toHaveLength(0);expect(f.objects.size).toBe(0);
  });

  it('cancel during PUT preserves charge/key until retirement; late completion cannot attach an asset',async()=>{
    const f=await setup(),operation=await f.reserve();
    let release:(()=>void)|undefined,started:(()=>void)|undefined;
    const hold=new Promise<void>(resolve=>{release=resolve;}),ready=new Promise<void>(resolve=>{started=resolve;});
    f.hooks.beforePut=async()=>{started?.();await hold;};
    const outcome=f.operations.materializeMedia(principal,operation.id,input).then(value=>({value}),error=>({error:error as unknown}));await ready;
    const ticket=structuredClone(f.rows(AgentMediaImport)[0]),bytes=f.rows(MediaContent)[0].fileSize;
    try{
      const stopped=await f.operations.cancel(principal,operation.id);expect(stopped).toMatchObject({state:'cancelled',stagingHeld:true});
      expect(f.rows(AgentMediaImport)[0]).toEqual(ticket);expect(await f.usage.usedBytes(principal.orgId)).toBe(bytes);
      await f.operations.expireMediaImports();await f.cleanup.sweep();expect(f.rows(AgentMediaImport)).toHaveLength(1);expect(f.rows(MediaCleanupJob)).toHaveLength(0);
      expect(await f.operations.cancel(principal,operation.id)).toEqual(stopped);
    }finally{release?.();}
    expect(await outcome).toMatchObject({error:{status:409,response:{code:'AGENT_OPERATION_CANCELLED'}}});
    expect(f.rows(MediaAsset)).toHaveLength(0);expect(f.objects.size).toBe(1);
    jest.useFakeTimers({now:ticket.retireAfter.getTime()+1});
    try{await f.operations.expireMediaImports();}finally{jest.useRealTimers();}
    expect(f.rows(AgentMediaImport)).toHaveLength(0);expect(f.rows(MediaCleanupJob)[0].chargedBytes).toBe(bytes);
    expect(await f.usage.usedBytes(principal.orgId)).toBe(bytes);
    expect(await f.operations.read(principal,{id:operation.id})).toMatchObject({state:'cancelled',stagingHeld:false,retryAfterSeconds:0});
    f.rows(MediaCleanupJob)[0].nextAttemptAt=new Date(Date.now()-1);
    f.failures.delete.add('*');await f.cleanup.sweep();expect(f.objects.size).toBe(1);expect(f.rows(MediaCleanupJob)).toHaveLength(1);
    f.failures.delete.clear();f.rows(MediaCleanupJob)[0].nextAttemptAt=new Date(Date.now()-1);await f.cleanup.sweep();
    expect(f.objects.size).toBe(0);expect(await f.usage.usedBytes(principal.orgId)).toBe(0);
  });

  it('completed media cannot be cancelled or removed through the operation route',async()=>{
    const f=await setup(),operation=await f.reserve(),completed=await f.operations.materializeMedia(principal,operation.id,input);
    const key=f.rows(MediaContent)[0].storageKey,bytes=Buffer.from(f.objects.get(key)!);
    await expect(f.operations.cancel(principal,operation.id)).rejects.toMatchObject({status:409,response:{code:'AGENT_OPERATION_COMPLETED'}});
    expect(await f.operations.read(principal,{id:operation.id})).toEqual(completed);expect(f.rows(MediaAsset)).toHaveLength(1);expect(f.objects.get(key)).toEqual(bytes);
  });

  it('cancel persistence failure rolls back the terminal state and never drops existing staging',async()=>{
    const f=await setup(),operation=await f.reserve();f.failures.put.add('*');
    await expect(f.operations.materializeMedia(principal,operation.id,input)).rejects.toThrow();
    const ticket=structuredClone(f.rows(AgentMediaImport)[0]);
    f.hooks.beforeSave=(target,row)=>{if(target===AgentOperation&&row.cancelledAt)throw new Error('Synthetic cancellation rollback');};
    await expect(f.operations.cancel(principal,operation.id)).rejects.toMatchObject({status:500});
    expect(f.rows(AgentOperation)[0].cancelledAt).toBeNull();expect(f.rows(AgentMediaImport)[0]).toEqual(ticket);
  });

  it('cancelled readback survives action expiry until original receipt retention, without extending either date',async()=>{
    const f=await setup(),operation=await f.reserve(),stopped=await f.operations.cancel(principal,operation.id);
    const clock=jest.spyOn(Date,'now').mockReturnValue(new Date(operation.expiresAt).getTime()+1);
    try{expect(await f.operations.read(principal,{id:operation.id})).toEqual(stopped);expect(await f.operations.cancel(principal,operation.id)).toEqual(stopped);}
    finally{clock.mockRestore();}
    const retentionClock=jest.spyOn(Date,'now').mockReturnValue(new Date(operation.retainedUntil).getTime());
    try{await expect(f.operations.cancel(principal,operation.id)).rejects.toBeInstanceOf(GoneException);}
    finally{retentionClock.mockRestore();}
  });

  it('cancellation hides other org/creator/key identities behind the same missing-operation 404',async()=>{
    const f=await setup(),operation=await f.reserve();
    for(const actor of [{...principal,orgId:'org-2'},{...principal,userId:'other-user'},{...principal,apiKeyId:'other-key'}]){
      await expect(f.operations.cancel(actor,operation.id)).rejects.toMatchObject({status:404,response:{code:'AGENT_OPERATION_UNKNOWN'}});
    }
    await expect(f.operations.cancel(principal,randomUUID())).rejects.toMatchObject({status:404,response:{code:'AGENT_OPERATION_UNKNOWN'}});
    expect(f.rows(AgentOperation)[0].cancelledAt).toBeNull();
  });

  it.each(['key','creator','member','role','scope','organization'] as const)('current %s authority is required even to repeat cancellation',async kind=>{
    const f=await setup(),operation=await f.reserve();await f.operations.cancel(principal,operation.id);
    if(kind==='key')f.rows(ApiKey)[0].revokedAt=new Date();
    if(kind==='creator')f.rows(User)[0].disabledAt=new Date();
    if(kind==='member')f.rows(Membership)[0].isActive=false;
    if(kind==='role')f.rows(Membership)[0].role=OrgRole.VIEWER;
    if(kind==='scope')f.rows(ApiKey)[0].scopes=[];
    if(kind==='organization')f.rows(Organization)[0].suspendedAt=new Date();
    await expect(f.operations.cancel(principal,operation.id)).rejects.toMatchObject({status:['key','creator','member'].includes(kind)?401:403});
  });
});
