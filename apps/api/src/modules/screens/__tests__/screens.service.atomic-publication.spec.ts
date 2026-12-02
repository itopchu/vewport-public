import { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { MediaAssetStatus } from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';
import { Design } from '../../designs/entities/design.entity';
import { MediaAsset } from '../../media/entities/media-asset.entity';
import { Composition } from '../../compositions/entities/composition.entity';
import { Playlist } from '../../playlists/entities/playlist.entity';
import { PlaylistItem } from '../../playlists/entities/playlist-item.entity';
import { Screen } from '../entities/screen.entity';
import { createAtomicPublicationFixture } from './atomic-publication.fixture';

const owner={userId:'owner-1',isSuperAdmin:false};
function expectNoAggregate(f:ReturnType<typeof createAtomicPublicationFixture>){
  expect(f.rows(Playlist)).toHaveLength(0);expect(f.rows(PlaylistItem)).toHaveLength(0);expect(f.rows(Composition)).toHaveLength(0);
  expect(f.designRefs()).toHaveLength(0);expect(f.mediaRefs()).toHaveLength(0);expect(f.rows(Screen)[0].currentPlaylistId).toBeNull();
  expect(f.events.filter(event=>event.startsWith('notify:'))).toEqual([]);
}
describe('Ordinary publication aggregate — real domain helpers, synthetic DB/measurement/notifications',()=>{
  beforeEach(()=>{jest.spyOn(Logger.prototype,'error').mockImplementation(()=>undefined);});
  afterEach(()=>{jest.restoreAllMocks();});
  it.each(['design','media'] as const)('commits %s wrapper/refs/playlist/item/binding together before any notification',async kind=>{
    const f=createAtomicPublicationFixture(),saved=await f.screens.publishContentToScreen('org-1','screen-1',kind==='design'?{designId:'design-1'}:{mediaId:'media-1'},'owner-1',owner);
    expect(f.rows(Playlist)).toHaveLength(1);expect(f.rows(PlaylistItem)).toHaveLength(1);expect(f.rows(Composition)).toHaveLength(1);
    expect(saved.currentPlaylistId).toBe(f.rows(Playlist)[0].id);expect(saved.currentPlaylistName).toBe('Lobby — published');
    expect(kind==='design'?f.designRefs():f.mediaRefs()).toHaveLength(1);expect(f.outsideWrites).toEqual([]);expect(f.controls.resolveCalls).toBe(0);
    expect(f.events.filter(event=>event==='commit')).toHaveLength(1);expect(f.events).toContain('measure:org-1:true');
    expect(f.events.filter(event=>event.startsWith('notify:'))).toEqual(['notify:screen']);expect(f.events.indexOf('notify:screen')).toBeGreaterThan(f.events.indexOf('commit'));
    expect(f.queries.find(query=>query.target==='Screen')).toMatchObject({params:{id:'screen-1',orgId:'org-1',ownerId:'owner-1'},lock:{mode:'pessimistic_write',tables:['s']}});
  });
  it.each(['design','media'] as const)('missing %s refuses with zero wrappers or new playlists',async kind=>{
    const f=createAtomicPublicationFixture();await expect(f.screens.publishContentToScreen('org-1','screen-1',kind==='design'?{designId:'missing'}:{mediaId:'missing'},'owner-1',owner)).rejects.toMatchObject({status:404});expectNoAggregate(f);
  });
  it.each(['design-owner','design-org','media-owner','media-org'] as const)('foreign %s content is the same 404 and leaves no aggregate',async kind=>{
    const f=createAtomicPublicationFixture();
    if(kind==='design-owner')f.rows(Design)[0].createdById='other-owner';if(kind==='design-org')f.rows(Design)[0].organizationId='org-2';
    if(kind==='media-owner')f.rows(MediaAsset)[0].uploadedByUserId='other-owner';if(kind==='media-org')f.rows(MediaAsset)[0].organizationId='org-2';
    await expect(f.screens.publishContentToScreen('org-1','screen-1',kind.startsWith('design')?{designId:'design-1'}:{mediaId:'media-1'},'owner-1',owner)).rejects.toMatchObject({status:404});expectNoAggregate(f);
  });
  it('refuses a newly foreign target before creating programme rows',async()=>{
    const f=createAtomicPublicationFixture();f.rows(Screen)[0].createdByUserId='other-owner';
    await expect(f.screens.publishContentToScreen('org-1','screen-1',{designId:'design-1'},'owner-1',owner)).rejects.toMatchObject({status:404});expectNoAggregate(f);
  });
  it('preserves the existing unclaimed-pool target policy',async()=>{
    const f=createAtomicPublicationFixture();f.rows(Screen)[0].createdByUserId=null;
    expect(await f.screens.publishContentToScreen('org-1','screen-1',{designId:'design-1'},'owner-1',owner)).toHaveProperty('currentPlaylistId');
  });
  it.each(['design','media'] as const)('moderated %s rolls back its newly created playlist',async kind=>{
    const f=createAtomicPublicationFixture();if(kind==='design')f.rows(Design)[0].disabledAt=new Date();else f.rows(MediaAsset)[0].disabledAt=new Date();
    await expect(f.screens.publishContentToScreen('org-1','screen-1',kind==='design'?{designId:'design-1'}:{mediaId:'media-1'},'owner-1',owner)).rejects.toMatchObject({status:400});expectNoAggregate(f);
  });
  it('unready media and unsaved design are refused without programme rows',async()=>{
    const f=createAtomicPublicationFixture();f.rows(MediaAsset)[0].status=MediaAssetStatus.PROCESSING;
    await expect(f.screens.publishContentToScreen('org-1','screen-1',{mediaId:'media-1'},'owner-1',owner)).rejects.toMatchObject({status:409});expectNoAggregate(f);
    f.rows(Design)[0].canvasData=null;await expect(f.screens.publishContentToScreen('org-1','screen-1',{designId:'design-1'},'owner-1',owner)).rejects.toMatchObject({status:409});expectNoAggregate(f);
  });
  it('quota refusal rolls back all metadata and leaves the old binding unchanged',async()=>{
    const f=createAtomicPublicationFixture();f.controls.usedBytes=Number.MAX_SAFE_INTEGER;
    await expect(f.screens.publishContentToScreen('org-1','screen-1',{mediaId:'media-1'},'owner-1',owner)).rejects.toMatchObject({status:403});expectNoAggregate(f);
    expect(f.events).toContain('measure:org-1:true');
  });
  it.each(['Composition','PlaylistItem','Screen'])('%s failure rolls back earlier programme rows and reverse references',async target=>{
    const f=createAtomicPublicationFixture();f.controls.failSaveTarget=target;
    await expect(f.screens.publishContentToScreen('org-1','screen-1',{designId:'design-1'},'owner-1',owner)).rejects.toMatchObject({status:500});expectNoAggregate(f);
  });
  it('commit failure emits no notification and restores every created row/binding',async()=>{
    const f=createAtomicPublicationFixture();f.controls.failCommit=true;
    await expect(f.screens.publishContentToScreen('org-1','screen-1',{designId:'design-1'},'owner-1',owner)).rejects.toMatchObject({status:500});expectNoAggregate(f);
  });
  it('participates in a supplied transaction and leaves postcommit delivery to that caller',async()=>{
    const f=createAtomicPublicationFixture();
    await expect(f.db.transaction(async manager=>{
      await f.screens.publishContentToScreen('org-1','screen-1',{designId:'design-1'},'owner-1',owner,manager);
      expect(f.events.filter(event=>event.startsWith('notify:'))).toEqual([]);throw new Error('Caller rolls back the aggregate');
    })).rejects.toThrow('Caller rolls back');expectNoAggregate(f);
  });
  it('rejects an inactive supplied manager before accessing persistence',async()=>{
    const f=createAtomicPublicationFixture(),inactive={queryRunner:{isTransactionActive:false}} as unknown as EntityManager;
    await expect(f.screens.publishContentToScreen('org-1','screen-1',{designId:'design-1'},'owner-1',owner,inactive)).rejects.toMatchObject({status:500});expectNoAggregate(f);expect(f.queries).toHaveLength(0);
  });
  it('suspension is rechecked before all publication writes',async()=>{
    const f=createAtomicPublicationFixture();f.rows(Organization)[0].suspendedAt=new Date();
    await expect(f.screens.publishContentToScreen('org-1','screen-1',{designId:'design-1'},'owner-1',owner)).rejects.toMatchObject({status:403});expectNoAggregate(f);
  });
  it('invalid accounting fails closed rather than admitting a NaN budget',async()=>{
    const f=createAtomicPublicationFixture();f.controls.usedBytes=Number.NaN;
    await expect(f.screens.publishContentToScreen('org-1','screen-1',{designId:'design-1'},'owner-1',owner)).rejects.toMatchObject({status:500});expectNoAggregate(f);
  });
});
