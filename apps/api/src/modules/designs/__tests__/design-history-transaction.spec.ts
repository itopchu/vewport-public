import { ConflictException, Logger, NotFoundException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { DataSource, type EntityManager, type EntityTarget, type FindOneOptions, type ObjectLiteral, type Repository } from 'typeorm';
import { DesignStatus } from '@vewport/shared-types';
import type { ScreensService } from '../../screens/screens.service';
import type { MediaAsset } from '../../media/entities/media-asset.entity';
import type { ThumbnailJobData } from '../../../workers/thumbnail.constants';
import { createStorageFixture } from '../../media/__tests__/widget-storage.fixture';
import { DesignsService } from '../designs.service';
import { buildDesignFromSpec } from '../design-builder';
import { Design } from '../entities/design.entity';
import { DesignVersion } from '../entities/design-version.entity';

const ownership={userId:'owner-1',isSuperAdmin:false};
const canvas=(name:string)=>buildDesignFromSpec({blocks:[{type:'body',text:name}]});
function fixture(){
  const f=createStorageFixture(),A=canvas('Before'),B=canvas('Concurrent'),C=canvas('Restore');
  f.rows(Design).push(Object.assign(new Design(),{id:'design-1',organizationId:'org-1',createdById:'owner-1',name:'Name',description:null,tags:[],width:1920,height:1080,status:DesignStatus.DRAFT,currentVersion:7,canvasData:A,animationData:null,isSample:false}));
  f.rows(DesignVersion).push(Object.assign(new DesignVersion(),{id:'version-target',designId:'design-1',versionNumber:5,canvasData:C,animationData:null,changeNote:null}));
  const locks:FindOneOptions<Design>[]=[],timeline:string[]=[];
  const getRepository:EntityManager['getRepository']=f.manager.getRepository.bind(f.manager);
  f.manager.getRepository=<T extends ObjectLiteral>(target:EntityTarget<T>):Repository<T>=>{
    const repository=getRepository<T>(target);
    if(target===Design){const find=repository.findOne.bind(repository);repository.findOne=async options=>{locks.push(options as unknown as FindOneOptions<Design>);return find(options);};}
    if(target===DesignVersion){const find=repository.find.bind(repository);repository.findOne=async options=>(await find({...options,take:1}))[0]??null;}
    return repository;
  };
  const controls={interleave:true,failCommit:false};
  const source={transaction:async<T>(work:(manager:EntityManager)=>Promise<T>):Promise<T>=>{
    // Model an independent committed canvas save after an earlier preflight read.
    if(controls.interleave){f.rows(Design)[0].canvasData=B;f.rows(Design)[0].currentVersion=8;controls.interleave=false;timeline.push('concurrent-edit');}
    return f.db.transaction(async manager=>{const result=await work(manager);timeline.push('before-commit');if(controls.failCommit)throw new Error('synthetic-private-canvas-payload');return result;})
      .then(value=>{timeline.push('commit');return value;});
  }} as unknown as DataSource;
  const screens={notifyDesignUpdatedViaCompositions:jest.fn(async()=>{timeline.push('notify-content');}),notifyEntityUpdated:jest.fn(async()=>{timeline.push('notify-editor');})};
  const service=new DesignsService(f.repo(Design),f.repo(DesignVersion),{} as Repository<MediaAsset>,{} as Queue<ThumbnailJobData>,source,screens as unknown as ScreensService,f.usage);
  return{...f,A,B,C,service,locks,timeline,controls,screens};
}

describe('Fresh design/history transaction reads — synthetic serialized DB and commit faults',()=>{
  beforeEach(()=>{jest.spyOn(Logger.prototype,'error').mockImplementation(()=>undefined);});
  afterEach(()=>{jest.restoreAllMocks();});
  it('metadata update preserves the latest concurrently committed canvas and canvas clock',async()=>{
    const f=fixture();const saved=await f.service.update('org-1','owner-1','design-1',{name:'Renamed',tags:['tag']},ownership);
    expect(saved).toMatchObject({name:'Renamed',tags:['tag'],currentVersion:8,canvasData:f.B});
    expect(f.locks[0]).toMatchObject({where:{id:'design-1',organizationId:'org-1',createdById:'owner-1'},lock:{mode:'pessimistic_write'}});
  });
  it('publish snapshots the latest canvas, preserves its clock, and fans out only after commit',async()=>{
    const f=fixture(),saved=await f.service.publish('org-1','owner-1','design-1',{},ownership);
    expect(saved).toMatchObject({status:DesignStatus.PUBLISHED,currentVersion:8,canvasData:f.B});
    expect(f.rows(DesignVersion).at(-1)).toMatchObject({versionNumber:6,canvasData:f.B,changeNote:'Published'});
    expect(f.timeline.indexOf('notify-content')).toBeGreaterThan(f.timeline.indexOf('commit'));
    expect(f.timeline.indexOf('notify-editor')).toBeGreaterThan(f.timeline.indexOf('commit'));
  });
  it('explicit history save captures the latest canvas without changing live content',async()=>{
    const f=fixture(),version=await f.service.saveVersion('org-1','owner-1','design-1',{changeNote:'Milestone'},ownership);
    expect(version).toMatchObject({versionNumber:6,canvasData:f.B,changeNote:'Milestone'});expect(f.rows(Design)[0]).toMatchObject({currentVersion:8,canvasData:f.B,status:DesignStatus.DRAFT});
    expect(f.screens.notifyEntityUpdated).not.toHaveBeenCalled();
  });
  it('restore backs up latest work, advances from its clock and records the restored snapshot atomically',async()=>{
    const f=fixture(),saved=await f.service.restoreVersion('org-1','owner-1','design-1','version-target',ownership);
    expect(saved).toMatchObject({currentVersion:9,canvasData:f.C,lastEditedById:'owner-1'});
    expect(f.rows(DesignVersion).map(row=>row.versionNumber)).toEqual([5,6,7]);
    expect(f.rows(DesignVersion)[1]).toMatchObject({canvasData:f.B,changeNote:'Pre-restore backup'});
    expect(f.rows(DesignVersion)[2]).toMatchObject({canvasData:f.C,changeNote:'Restored from v5'});
    expect(f.timeline.indexOf('notify-content')).toBeGreaterThan(f.timeline.indexOf('commit'));
  });
  it.each(['publish','restore'] as const)('failed %s commit restores live/history state and emits nothing',async action=>{
    const f=fixture();f.controls.failCommit=true;
    const work=action==='publish'?f.service.publish('org-1','owner-1','design-1',{},ownership):f.service.restoreVersion('org-1','owner-1','design-1','version-target',ownership);
    await expect(work).rejects.toMatchObject({status:500});expect(f.rows(DesignVersion)).toHaveLength(1);expect(f.rows(Design)[0]).toMatchObject({currentVersion:8,canvasData:f.B,status:DesignStatus.DRAFT});
    expect(f.screens.notifyEntityUpdated).not.toHaveBeenCalled();expect(f.screens.notifyDesignUpdatedViaCompositions).not.toHaveBeenCalled();
    expect(JSON.stringify(jest.mocked(Logger.prototype.error).mock.calls)).not.toContain('synthetic-private-canvas-payload');
  });
  it('a missing/other-design history target is 404 before backup or notification',async()=>{
    const f=fixture();f.rows(DesignVersion)[0].designId='other-design';
    await expect(f.service.restoreVersion('org-1','owner-1','design-1','version-target',ownership)).rejects.toBeInstanceOf(NotFoundException);
    expect(f.rows(DesignVersion)).toHaveLength(1);expect(f.rows(Design)[0]).toMatchObject({currentVersion:8,canvasData:f.B});expect(f.screens.notifyEntityUpdated).not.toHaveBeenCalled();
  });
  it.each(['metadata','publish','snapshot','restore'] as const)('fresh org/creator ownership is required for %s',async action=>{
    const f=fixture(),wrong={userId:'other-user',isSuperAdmin:false};
    const call=action==='metadata'?f.service.update('org-1','other-user','design-1',{name:'Other'},wrong):action==='publish'?f.service.publish('org-1','other-user','design-1',{},wrong):action==='snapshot'?f.service.saveVersion('org-1','other-user','design-1',{},wrong):f.service.restoreVersion('org-1','other-user','design-1','version-target',wrong);
    await expect(call).rejects.toBeInstanceOf(NotFoundException);expect(f.rows(DesignVersion)).toHaveLength(1);expect(f.rows(Design)[0].name).toBe('Name');expect(f.screens.notifyEntityUpdated).not.toHaveBeenCalled();
  });
  it('the existing SUPER_ADMIN owner bypass still requires the matching org',async()=>{
    const f=fixture(),scope={userId:'staff',isSuperAdmin:true};
    await expect(f.service.update('org-2','staff','design-1',{name:'Wrong org'},scope)).rejects.toBeInstanceOf(NotFoundException);
    expect(await f.service.update('org-1','staff','design-1',{name:'Reviewed'},scope)).toHaveProperty('name','Reviewed');
  });
  it('null-canvas publish/snapshot refuses before history save and commit',async()=>{
    const f=fixture();f.controls.interleave=false;f.rows(Design)[0].canvasData=null;
    await expect(f.service.publish('org-1','owner-1','design-1',{},ownership)).rejects.toBeInstanceOf(ConflictException);
    await expect(f.service.saveVersion('org-1','owner-1','design-1',{},ownership)).rejects.toBeInstanceOf(ConflictException);
    expect(f.rows(DesignVersion)).toHaveLength(1);expect(f.screens.notifyEntityUpdated).not.toHaveBeenCalled();
  });
  it('a failure in the second restore snapshot rolls back the backup and restored content',async()=>{
    const f=fixture();f.hooks.beforeSave=(target,row)=>{if(target===DesignVersion&&typeof row.changeNote==='string'&&row.changeNote.startsWith('Restored from'))throw new Error('Injected second snapshot fault');};
    await expect(f.service.restoreVersion('org-1','owner-1','design-1','version-target',ownership)).rejects.toMatchObject({status:500});
    expect(f.rows(DesignVersion)).toHaveLength(1);expect(f.rows(Design)[0]).toMatchObject({currentVersion:8,canvasData:f.B});expect(f.screens.notifyEntityUpdated).not.toHaveBeenCalled();
  });
});
