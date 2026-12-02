import { Logger } from '@nestjs/common';
import { Screen } from '../entities/screen.entity';
import { createRemainingScreenMutationFixture } from './screen-remaining-mutations.fixture';

type Mutation = 'pairing-code' | 'unlock' | 'rotate' | 'release' | 'group' | 'kiosk' | 'emergency';
const modes: Mutation[] = ['pairing-code', 'unlock', 'rotate', 'release', 'group', 'kiosk', 'emergency'];
const scope = { userId: 'owner-1', isSuperAdmin: false };
function mutate(f: ReturnType<typeof createRemainingScreenMutationFixture>, mode: Mutation) {
  if (mode === 'pairing-code') return f.service.regeneratePairingCode('org-1', 'screen-1', 'owner-1', scope);
  if (mode === 'unlock') return f.service.unlockScreen('org-1', 'screen-1', 'owner-1', scope);
  if (mode === 'rotate') return f.service.rotateToken('org-1', 'screen-1', 'owner-1', scope);
  if (mode === 'release') return f.service.releaseClaim('org-1', 'screen-1', 'owner-1', scope);
  if (mode === 'group') return f.service.assignGroup('org-1', 'screen-1', 'target-group', scope);
  if (mode === 'kiosk') return f.service.setKioskApp('org-1', 'screen-1', 'target-app', scope);
  return f.service.setEmergencyOverride('org-1', 'screen-1', null, { userId: 'owner-1', label: 'Synthetic operator' }, scope);
}
function setup(mode: Mutation) {
  const f = createRemainingScreenMutationFixture();
  if (mode === 'unlock' || mode === 'rotate' || mode === 'release') f.rows(Screen)[0].tokenHash = 'old-token';
  return f;
}
describe('Remaining screen mutation transactions — synthetic storage/IO/commit faults', () => {
  beforeEach(() => { jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined); });
  afterEach(() => { jest.restoreAllMocks(); });

  it.each(modes)('%s preserves newer unrelated assignment and display fields', async mode => {
    const f = setup(mode);
    f.mutationControls.beforeWrite = () => Object.assign(f.rows(Screen)[0], { currentPlaylistId: 'newer-playlist', enabled: false, name: 'Fresh name', metadata: { fresh: true } });
    await mutate(f, mode);
    expect(f.rows(Screen)[0]).toMatchObject({ currentPlaylistId: 'newer-playlist', enabled: false, name: 'Fresh name', metadata: { fresh: true } });
    expect(f.reads.at(-1)?.lock).toEqual({ mode: 'pessimistic_write', tables: ['s'] });
    expect(f.events).not.toContain('issue:true'); expect(f.events).not.toContain('kick:true');
    if (mode === 'group') expect(f.rows(Screen)[0].currentGroupId).toBe('target-group');
    if (mode === 'kiosk') expect(f.rows(Screen)[0].currentKioskAppId).toBe('target-app');
    if (mode === 'release') expect(f.rows(Screen)[0]).toMatchObject({ createdByUserId: null, tokenHash: null });
  });

  it.each(modes)('%s refuses a changed claim before saving or issuing/kicking', async mode => {
    const f = setup(mode);
    f.mutationControls.beforeWrite = () => { f.rows(Screen)[0].createdByUserId = 'other-user'; };
    await expect(mutate(f, mode)).rejects.toMatchObject({ status: 404 });
    expect(f.rows(Screen)[0].createdByUserId).toBe('other-user');
    expect(f.events.some(event => /^(issue|kick|audit|invalidate|notify)/.test(event))).toBe(false);
  });

  it.each(modes)('failed %s commit rolls back and sends no external effect', async mode => {
    const f = setup(mode); f.controls.failCommit = true;
    await expect(mutate(f, mode)).rejects.toMatchObject({ status: 500 });
    expect(f.rows(Screen)[0]).toMatchObject({ name: 'Lobby', currentPlaylistId: 'old-playlist', createdByUserId: 'owner-1' });
    expect(f.events.some(event => /^(issue|kick|audit|invalidate|notify|hydrate|resolve-content)/.test(event))).toBe(false);
  });

  it('regeneration refuses a token installed after the initial read', async () => {
    const f = setup('pairing-code');
    f.mutationControls.beforeWrite = () => { f.rows(Screen)[0].tokenHash = 'winning-token'; };
    await expect(mutate(f, 'pairing-code')).rejects.toMatchObject({ status: 409 });
    expect(f.rows(Screen)[0].tokenHash).toBe('winning-token'); expect(f.events).not.toContain('issue:false');
  });

  it('rotation takes the org lock before quota admission on a currently released slot', async () => {
    const f = setup('rotate');
    f.mutationControls.beforeWrite = () => { f.rows(Screen)[0].tokenHash = null; };
    await mutate(f, 'rotate');
    expect(f.events.indexOf('org-lock:true')).toBeLessThan(f.events.indexOf('quota:true'));
    expect(f.events.indexOf('issue:false')).toBeGreaterThan(f.events.indexOf('commit'));
    expect(f.rows(Screen)[0].createdByUserId).toBe('owner-1');
  });

  it('rotation of a held slot preserves the at-cap bypass and kicks after commit', async () => {
    const f = setup('rotate'); await mutate(f, 'rotate');
    expect(f.events).not.toContain('quota:true');
    expect(f.events.indexOf('kick:false')).toBeGreaterThan(f.events.indexOf('commit'));
  });

  it('fresh already-released state is a no-op without a stale kick or audit', async () => {
    const f = setup('release');
    f.mutationControls.beforeWrite = () => Object.assign(f.rows(Screen)[0], { tokenHash: null, createdByUserId: null });
    await mutate(f, 'release');
    expect(f.events.some(event => /^(save:|kick|audit)/.test(event))).toBe(false);
  });

  it('kiosk binding uses the current site and refuses a cross-site target', async () => {
    const f = setup('kiosk'); f.mutationControls.beforeWrite = () => { f.rows(Screen)[0].siteId = 'site-2'; };
    await expect(mutate(f, 'kiosk')).rejects.toMatchObject({ status: 409 });
    expect(f.rows(Screen)[0].currentKioskAppId).toBeUndefined();
  });

  it('foreign group refusal remains typed and changes no binding', async () => {
    const f = setup('group'); f.mutationControls.groupAllowed = false;
    await expect(mutate(f, 'group')).rejects.toMatchObject({ status: 404 });
    expect(f.rows(Screen)[0].currentGroupId).toBeNull();
  });
});
