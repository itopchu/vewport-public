import { OrgPlan } from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';
import { effectiveLimitsFor } from '../../organizations/organizations.service';
import { MediaContent } from '../entities/media-content.entity';
import { MediaCleanupJob } from '../entities/media-cleanup-job.entity';
import { WidgetBundleInstall } from '../entities/widget-bundle-install.entity';
import { WidgetPlugin } from '../entities/widget-plugin.entity';
import { createStorageFixture } from './widget-storage.fixture';
import { goodManifest, makeZip } from './widget-bundle.fixture';

function bundle(text: string) {
  const entries = [
    { path: 'manifest.json', data: Buffer.from(JSON.stringify(goodManifest)) },
    { path: 'index.html', data: Buffer.from('<h1>' + text + '</h1>') },
    { path: 'app.js', data: Buffer.from('window.label=' + JSON.stringify(text)) },
  ];
  const zip = makeZip(entries);
  return { entries, zip, bytes: zip.length + entries.slice(1).reduce((sum, entry) => sum + entry.data.length, 0) };
}
function install(f: ReturnType<typeof createStorageFixture>, text: string) {
  const b = bundle(text);
  return f.bundles.install('org-1', 'user-1', 'my-widget', goodManifest, b.zip, b.entries);
}
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
const physicalBytes = (f: ReturnType<typeof createStorageFixture>) => [...f.objects.values()].reduce((total, data) => total + data.length, 0);

afterEach(() => jest.useRealTimers());

describe('WidgetBundleStorageService failure and accounting boundaries', () => {
  it('switches to different keys and keeps the old generation charged until cleanup', async () => {
    const f = createStorageFixture();
    const a = await install(f, 'A');
    const oldKeys = [...f.objects.keys()];
    const before = physicalBytes(f);
    const b = await install(f, 'B');
    expect(b.id).toBe(a.id);
    expect(b.entryKey).not.toBe(a.entryKey);
    expect(f.rows(WidgetPlugin)).toHaveLength(1);
    expect(oldKeys.every((key) => f.objects.has(key))).toBe(true);
    expect(await f.usage.usedBytes('org-1')).toBe(before + bundle('B').bytes);
    expect(f.rows(MediaCleanupJob)).toHaveLength(1);
    await f.cleanup.sweep();
    expect(oldKeys.some((key) => f.objects.has(key))).toBe(false);
    expect(await f.usage.usedBytes('org-1')).toBe(bundle('B').bytes);
    expect(await f.usage.usedBytes('org-1')).toBe(physicalBytes(f));
    expect(f.objects.get(b.entryKey ?? '')?.toString()).toContain('B');
  });

  it('reuses byte-identical bundles without extra objects or quota charges', async () => {
    const f = createStorageFixture();
    const a = await install(f, 'same');
    const b = await install(f, 'same');
    expect(a.bundleContentId).toBe(b.bundleContentId);
    expect(f.rows(MediaContent)).toHaveLength(1);
    expect(f.objects.size).toBe(3);
    expect(await f.usage.usedBytes('org-1')).toBe(bundle('same').bytes);
  });

  it('keeps old content and the whole reservation when a PUT commits but its acknowledgement fails', async () => {
    jest.useFakeTimers({ now: new Date('2026-11-01T12:00:00Z') });
    const f = createStorageFixture();
    const old = await install(f, 'old');
    let failed = false;
    f.hooks.afterPut = async (key) => {
      if (!failed && key.endsWith('bundle.zip')) { failed = true; throw new Error('Lost PUT acknowledgement'); }
    };
    await expect(install(f, 'new')).rejects.toMatchObject({ status: 503 });
    expect(f.rows(WidgetPlugin)[0].bundleContentId).toBe(old.bundleContentId);
    expect(f.rows(WidgetBundleInstall)).toHaveLength(1);
    expect(await f.usage.usedBytes('org-1')).toBe(bundle('old').bytes + bundle('new').bytes);
    const pending = f.rows(WidgetBundleInstall)[0];
    expect(await f.cleanup.queueOrphan('org-1', pending.contentId)).toBe(false);
    await f.cleanup.sweep();
    expect(f.objects.get(old.entryKey ?? '')?.toString()).toContain('old');
    jest.setSystemTime(new Date(pending.expiresAt.getTime() + 1));
    await f.cleanup.sweep();
    expect(f.rows(WidgetBundleInstall)).toHaveLength(0);
    expect(await f.usage.usedBytes('org-1')).toBe(bundle('old').bytes);
    expect(physicalBytes(f)).toBe(bundle('old').bytes);
  });

  it('rolls back failed activation and only cleans the candidate generation', async () => {
    const f = createStorageFixture();
    const old = await install(f, 'old');
    let fail = true;
    f.hooks.beforeSave = (target) => {
      if (target === WidgetPlugin && fail) { fail = false; throw new Error('Fixture plugin commit failure'); }
    };
    await expect(install(f, 'new')).rejects.toMatchObject({ status: 503 });
    expect(f.rows(WidgetPlugin)[0].bundleContentId).toBe(old.bundleContentId);
    expect(f.objects.get(old.entryKey ?? '')?.toString()).toContain('old');
    await f.cleanup.sweep();
    expect(await f.usage.usedBytes('org-1')).toBe(bundle('old').bytes);
    expect(physicalBytes(f)).toBe(bundle('old').bytes);
  });

  it('reserves before I/O so concurrent widget imports cannot both spend the same remaining quota', async () => {
    const f = createStorageFixture();
    const org = f.rows(Organization)[0];
    const limit = effectiveLimitsFor(org).maxStorage * 1024 * 1024;
    const occupied = Object.assign(new MediaContent(), {
      id: 'occupied', organizationId: 'org-1', fileSize: limit - bundle('A').bytes,
      widgetBundleKeys: [], widgetBundleBytesKnown: true,
    });
    f.rows(MediaContent).push(occupied); // Synthetic pre-existing quota balance; no large buffer is allocated.
    const results = await Promise.allSettled([install(f, 'A'), install(f, 'B')]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const denied = results.find((result) => result.status === 'rejected');
    expect(denied?.status === 'rejected' ? denied.reason : null).toMatchObject({ status: 403 });
    expect(await f.usage.usedBytes('org-1')).toBe(limit);
    expect(f.objects.size).toBe(3);
  });

  it('bounds pending attempts even when failed imports cannot yet be cleaned', async () => {
    const f = createStorageFixture();
    f.settings.WIDGET_BUNDLE_MAX_PENDING_INSTALLS = 1;
    f.failures.put.add('*');
    await expect(install(f, 'A')).rejects.toMatchObject({ status: 503 });
    await expect(install(f, 'B')).rejects.toMatchObject({ status: 429 });
    expect(f.rows(WidgetBundleInstall)).toHaveLength(1);
    expect(f.rows(MediaContent)).toHaveLength(1);
  });

  it('does not reactivate a plugin disabled while replacement is uploading', async () => {
    const f = createStorageFixture();
    const old = await install(f, 'old');
    const started = gate(); const release = gate();
    let paused = false;
    f.hooks.beforePut = async () => {
      if (!paused) { paused = true; started.resolve(); await release.promise; }
    };
    const replacing = install(f, 'new');
    await started.promise;
    const disabling = f.bundles.update('org-1', old.id, { status: 'disabled' });
    release.resolve();
    await disabling;
    await expect(replacing).rejects.toMatchObject({ status: 409 });
    expect(f.rows(WidgetPlugin)[0]).toMatchObject({ status: 'disabled', bundleContentId: old.bundleContentId });
  });

  it('lets deletion win over a replacement waiting to activate', async () => {
    const f = createStorageFixture();
    const old = await install(f, 'old');
    const started = gate(); const release = gate();
    let paused = false;
    f.hooks.beforePut = async () => {
      if (!paused) { paused = true; started.resolve(); await release.promise; }
    };
    const replacing = install(f, 'new');
    await started.promise;
    const removing = f.bundles.remove('org-1', old.id);
    release.resolve();
    await removing;
    await expect(replacing).rejects.toMatchObject({ status: 409 });
    expect(f.rows(WidgetPlugin)).toHaveLength(0);
    await f.cleanup.sweep();
    expect(f.objects.size).toBe(0);
  });

  it('invalidates matching tickets that were admitted before a later-created plugin existed', async () => {
    const f = createStorageFixture();
    const current = await install(f, 'current');
    f.rows(WidgetBundleInstall).push(Object.assign(new WidgetBundleInstall(), {
      id: 'older-ticket', organizationId: 'org-1', contentId: current.bundleContentId,
      slug: current.slug, version: current.version, pluginId: null, expectedRevision: null,
      cancelled: false, expiresAt: new Date(Date.now() + 60_000),
    }));
    await f.bundles.remove('org-1', current.id);
    expect(f.rows(WidgetBundleInstall)[0].cancelled).toBe(true);
    expect(f.rows(MediaContent)).toHaveLength(1); // The lease still fences potentially late PUTs.
  });

  it('rejects activation when the lease expires during storage work', async () => {
    jest.useFakeTimers({ now: new Date('2026-11-01T12:00:00Z') });
    const f = createStorageFixture();
    f.hooks.afterPut = async (key) => {
      if (key.endsWith('/app.js')) jest.setSystemTime(new Date(Date.now() + 1_800_001));
    };
    await expect(install(f, 'expired')).rejects.toMatchObject({ status: 409 });
    expect(f.rows(WidgetPlugin)).toHaveLength(0);
  });

  it('does not retire foreign-organization content', async () => {
    const f = createStorageFixture();
    const current = await install(f, 'current');
    expect(await f.cleanup.queueOrphan('org-2', current.bundleContentId ?? '')).toBe(false);
    expect(f.rows(MediaCleanupJob)).toHaveLength(0);
    expect(f.objects.size).toBe(3);
  });

  it('uses effective plan capacity rather than the stale organization limits snapshot', async () => {
    const f = createStorageFixture();
    const org = f.rows(Organization)[0];
    org.plan = OrgPlan.CUSTOM; org.screenAddonQuantity = 0;
    org.limits = { maxStorage: Number.MAX_SAFE_INTEGER } as Organization['limits'];
    await expect(install(f, 'blocked')).rejects.toMatchObject({ status: 403 });
    expect(f.objects.size).toBe(0);
  });
});
