import { Logger } from '@nestjs/common';
import { Screen } from '../entities/screen.entity';
import { createScreenBindingFixture } from './screen-binding.fixture';

type BindMode = 'immediate' | 'confirmed' | 'device-auth';
const modes: BindMode[] = ['immediate', 'confirmed', 'device-auth'];
const scope = { userId: 'owner-1', isSuperAdmin: false };
const meta = { ip: null, userAgent: null };
function bind(f: ReturnType<typeof createScreenBindingFixture>, mode: BindMode) {
  if (mode === 'device-auth') return f.service.claimScreenViaDeviceAuth('org-1', 'owner-1', 'screen-1', 'device-1', meta);
  if (mode === 'confirmed') return f.service.confirmBinding('org-1', 'owner-1', 'screen-1', 'device-1', meta, scope);
  return f.service.bindDevice('org-1', 'owner-1', 'screen-1', 'ABC234', meta, scope);
}

describe('Fresh screen authority at token mint — synthetic DB/pairing/config seams', () => {
  beforeEach(() => { jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined); });
  afterEach(() => { jest.restoreAllMocks(); });

  it.each(modes)('%s cannot replace a token installed after its initial unpaired read', async mode => {
    const f = createScreenBindingFixture();
    f.bindControls.beforeMint = () => { f.rows(Screen)[0].tokenHash = 'winning-device-hash'; };
    await expect(bind(f, mode)).rejects.toMatchObject({ status: 409 });
    expect(f.rows(Screen)[0].tokenHash).toBe('winning-device-hash');
    expect(f.delivered).toHaveLength(0);
    expect(f.events.some(event => event.startsWith('build-config') || event.startsWith('audit'))).toBe(false);
    expect(f.reads.at(-1)?.lock).toEqual({ mode: 'pessimistic_write', tables: ['s'] });
  });

  it.each(modes)('%s rechecks the current claim and refuses another owner', async mode => {
    const f = createScreenBindingFixture();
    f.bindControls.beforeMint = () => { f.rows(Screen)[0].createdByUserId = 'other-user'; };
    await expect(bind(f, mode)).rejects.toMatchObject({ status: 404 });
    expect(f.rows(Screen)[0]).toMatchObject({ createdByUserId: 'other-user', tokenHash: null });
    expect(f.delivered).toHaveLength(0);
  });

  it.each(modes)('%s respects a pairing lock enabled after the preflight check', async mode => {
    const f = createScreenBindingFixture();
    f.bindControls.beforeMint = () => { f.rows(Screen)[0].pairingLocked = true; };
    await expect(bind(f, mode)).rejects.toMatchObject({ status: 403 });
    expect(f.rows(Screen)[0]).toMatchObject({ pairingLocked: true, tokenHash: null });
    expect(f.delivered).toHaveLength(0);
  });

  it.each(modes)('%s preserves the current screen and builds its bundle after commit', async mode => {
    const f = createScreenBindingFixture();
    f.bindControls.beforeMint = () => Object.assign(f.rows(Screen)[0], { name: 'Fresh name', enabled: false, currentPlaylistId: 'fresh-playlist', metadata: { fresh: true } });
    const result = await bind(f, mode);
    expect(f.rows(Screen)[0]).toMatchObject({ name: 'Fresh name', enabled: false, currentPlaylistId: 'fresh-playlist', metadata: { fresh: true }, createdByUserId: 'owner-1', isSample: false });
    expect(f.rows(Screen)[0].tokenHash).toHaveLength(64);
    expect(f.events.indexOf('build-config:false')).toBeGreaterThan(f.events.indexOf('commit'));
    if (mode === 'device-auth') {
      expect(result).toMatchObject({ screen: { name: 'Fresh name', enabled: false }, token: expect.any(String) });
      expect(f.delivered).toHaveLength(0);
    } else {
      expect(result).toEqual({ screenId: 'screen-1', bound: true });
      expect(f.delivered[0]).toMatchObject({ screen: { name: 'Fresh name', enabled: false } });
      expect(f.events.indexOf('stash-claim:false')).toBeGreaterThan(f.events.indexOf('commit'));
    }
  });

  it.each(modes)('failed %s commit leaves the target unpaired and releases no bundle', async mode => {
    const f = createScreenBindingFixture(); f.controls.failCommit = true;
    await expect(bind(f, mode)).rejects.toMatchObject({ status: 500 });
    expect(f.rows(Screen)[0].tokenHash).toBeNull(); expect(f.delivered).toHaveLength(0);
    expect(f.events.some(event => event.startsWith('build-config') || event.startsWith('audit'))).toBe(false);
    expect(JSON.stringify(jest.mocked(Logger.prototype.error).mock.calls)).not.toContain('synthetic-private-row-payload');
  });

  it('two same-owner bind requests produce one winner and one conflict', async () => {
    const f = createScreenBindingFixture();
    const results = await Promise.allSettled([bind(f, 'immediate'), bind(f, 'confirmed')]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find(result => result.status === 'rejected');
    expect(refused?.status === 'rejected' ? (refused.reason as unknown) : null).toMatchObject({ status: 409 });
    expect(f.delivered).toHaveLength(1);
    expect(f.events.filter(event => event === 'commit')).toHaveLength(1);
  });
});
