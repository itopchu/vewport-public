import { Logger, NotFoundException } from '@nestjs/common';
import { ScheduleContentType, type ResolvedPlaylist } from '@vewport/shared-types';
import type { EntityManager, Repository } from 'typeorm';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';
import { PlaylistsService } from '../../playlists/playlists.service';
import { Playlist } from '../../playlists/entities/playlist.entity';

const ORG='org-1', SID='screen-1', BASE='base-playlist', SCHEDULED='scheduled-playlist', DEFAULT='default-playlist';
function harness(options: { currentId?: string | null; emergency?: string; enabled?: boolean;
  winning?: ScheduleContentType; defaultId?: string; failResolution?: boolean } = {}) {
  let stored=Object.assign(new Screen(), { id: SID, organizationId: ORG, enabled: options.enabled ?? true,
    currentPlaylistId: options.currentId ?? null, emergencyOverrideUrl: options.emergency ?? null });
  const names: Record<string,string> = { [BASE]:'Base', [SCHEDULED]:'Scheduled', [DEFAULT]:'Default' };
  const gateway={ emitContentUpdated: jest.fn(), emitScreenContent: jest.fn(), emitConfigUpdated: jest.fn(), emitConfigUpdatedToWall: jest.fn() };
  const invalidateScreen=jest.fn(async () => undefined);
  const repo={
    save: jest.fn(async (screen: Screen) => { stored=Object.assign(new Screen(),screen); return screen; }),
    find: jest.fn(async (args: {where: {organizationId: string; currentPlaylistId?: string}}) =>
      args.where.organizationId===ORG && args.where.currentPlaylistId===stored.currentPlaylistId ? [{ id:SID }] : []),
    manager: { query: jest.fn(async () => options.winning ? [{id:SID}] : []) },
    createQueryBuilder: jest.fn(() => {
      const params: Record<string,unknown>={};
      const qb={ leftJoin:()=>qb, addSelect:()=>qb,
        where: (_query:string, values:Record<string,unknown>)=>{Object.assign(params,values);return qb;},
        andWhere: (_query:string, values:Record<string,unknown>)=>{Object.assign(params,values);return qb;},
        setLock:()=>qb,
        getRawAndEntities: async()=>({entities:params.orgId===ORG && params.id===SID ? [Object.assign(new Screen(),stored)] : [],
          raw:[{s_currentPlaylistName: stored.currentPlaylistId ? names[stored.currentPlaylistId] : null}]}),
      }; return qb;
    }),
  };
  // Lightweight transaction adapter; mutation-transaction.spec owns rollback/interleaving proof.
  const manager = Object.assign({}, Reflect.get(repo, 'manager'), {
    queryRunner: { isTransactionActive: true }, getRepository: () => repo,
  });
  Object.assign(manager, { transaction: async <T>(work: (value: EntityManager) => Promise<T>) => work(manager as unknown as EntityManager) });
  Object.assign(repo, { manager });

  const playlists={
    findOne:jest.fn(async (orgId:string,id:string)=>{if(orgId!==ORG||!names[id])throw new NotFoundException();return {id,name:names[id]};}),
    resolveForPlayer:jest.fn(async (id:string)=> names[id] ? {id,name:names[id],items:[]} as unknown as ResolvedPlaylist : null),
  };
  const schedules={findCandidatesForScreen:jest.fn(async()=>{
    if(options.failResolution)throw new Error('Synthetic schedule read failure');
    return options.winning ? [{id:'schedule'}] : [];
  })};
  const resolver={resolveActive:()=>({winning:options.winning ? {id:'schedule',contentType:options.winning,contentId:SCHEDULED} : null,nextBoundaryAt:null})};
  const service=new ScreensService(repo as unknown as Repository<Screen>, {find:async()=>[]} as never,
    {findById:async()=>({id:ORG,suspendedAt:null,settings:{},defaultContentPlaylistId:options.defaultId ?? null})} as never,
    {} as never,{} as never,gateway as never,playlists as never,schedules as never,resolver as never,
    {} as never,{} as never,{} as never,{} as never,{} as never,{} as never,{} as never,
    {get:()=>false} as never,{} as never);
  Object.defineProperty(service,'configEtagCache',{value:{invalidateScreen}});
  return {service,gateway,repo,playlists,invalidateScreen};
}

describe('playlist notifications preserve the actual winning content',()=>{
  beforeEach(()=>{jest.spyOn(Logger.prototype,'error').mockImplementation(()=>undefined);});
  afterEach(()=>{jest.restoreAllMocks();});

  it.each([
    [{emergency:'https://example.invalid/emergency'}, {kind:'livestream',url:'https://example.invalid/emergency'}],
    [{winning:ScheduleContentType.PLAYLIST}, {kind:'playlist',playlistId:SCHEDULED}],
    [{winning:ScheduleContentType.SLEEP}, {kind:'sleep'}],
    [{enabled:false}, {kind:'sleep'}],
  ] as const)('assigns the base while preserving a higher-priority winner: %j',async(options,expected)=>{
    const h=harness(options);await h.service.assignPlaylist(ORG,SID,BASE);
    expect(h.repo.save).toHaveBeenCalledTimes(1);
    expect(h.gateway.emitContentUpdated).toHaveBeenCalledWith(SID,expect.objectContaining(expected));
    expect(h.gateway.emitScreenContent).toHaveBeenCalledWith(ORG,{screenId:SID,currentPlaylistId:BASE,currentPlaylistName:'Base'});
    expect(h.invalidateScreen).toHaveBeenCalledWith(SID);
  });

  it('clearing the base immediately resolves the org default',async()=>{
    const h=harness({currentId:BASE,defaultId:DEFAULT});await h.service.assignPlaylist(ORG,SID,null);
    expect(h.gateway.emitContentUpdated).toHaveBeenCalledWith(SID,expect.objectContaining({kind:'playlist',playlistId:DEFAULT,reason:'assigned'}));
    expect(h.gateway.emitScreenContent).toHaveBeenCalledWith(ORG,{screenId:SID,currentPlaylistId:null,currentPlaylistName:null});
  });
  it('a genuine no-content result emits a blank only after resolution',async()=>{
    const h=harness({currentId:BASE});await h.service.assignPlaylist(ORG,SID,null);
    expect(h.gateway.emitContentUpdated).toHaveBeenCalledWith(SID,expect.objectContaining({kind:'playlist',playlist:null,playlistId:null,reason:'unassigned'}));
  });
  it('edit fan-out never substitutes the edited playlist after a resolution error',async()=>{
    const h=harness({currentId:BASE,failResolution:true});await h.service.notifyPlaylistUpdated(ORG,BASE,'playlist-updated');
    expect(h.gateway.emitContentUpdated).not.toHaveBeenCalled();
    expect(h.gateway.emitConfigUpdated).toHaveBeenCalledWith(SID);
    expect(Logger.prototype.error).toHaveBeenCalledWith(expect.stringContaining('resolve/deliver'),expect.stringContaining('Synthetic schedule read failure'));
  });
  it('a schedule-only consumer is never reported as having that playlist assigned',async()=>{
    const h=harness({winning:ScheduleContentType.PLAYLIST});await h.service.notifyPlaylistUpdated(ORG,SCHEDULED,'playlist-updated');
    expect(h.gateway.emitContentUpdated).toHaveBeenCalledWith(SID,expect.objectContaining({kind:'playlist',playlistId:SCHEDULED}));
    expect(h.gateway.emitScreenContent).toHaveBeenCalledWith(ORG,{screenId:SID,currentPlaylistId:null,currentPlaylistName:null});
  });
  it('a late delete notification preserves a replacement binding and its current content',async()=>{
    const h=harness({currentId:SCHEDULED});await h.service.emitPlaylistUnassigned(ORG,SID);
    expect(h.gateway.emitContentUpdated).toHaveBeenCalledWith(SID,expect.objectContaining({playlistId:SCHEDULED}));
    expect(h.gateway.emitScreenContent).toHaveBeenCalledWith(ORG,{screenId:SID,currentPlaylistId:SCHEDULED,currentPlaylistName:'Scheduled'});
  });
  it('delete fan-out preserves emergency/default content after the FK has cleared',async()=>{
    for(const options of [{emergency:'https://example.invalid/emergency'},{defaultId:DEFAULT}]){
      const h=harness(options);await h.service.emitPlaylistUnassigned(ORG,SID);
      expect(h.gateway.emitContentUpdated).toHaveBeenCalledWith(SID,expect.objectContaining('emergency' in options
        ? {kind:'livestream',url:options.emergency}:{kind:'playlist',playlistId:DEFAULT}));
    }
  });
  it('a foreign/missing screen cannot receive a content, dashboard or config event',async()=>{
    const h=harness({currentId:BASE});await h.service.emitPlaylistUnassigned('foreign-org',SID);
    expect(h.gateway.emitContentUpdated).not.toHaveBeenCalled();expect(h.gateway.emitScreenContent).not.toHaveBeenCalled();
    expect(h.gateway.emitConfigUpdated).not.toHaveBeenCalled();expect(h.invalidateScreen).not.toHaveBeenCalled();
  });
  it('deletion target enumeration includes the organization filter',async()=>{
    const h=harness({currentId:BASE});await h.service.findScreenIdsByPlaylistId(ORG,BASE);
    expect(h.repo.find).toHaveBeenCalledWith({where:{currentPlaylistId:BASE,organizationId:ORG},select:{id:true}});
  });
  it('does not deliver when assignment persistence fails',async()=>{
    const h=harness();h.repo.save.mockRejectedValueOnce(new Error('Synthetic save refusal'));
    await expect(h.service.assignPlaylist(ORG,SID,BASE)).rejects.toThrow();
    expect(h.gateway.emitContentUpdated).not.toHaveBeenCalled();
  });
  it('playlist removal propagates org scope and notifies after removal',async()=>{
    const calls:string[]=[];
    const screens={findScreenIdsByPlaylistId:jest.fn(async()=>{calls.push('enumerate');return[SID];}),
      emitPlaylistUnassigned:jest.fn(async()=>{calls.push('notify');})};
    const repo={remove:jest.fn(async()=>{calls.push('remove');})};
    const service=new PlaylistsService(repo as never,{} as never,{} as never,{} as never,screens as never,{} as never,{} as never,{} as never);
    jest.spyOn(service,'findOne').mockResolvedValue(Object.assign(new Playlist(),{id:BASE,organizationId:ORG}));
    await service.remove(ORG,BASE);
    expect(screens.findScreenIdsByPlaylistId).toHaveBeenCalledWith(ORG,BASE);
    expect(calls).toEqual(['enumerate','remove','notify']);
  });
});
