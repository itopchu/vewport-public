import { MediaAssetStatus, OrgRole } from '@vewport/shared-types';
import { AccountDeletionService } from '../account-deletion.service';
import { User } from '../entities/user.entity';
import { Membership } from '../../organizations/entities/membership.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import type { AuthService } from '../../auth/auth.service';
import type { PasswordHistoryService } from '../password-history.service';
import { MediaCleanupJob } from '../../media/entities/media-cleanup-job.entity';
import { WidgetBundleInstall } from '../../media/entities/widget-bundle-install.entity';
import { WidgetPlugin } from '../../media/entities/widget-plugin.entity';
import { MediaContent } from '../../media/entities/media-content.entity';
import { MediaAsset } from '../../media/entities/media-asset.entity';
import { createStorageFixture } from '../../media/__tests__/widget-storage.fixture';
import { goodManifest, makeZip } from '../../media/__tests__/widget-bundle.fixture';

function setup() {
  const f = createStorageFixture();
  f.rows(User).push(Object.assign(new User(), { id: 'user-1', email: 'fixture@example.test' }));
  f.rows(Membership).push(Object.assign(new Membership(), {
    id: 'membership-1', organizationId: 'org-1', userId: 'user-1', role: OrgRole.OWNER, isActive: true,
  }));
  const revokeAllForUser = jest.fn(async () => undefined);
  const auth = { revokeAllForUser } as unknown as AuthService;
  const history = { purgeForUser: async () => undefined } as unknown as PasswordHistoryService;
  const service = new AccountDeletionService(f.db, f.repo(Membership), auth, history);
  const entries = [
    { path: 'manifest.json', data: Buffer.from(JSON.stringify(goodManifest)) },
    { path: 'index.html', data: Buffer.from('<h1>fixture</h1>') },
  ];
  const zip = makeZip(entries);
  const install = (orgId: string) => f.bundles.install(orgId, 'user-1', 'my-widget', goodManifest, zip, entries);
  return { ...f, service, revokeAllForUser, install };
}

afterEach(() => jest.useRealTimers());

describe('AccountDeletionService storage retirement', () => {
  it('preserves pending writer keys and holds after source/org cascade, independently of another tenant', async () => {
    const f = setup();
    for (const organizationId of ['org-1', 'org-2']) {
      f.rows(MediaAsset).push(Object.assign(new MediaAsset(), {
        id: organizationId + '-pending', organizationId, status: MediaAssetStatus.PENDING_UPLOAD,
        contentId: null, storageKey: organizationId + '/raw', fileSize: 31612, isSample: false,
      }));
    }
    f.objects.set('org-1/raw', Buffer.alloc(31612));
    await f.service.deleteAccount('user-1');
    expect(f.rows(MediaAsset).map(row => row.organizationId)).toEqual(['org-2']);
    expect(f.rows(MediaCleanupJob)).toEqual([expect.objectContaining({
      organizationId: 'org-1', sourceKind: 'pending-upload', sourceId: 'org-1-pending',
      objectKeys: ['org-1/raw'], chargedBytes: 31612,
    })]);
    expect(await f.usage.usedBytes('org-1')).toBe(31612);
    expect(await f.usage.usedBytes('org-2')).toBe(31612);
    await f.cleanup.sweep();
    expect(f.objects.has('org-1/raw')).toBe(true);
    expect(f.rows(MediaCleanupJob)).toHaveLength(1);
  });

  it.each([0, -1, Number.NaN])('refuses uncertain pending size %s before account/org deletion', async fileSize => {
    const f = setup();
    f.rows(MediaAsset).push(Object.assign(new MediaAsset(), {
      id: 'pending', organizationId: 'org-1', status: MediaAssetStatus.PENDING_UPLOAD,
      contentId: null, storageKey: 'org-1/raw', fileSize, isSample: false,
    }));
    await expect(f.service.deleteAccount('user-1')).rejects.toMatchObject({ status: 503 });
    expect(f.rows(Organization).some(row => row.id === 'org-1')).toBe(true);
    expect(f.rows(MediaAsset)).toHaveLength(1);
    expect(f.rows(MediaCleanupJob)).toHaveLength(0);
    expect(f.rows(User)[0].email).toBe('fixture@example.test');
    expect(f.revokeAllForUser).not.toHaveBeenCalled();
  });

  it('rolls back pending journal failures before deleting any account metadata', async () => {
    const f = setup();
    f.rows(MediaAsset).push(Object.assign(new MediaAsset(), {
      id: 'pending', organizationId: 'org-1', status: MediaAssetStatus.PENDING_UPLOAD,
      contentId: null, storageKey: 'org-1/raw', fileSize: 31612, isSample: false,
    }));
    f.hooks.beforeSave = target => { if (target === MediaCleanupJob) throw new Error('Fixture failed journal'); };
    await expect(f.service.deleteAccount('user-1')).rejects.toMatchObject({ status: 503 });
    expect(f.rows(MediaAsset)).toHaveLength(1);
    expect(f.rows(MediaCleanupJob)).toHaveLength(0);
    expect(f.rows(Organization).some(row => row.id === 'org-1')).toBe(true);
    expect(f.revokeAllForUser).not.toHaveBeenCalled();
  });

  it('enqueues known bundle ownership before the organization cascade and leaves the other tenant intact', async () => {
    const f = setup();
    await f.install('org-1');
    const other = await f.install('org-2');
    await expect(f.service.deleteAccount('user-1')).resolves.toMatchObject({ deletedOrganizations: 1 });
    expect(f.rows(Organization).some((org) => org.id === 'org-1')).toBe(false);
    expect(f.rows(WidgetPlugin).map((row) => row.id)).toEqual([other.id]);
    expect(f.rows(MediaCleanupJob)).toHaveLength(1);
    expect(f.rows(MediaCleanupJob)[0].organizationId).toBe('org-1');
    expect(f.rows(User)[0].email).toBe('deleted+user-1@deleted.vewport.invalid');
    await f.cleanup.sweep();
    expect([...f.objects.keys()].every((key) => key.startsWith('org/org-2/'))).toBe(true);
    expect(f.rows(MediaContent)).toHaveLength(1);
    expect(f.revokeAllForUser).toHaveBeenCalledWith('user-1', 'account-deletion');
  });

  it('rolls back account/org deletion if its durable cleanup plan cannot be recorded', async () => {
    const f = setup(); await f.install('org-1');
    f.hooks.beforeSave = (target) => { if (target === MediaCleanupJob) throw new Error('Fixture outbox unavailable'); };
    await expect(f.service.deleteAccount('user-1')).rejects.toMatchObject({ status: 503 });
    expect(f.rows(Organization).some((org) => org.id === 'org-1')).toBe(true);
    expect(f.rows(WidgetPlugin)).toHaveLength(1);
    expect(f.rows(User)[0].email).toBe('fixture@example.test');
    expect(f.revokeAllForUser).not.toHaveBeenCalled();
  });

  it('rejects deletion when an inactive member reactivates before the membership fence is acquired', async () => {
    const f = setup();
    f.rows(Membership).push(Object.assign(new Membership(), {
      id: 'membership-invitee', organizationId: 'org-1', userId: 'user-2', role: OrgRole.VIEWER, isActive: false,
    }));
    f.hooks.beforeLockedRead = (target) => {
      if (target === Membership) f.rows(Membership).find((row) => row.userId === 'user-2')!.isActive = true;
    };
    await expect(f.service.deleteAccount('user-1')).rejects.toMatchObject({ status: 409 });
    expect(f.events).toContain('lock:Membership');
    expect(f.rows(Organization).some((org) => org.id === 'org-1')).toBe(true);
    expect(f.rows(MediaCleanupJob)).toHaveLength(0);
    expect(f.revokeAllForUser).not.toHaveBeenCalled();
  });

  it('defers cleanup until a failed PUT lease has elapsed even when the account is removed', async () => {
    jest.useFakeTimers({ now: new Date('2026-11-01T12:00:00Z') });
    const f = setup();
    f.hooks.afterPut = async () => { throw new Error('Fixture lost PUT acknowledgement'); };
    await expect(f.install('org-1')).rejects.toMatchObject({ status: 503 });
    const expiry = f.rows(WidgetBundleInstall)[0].expiresAt.getTime();
    await f.service.deleteAccount('user-1');
    expect(f.rows(WidgetBundleInstall)).toHaveLength(0);
    expect(f.rows(MediaCleanupJob)[0].nextAttemptAt.getTime()).toBe(expiry);
    await f.cleanup.sweep();
    expect(f.objects.size).toBe(1);
    jest.setSystemTime(new Date(expiry + 1));
    await f.cleanup.sweep();
    expect(f.objects.size).toBe(0);
  });
});
