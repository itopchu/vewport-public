import { Logger } from '@nestjs/common';
import { OrgRole, SystemRole } from '@vewport/shared-types';
import { Screen } from '../../screens/entities/screen.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import { User } from '../../users/entities/user.entity';
import { Membership } from '../../organizations/entities/membership.entity';
import { hashToken } from '../../../common/tokens/screen-token.util';
import { createLegacyScreenPairingFixture } from './legacy-screen-pairing.fixture';

type Fixture = ReturnType<typeof createLegacyScreenPairingFixture>;
const rejectedActors: Array<[string, (f: Fixture) => void]> = [
  ['missing issuer', f => { f.rows(User).splice(0); }],
  ['deleted issuer', f => { f.rows(User)[0].deletedAt = new Date(); }],
  ['disabled issuer', f => { f.rows(User)[0].disabledAt = new Date(); }],
  ['missing membership', f => { f.rows(Membership).splice(0); }],
  ['inactive membership', f => { f.rows(Membership)[0].isActive = false; }],
  ['viewer role', f => { f.rows(Membership)[0].role = OrgRole.VIEWER; }],
  ['foreign membership', f => { f.rows(Membership)[0].organizationId = 'org-2'; }],
  ['suspended workspace', f => { f.rows(Organization)[0].suspendedAt = new Date(); }],
  ['removed workspace', f => { f.rows(Organization).splice(0, 1); }],
];
const pair = (f: Fixture) => f.controller.pair(f.request, { code: 'ABC234' });
describe('Legacy screen code pairing — actual controller/service with synthetic DB/config seams', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => { jest.restoreAllMocks(); });

  it('refuses a token installed after preflight and preserves that winning token', async () => {
    const f = createLegacyScreenPairingFixture();
    f.bindControls.beforeMint = () => { f.rows(Screen)[0].tokenHash = 'winning-device-hash'; };
    await expect(pair(f)).rejects.toMatchObject({ status: 403 });
    expect(f.rows(Screen)[0].tokenHash).toBe('winning-device-hash');
    expect(f.events).not.toContain('build-config:false');
  });

  it('refuses an ordinary issuer after the claim changes to another member', async () => {
    const f = createLegacyScreenPairingFixture();
    f.bindControls.beforeMint = () => { f.rows(Screen)[0].createdByUserId = 'other-user'; };
    await expect(pair(f)).rejects.toMatchObject({ status: 404 });
    expect(f.rows(Screen)[0]).toMatchObject({ createdByUserId: 'other-user', tokenHash: null });
  });

  it.each(rejectedActors)('refuses a %s before token persistence', async (_label, revoke) => {
    const f = createLegacyScreenPairingFixture(); f.bindControls.beforeMint = () => revoke(f);
    await expect(pair(f)).rejects.toMatchObject({ status: 403 });
    expect(f.rows(Screen)[0].tokenHash).toBeNull(); expect(f.events).not.toContain('build-config:false');
  });

  it('an OWNER membership still obeys a newly enabled screen pairing lock', async () => {
    const f = createLegacyScreenPairingFixture(); f.rows(Membership)[0].role = OrgRole.OWNER;
    f.bindControls.beforeMint = () => { f.rows(Screen)[0].pairingLocked = true; };
    await expect(pair(f)).rejects.toMatchObject({ status: 403 }); expect(f.rows(Screen)[0].tokenHash).toBeNull();
  });

  it('an inherited newly enabled org lock blocks the code', async () => {
    const f = createLegacyScreenPairingFixture(); f.rows(Screen)[0].pairingLocked = null;
    f.bindControls.beforeMint = () => { f.rows(Organization)[0].disableSelfServicePairing = true; };
    await expect(pair(f)).rejects.toMatchObject({ status: 403 });
  });

  it('the explicit-open screen override still wins over an org lock', async () => {
    const f = createLegacyScreenPairingFixture(); f.rows(Organization)[0].disableSelfServicePairing = true;
    expect((await pair(f)).success).toBe(true);
  });

  it('the current SUPER_ADMIN bypasses claim and pairing lock while retaining membership checks', async () => {
    const f = createLegacyScreenPairingFixture(); f.rows(User)[0].systemRole = SystemRole.SUPER_ADMIN;
    f.rows(Screen)[0].createdByUserId = 'other-user'; f.rows(Screen)[0].pairingLocked = true;
    expect((await pair(f)).success).toBe(true);
    expect(f.rows(Screen)[0].createdByUserId).toBe('owner-1');
  });

  it('an unclaimed screen is claimable by a currently authorized issuer', async () => {
    const f = createLegacyScreenPairingFixture(); f.rows(Screen)[0].createdByUserId = null;
    expect((await pair(f)).success).toBe(true); expect(f.rows(Screen)[0].createdByUserId).toBe('owner-1');
  });

  it('preserves fresh display/content fields, adopts the current sample and builds after commit', async () => {
    const f = createLegacyScreenPairingFixture();
    f.bindControls.beforeMint = () => Object.assign(f.rows(Screen)[0], { name: 'Fresh', enabled: false, currentPlaylistId: 'fresh-playlist', isSample: true });
    const result = await pair(f);
    expect(f.rows(Screen)[0]).toMatchObject({ name: 'Fresh', enabled: false, currentPlaylistId: 'fresh-playlist', isSample: false, createdByUserId: 'owner-1', tokenHash: hashToken(result.data.token) });
    expect(result.data.screen).toMatchObject({ name: 'Fresh', enabled: false });
    expect(f.events.indexOf('build-config:false')).toBeGreaterThan(f.events.indexOf('commit'));
    const logs = JSON.stringify(jest.mocked(Logger.prototype.log).mock.calls);
    expect(logs).not.toContain('synthetic-private-agent'); expect(logs).not.toContain('203.0.113.99'); expect(logs).not.toContain(result.data.token);
  });

  it('a failed commit releases no token bundle and logs no driver row payload', async () => {
    const f = createLegacyScreenPairingFixture(); f.controls.failCommit = true;
    await expect(pair(f)).rejects.toMatchObject({ status: 500 }); expect(f.rows(Screen)[0].tokenHash).toBeNull();
    expect(f.events).not.toContain('build-config:false');
    expect(JSON.stringify(jest.mocked(Logger.prototype.error).mock.calls)).not.toContain('synthetic-private-row-payload');
  });

  it('two valid code exchanges produce one committed winner and one refusal', async () => {
    const f = createLegacyScreenPairingFixture(); const results = await Promise.allSettled([pair(f), pair(f)]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const winner = results.find(result => result.status === 'fulfilled');
    if (!winner || winner.status !== 'fulfilled') throw new Error('Missing pairing winner');
    expect(f.rows(Screen)[0].tokenHash).toBe(hashToken(winner.value.data.token));
    expect(f.events.filter(event => event === 'commit')).toHaveLength(1);
  });

  it('holds current authority with read locks in teardown order until the mint commits', async () => {
    const f = createLegacyScreenPairingFixture(); await pair(f);
    expect(f.authorityReads).toEqual([
      { entity: 'Organization', lock: { mode: 'pessimistic_read' } },
      { entity: 'Membership', lock: { mode: 'pessimistic_read' } },
      { entity: 'User', lock: { mode: 'pessimistic_read' } },
    ]);
    expect(f.events.indexOf('org-lock:true')).toBeLessThan(f.events.indexOf('commit'));
  });
});
