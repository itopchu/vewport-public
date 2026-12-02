import { Logger } from '@nestjs/common';
import { QueryFailedError, type EntityManager } from 'typeorm';
import { Screen } from '../entities/screen.entity';
import { Playlist } from '../../playlists/entities/playlist.entity';
import { createScreenMutationFixture } from './screen-mutation.fixture';

const scope = { userId: 'owner-1', isSuperAdmin: false };
describe('Fresh screen mutation transactions — synthetic storage/commit boundaries', () => {
  beforeEach(() => { jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined); });
  afterEach(() => { jest.restoreAllMocks(); });

  it('a rename preserves a newer assignment, group, enabled/fullscreen and device heartbeat/token', async () => {
    const f = createScreenMutationFixture();
    const result = await f.service.update('org-1', 'screen-1', { name: 'Renamed', slug: 'lobby' }, scope);
    expect(result).toMatchObject({ name: 'Renamed', currentPlaylistId: 'newer-playlist', currentGroupId: 'newer-group',
      enabled: false, forceFullscreen: true, tokenHash: 'newer-token', lastSeenAt: new Date(1234) });
    expect(f.reads[0]).toMatchObject({ params: { orgId: 'org-1', id: 'screen-1', ownerId: 'owner-1' }, lock: { mode: 'pessimistic_write', tables: ['s'] } });
    expect(f.events.indexOf('invalidate:false')).toBeGreaterThan(f.events.indexOf('commit'));
  });

  it('playlist assignment preserves the newly disabled target and device fields', async () => {
    const f = createScreenMutationFixture();
    expect(await f.service.assignPlaylist('org-1', 'screen-1', 'target-playlist', scope)).toMatchObject({
      currentPlaylistId: 'target-playlist', enabled: false, forceFullscreen: true, currentGroupId: 'newer-group', tokenHash: 'newer-token',
    });
    expect(f.events.indexOf('notify-content:false')).toBeGreaterThan(f.events.indexOf('commit'));
    expect(f.events).not.toContain('resolve-playlist:true');
  });

  it.each(['metadata', 'assignment'] as const)('fresh claim ownership is required for %s', async mode => {
    const f = createScreenMutationFixture(); f.controls.nextOwner = 'other-user';
    const result = mode === 'metadata' ? f.service.update('org-1', 'screen-1', { name: 'Other' }, scope)
      : f.service.assignPlaylist('org-1', 'screen-1', 'target-playlist', scope);
    await expect(result).rejects.toMatchObject({ status: 404 });
    expect(f.rows(Screen)[0]).toMatchObject({ name: 'Lobby', currentPlaylistId: 'newer-playlist', createdByUserId: 'other-user' });
    expect(f.events.some(event => event.startsWith('notify') || event.startsWith('invalidate'))).toBe(false);
  });

  it('an unclaimed screen stays editable and SUPER_ADMIN still cannot cross organizations', async () => {
    const f = createScreenMutationFixture(); f.controls.nextOwner = null;
    expect(await f.service.update('org-1', 'screen-1', { metadata: { notice: true } }, scope)).toMatchObject({ createdByUserId: null });
    await expect(f.service.update('other-org', 'screen-1', { name: 'Foreign' }, { ...scope, isSuperAdmin: true })).rejects.toMatchObject({ status: 404 });
  });

  it('assignment rechecks playlist ownership after resolution before saving the screen', async () => {
    const f = createScreenMutationFixture();
    const run = f.manager.transaction.bind(f.manager);
    f.manager.transaction = (async <T>(work: (manager: EntityManager) => Promise<T>): Promise<T> => {
      f.rows(Playlist)[0].createdByUserId = 'other-user'; return run(work);
    }) as typeof f.manager.transaction;
    await expect(f.service.assignPlaylist('org-1', 'screen-1', 'target-playlist', scope)).rejects.toMatchObject({ status: 404 });
    expect(f.rows(Screen)[0].currentPlaylistId).toBe('newer-playlist');
    expect(f.events.some(event => event.startsWith('notify'))).toBe(false);
  });

  it.each(['metadata', 'assignment'] as const)('a failed %s commit rolls back and emits no update', async mode => {
    const f = createScreenMutationFixture(); f.controls.failCommit = true;
    const result = mode === 'metadata' ? f.service.update('org-1', 'screen-1', { enabled: true, forceFullscreen: false }, scope)
      : f.service.assignPlaylist('org-1', 'screen-1', 'target-playlist', scope);
    await expect(result).rejects.toMatchObject({ status: 500 });
    expect(f.rows(Screen)[0]).toMatchObject({ name: 'Lobby', currentPlaylistId: 'newer-playlist', enabled: false, forceFullscreen: true });
    expect(f.events.some(event => event.startsWith('notify') || event.startsWith('invalidate') || event.startsWith('resolve-content'))).toBe(false);
    expect(JSON.stringify(jest.mocked(Logger.prototype.error).mock.calls)).not.toContain('synthetic-private-row-payload');
  });

  it('enabled/fullscreen notifications are calculated from the fresh row and follow commit', async () => {
    const f = createScreenMutationFixture();
    await f.service.update('org-1', 'screen-1', { enabled: true, forceFullscreen: false }, scope);
    expect(f.events.filter(event => event === 'notify-config:false')).toHaveLength(2);
    expect(f.events.indexOf('resolve-content:false')).toBeGreaterThan(f.events.indexOf('commit'));
  });

  it('an automatic slug collision rolls back and retries the entire transaction with a fresh row', async () => {
    const f = createScreenMutationFixture(); let failures = 1;
    f.hooks.beforeSave = target => { if (target === Screen && failures-- > 0) throw new QueryFailedError('synthetic', [], new Error('duplicate screen_slug')); };
    expect(await f.service.update('org-1', 'screen-1', { name: 'Renamed' }, scope)).toMatchObject({ name: 'Renamed', currentPlaylistId: 'newer-playlist' });
    expect(f.controls.transactions).toBe(2);
    expect(f.reads).toHaveLength(2);
    expect(f.events.filter(event => event === 'commit')).toHaveLength(1);
  });

  it('automatic slug exhaustion is bounded, rolls back, and emits nothing', async () => {
    const f = createScreenMutationFixture();
    f.hooks.beforeSave = () => { throw new QueryFailedError('synthetic', [], new Error('duplicate screen_slug private-payload')); };
    await expect(f.service.update('org-1', 'screen-1', { name: 'Renamed' }, scope)).rejects.toMatchObject({ status: 500 });
    expect(f.controls.transactions).toBe(5); expect(f.rows(Screen)[0].name).toBe('Lobby');
    expect(f.events.some(event => event.startsWith('notify') || event.startsWith('invalidate'))).toBe(false);
    expect(JSON.stringify(jest.mocked(Logger.prototype.error).mock.calls)).not.toContain('private-payload');
  });

  it('an explicit slug conflict is a single rolled-back attempt', async () => {
    const f = createScreenMutationFixture();
    f.rows(Screen).push(Object.assign(new Screen(), { id: 'other-screen', organizationId: 'other-org', slug: 'taken' }));
    await expect(f.service.update('org-1', 'screen-1', { slug: 'taken' }, scope)).rejects.toMatchObject({ status: 409 });
    expect(f.controls.transactions).toBe(1); expect(f.rows(Screen)[0].slug).toBe('lobby');
  });
});
