import { Logger } from '@nestjs/common';
import type { EntityManager, EntityTarget, ObjectLiteral, Repository } from 'typeorm';
import { MediaAssetStatus, MediaType, DesignStatus } from '@vewport/shared-types';
import { createStorageFixture } from '../../media/__tests__/widget-storage.fixture';
import { MediaAsset } from '../../media/entities/media-asset.entity';
import { Design } from '../../designs/entities/design.entity';
import { buildDesignFromSpec } from '../../designs/design-builder';
import { Composition } from '../../compositions/entities/composition.entity';
import { CompositionsService } from '../../compositions/compositions.service';
import { Playlist } from '../../playlists/entities/playlist.entity';
import { PlaylistItem } from '../../playlists/entities/playlist-item.entity';
import { PlaylistsService } from '../../playlists/playlists.service';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';

class FixtureDesignRef { id!:string; compositionId!:string; designId!:string }
class FixtureMediaRef { id!:string; compositionId!:string; mediaAssetId!:string }
const record=(value:unknown):Record<string,unknown>|null=>typeof value==='object'&&value!==null&&!Array.isArray(value)?value as Record<string,unknown>:null;

/** Real domain-service graph, explicit synthetic DB/aggregate/reverse-ref/notification adapters. No network or queue. */
export function createAtomicPublicationFixture(){
  const f=createStorageFixture(),outsideWrites:string[]=[],queries:Array<{target:string;params:Record<string,unknown>;lock:unknown}>=[];
  const controls={failCommit:false,failSaveTarget:null as string|null,usedBytes:4096,resolveCalls:0};
  f.rows(FixtureDesignRef);f.rows(FixtureMediaRef);
  f.rows(Screen).push(Object.assign(new Screen(),{id:'screen-1',organizationId:'org-1',createdByUserId:'owner-1',name:'Lobby',currentPlaylistId:null,enabled:true,metadata:{}}));
  f.rows(Design).push(Object.assign(new Design(),{id:'design-1',organizationId:'org-1',createdById:'owner-1',name:'Notice',width:1920,height:1080,currentVersion:1,status:DesignStatus.DRAFT,disabledAt:null,canvasData:buildDesignFromSpec({blocks:[{type:'body',text:'Synthetic notice'}]})}));
  f.rows(MediaAsset).push(Object.assign(new MediaAsset(),{id:'media-1',organizationId:'org-1',uploadedByUserId:'owner-1',originalName:'Poster',width:1920,height:1080,status:MediaAssetStatus.READY,mediaType:MediaType.IMAGE,disabledAt:null}));
  const originalTransaction=f.db.transaction.bind(f.db);
  f.db.transaction=(async<T>(work:(manager:EntityManager)=>Promise<T>):Promise<T>=>originalTransaction(async manager=>{
    const result=await work(manager);if(controls.failCommit)throw new Error('Synthetic aggregate commit failure');return result;
  })) as EntityManager['transaction'];
  f.manager.transaction=f.db.transaction.bind(f.db) as EntityManager['transaction'];
  f.hooks.beforeSave=(target)=>{if(!f.manager.queryRunner?.isTransactionActive)outsideWrites.push(target.name);if(controls.failSaveTarget===target.name)throw new Error('Synthetic '+target.name+' write failure');};
  const originalQuery=f.manager.query.bind(f.manager);
  f.manager.query=(async(sql:string,params?:unknown[]):Promise<unknown>=>{
    if(sql.includes('composition_design_refs')||sql.includes('composition_media_refs')){
      const compositionId=String(params?.[0]);
      if(sql.startsWith('DELETE')){
        if(sql.includes('composition_design_refs'))await f.repo(FixtureDesignRef).delete({compositionId});
        else await f.repo(FixtureMediaRef).delete({compositionId});
      }else if(sql.startsWith('INSERT')){
        for(const id of params?.slice(1)??[]){
          if(sql.includes('composition_design_refs'))await f.repo(FixtureDesignRef).save(Object.assign(new FixtureDesignRef(),{id:compositionId+':'+String(id),compositionId,designId:String(id)}));
          else await f.repo(FixtureMediaRef).save(Object.assign(new FixtureMediaRef(),{id:compositionId+':'+String(id),compositionId,mediaAssetId:String(id)}));
        }
      }else throw new Error('Unsupported reverse-reference fixture query');
      return[];
    }
    return originalQuery(sql,params);
  }) as EntityManager['query'];
  function repo<T extends ObjectLiteral>(target:EntityTarget<T>):Repository<T>{
    const base=f.repo(target as new()=>T);Object.defineProperty(base,'manager',{value:f.manager});
    if(target===Screen||target===Composition||target===PlaylistItem){
      base.createQueryBuilder=(()=>{
        const params:Record<string,unknown>={};let lock:unknown=null;
        const query={
          leftJoin:()=>query,addSelect:()=>query,select:()=>query,
          where:(_sql:string,values?:Record<string,unknown>)=>{Object.assign(params,values);return query;},
          andWhere:(_sql:string,values?:Record<string,unknown>)=>{Object.assign(params,values);return query;},
          setLock:(mode:string,_version?:number,tables?:string[])=>{lock={mode,tables};return query;},
          getRawAndEntities:async()=>{
            queries.push({target:'Screen',params:{...params},lock});
            const rows=f.rows(Screen).filter(row=>row.id===params.id&&row.organizationId===params.orgId&&(params.ownerId===undefined||row.createdByUserId===params.ownerId||row.createdByUserId===null));
            return{entities:structuredClone(rows),raw:rows.map(row=>({s_currentPlaylistName:f.rows(Playlist).find(playlist=>playlist.id===row.currentPlaylistId&&playlist.organizationId===row.organizationId)?.name??null}))};
          },
          getOne:async()=>{
            queries.push({target:'Composition',params:{...params},lock});
            const parsed:unknown=JSON.parse(String(params.probe)),wanted=Array.isArray(parsed)?record(parsed[0]):null;
            const content=wanted?record(wanted.content):null;if(!content)throw new Error('Invalid auto-composition fixture probe');
            const match=f.rows(Composition).find(row=>row.organizationId===params.orgId&&row.isAuto&&row.placements.length===1&&JSON.stringify(row.placements[0].content)===JSON.stringify(content));
            return match?structuredClone(match):null;
          },
          getRawOne:async()=>({next:String(Math.max(-1,...f.rows(PlaylistItem).filter(item=>item.playlistId===params.id).map(item=>item.position))+1)}),
        };return query;
      }) as unknown as Repository<T>['createQueryBuilder'];
    }
    return base;
  }
  f.manager.getRepository=repo;
  const compositions=Object.create(CompositionsService.prototype) as CompositionsService;
  Object.defineProperties(compositions,{compositionRepo:{value:repo(Composition)},logger:{value:new Logger('FixtureCompositions')}});
  const playlists=Object.create(PlaylistsService.prototype) as PlaylistsService;
  Object.defineProperties(playlists,{playlistRepo:{value:repo(Playlist)},itemRepo:{value:repo(PlaylistItem)},designRepo:{value:repo(Design)},mediaRepo:{value:repo(MediaAsset)},compositions:{value:compositions},config:{value:f.config},logger:{value:new Logger('FixturePlaylists')},
    fanOutPlaylistUpdated:{value:async()=>{f.events.push('notify:playlist');}},resolveForPlayer:{value:async(id:string)=>{controls.resolveCalls++;const playlist=f.rows(Playlist).find(row=>row.id===id);return playlist?{id,name:playlist.name,items:[]}:null;}}});
  const storageUsage={usedBytes:async(orgId:string,manager?:EntityManager)=>{f.events.push('measure:'+orgId+':'+String(manager===f.manager));return controls.usedBytes;}};
  const screens=Object.create(ScreensService.prototype) as ScreensService;
  Object.defineProperties(screens,{screenRepo:{value:repo(Screen)},playlistsLookup:{value:playlists},storageUsage:{value:storageUsage},logger:{value:new Logger('FixtureScreens')},refreshPlaylistConsumer:{value:async()=>{f.events.push('notify:screen');}}});
  return{...f,screens,playlists,compositions,controls,outsideWrites,queries,
    designRefs:()=>f.rows(FixtureDesignRef),mediaRefs:()=>f.rows(FixtureMediaRef)};
}
