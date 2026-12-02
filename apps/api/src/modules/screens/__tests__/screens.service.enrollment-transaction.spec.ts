import { ForbiddenException, Logger } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { OrgRole } from '@vewport/shared-types';
import { User } from '../../users/entities/user.entity';
import { Membership } from '../../organizations/entities/membership.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import { SiteEntity } from '../../sites/entities/site.entity';
import { hashToken } from '../../../common/tokens/screen-token.util';
import { Screen } from '../entities/screen.entity';
import { createScreenEnrollmentFixture } from './screen-enrollment.fixture';

const dto = { name: 'Enrolled screen' }, meta = { ip: null, userAgent: null };
const enroll = (f: ReturnType<typeof createScreenEnrollmentFixture>, source: 'enrollment' | 'device_auth' = 'enrollment') =>
  f.service.enrollScreen('org-1', 'owner-1', dto, meta, source);
describe('Atomic enrollment record/site/token — synthetic DB/savepoint/IO adapters', () => {
  beforeEach(() => { jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined); });
  afterEach(() => { jest.restoreAllMocks(); });

  it.each(['enrollment', 'device_auth'] as const)('%s creates site/screen/token in one commit without issuing a code', async source => {
    const f = createScreenEnrollmentFixture(); const result = await enroll(f, source);
    expect(f.rows(Screen)).toHaveLength(1); expect(f.rows(SiteEntity)).toHaveLength(1);
    expect(f.rows(Screen)[0]).toMatchObject({ organizationId: 'org-1', siteId: f.rows(SiteEntity)[0].id,
      createdByUserId: 'owner-1', tokenHash: hashToken(result.token), isSample: false });
    expect(f.events.filter(event => event === 'commit')).toHaveLength(1);
    expect(f.events.some(event => event.startsWith('issue-code'))).toBe(false);
    expect(f.events.indexOf('build-config:false')).toBeGreaterThan(f.events.indexOf('commit'));
    expect(f.events.indexOf('audit:false')).toBeGreaterThan(f.events.indexOf('commit'));
  });

  it('quota refusal creates no default site or screen and issues no code', async () => {
    const f = createScreenEnrollmentFixture();
    Object.assign(f.quota, { assertCanPairWithinQuota: async () => { throw new ForbiddenException('Synthetic paired-display quota reached'); } });
    await expect(enroll(f)).rejects.toMatchObject({ status: 403 });
    expect(f.rows(Screen)).toHaveLength(0); expect(f.rows(SiteEntity)).toHaveLength(0);
    expect(f.events.some(event => /^(issue-code|audit|build-config)/.test(event))).toBe(false);
  });

  it('a token-row save failure rolls back the new draft and default-site fallback', async () => {
    const f = createScreenEnrollmentFixture();
    f.hooks.beforeSave = (target, row) => { if (target === Screen && row.tokenHash) throw new Error('synthetic token write failure'); };
    await expect(enroll(f)).rejects.toMatchObject({ status: 500 });
    expect(f.rows(Screen)).toHaveLength(0); expect(f.rows(SiteEntity)).toHaveLength(0);
    expect(f.events.some(event => /^(issue-code|audit|build-config)/.test(event))).toBe(false);
  });

  it('failed outer commit leaves no screen/site/token and no bundle effects', async () => {
    const f = createScreenEnrollmentFixture(); f.controls.failCommit = true;
    await expect(enroll(f)).rejects.toMatchObject({ status: 500 });
    expect(f.rows(Screen)).toHaveLength(0); expect(f.rows(SiteEntity)).toHaveLength(0);
    expect(f.events.some(event => /^(issue-code|audit|build-config)/.test(event))).toBe(false);
  });

  it('a removed/disabled enrollment issuer cannot create rows', async () => {
    for (const mode of ['removed', 'disabled'] as const) {
      const f = createScreenEnrollmentFixture();
      f.bindControls.beforeMint = () => { if (mode === 'removed') f.rows(Membership)[0].isActive = false; else f.rows(User)[0].disabledAt = new Date(); };
      await expect(enroll(f)).rejects.toMatchObject({ status: 403 });
      expect(f.rows(Screen)).toHaveLength(0); expect(f.rows(SiteEntity)).toHaveLength(0);
    }
  });

  it('enrollment requires a current OWNER/ADMIN; device-auth provisioning permits EDITOR', async () => {
    const f = createScreenEnrollmentFixture(); f.rows(Membership)[0].role = OrgRole.EDITOR;
    await expect(enroll(f)).rejects.toMatchObject({ status: 403 });
    expect((await enroll(f, 'device_auth')).token).toEqual(expect.any(String));
  });

  it('enrollment retains its pairing-lock exception; device-auth uses the current held org policy', async () => {
    const blocked = createScreenEnrollmentFixture(); blocked.rows(Organization)[0].disableSelfServicePairing = true;
    await expect(enroll(blocked, 'device_auth')).rejects.toMatchObject({ status: 403 }); expect(blocked.rows(Screen)).toHaveLength(0);
    const permitted = createScreenEnrollmentFixture(); permitted.rows(Organization)[0].disableSelfServicePairing = true;
    expect((await enroll(permitted)).token).toEqual(expect.any(String));
  });

  it('a foreign explicit site refuses before any screen or fallback is created', async () => {
    const f = createScreenEnrollmentFixture();
    f.rows(SiteEntity).push(Object.assign(new SiteEntity(), { id: 'foreign-site', organizationId: 'org-2', isDefault: true }));
    await expect(f.service.enrollScreen('org-1', 'owner-1', { ...dto, siteId: 'foreign-site' }, meta)).rejects.toMatchObject({ status: 400 });
    expect(f.rows(Screen)).toHaveLength(0); expect(f.rows(SiteEntity)).toHaveLength(1);
  });

  it('slug collision uses the existing savepoint retry within the same outer commit', async () => {
    const f = createScreenEnrollmentFixture(); let remaining = 1;
    f.hooks.beforeSave = (target, row) => { if (target === Screen && !row.tokenHash && remaining-- > 0) throw new QueryFailedError('synthetic', [], new Error('duplicate slug')); };
    await enroll(f); expect(f.events.filter(event => event === 'savepoint')).toHaveLength(2);
    expect(f.events.filter(event => event === 'commit')).toHaveLength(1); expect(f.rows(Screen)).toHaveLength(1);
  });

  it('supplied-manager creation refuses inactive managers before site/record IO', async () => {
    const f = createScreenEnrollmentFixture();
    await expect(f.service.create('org-1', dto, 'owner-1', undefined, f.manager)).rejects.toMatchObject({ status: 500 });
    expect(f.rows(Screen)).toHaveLength(0); expect(f.rows(SiteEntity)).toHaveLength(0);
  });
});
