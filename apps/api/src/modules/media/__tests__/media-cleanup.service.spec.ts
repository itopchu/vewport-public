import { MediaCleanupService } from '../services/media-cleanup.service';
import { MediaCleanupJob } from '../entities/media-cleanup-job.entity';
import { MediaContent } from '../entities/media-content.entity';
import { WidgetPlugin } from '../entities/widget-plugin.entity';
import { WidgetBundleInstall } from '../entities/widget-bundle-install.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import { createStorageFixture } from './widget-storage.fixture';

type Fixture = ReturnType<typeof createStorageFixture>;
const NOW = new Date('2026-11-01T12:00:00Z');

function job(f: Fixture, partial: Partial<MediaCleanupJob> = {}): MediaCleanupJob {
  const row = Object.assign(new MediaCleanupJob(), {
    id: 'job-1', organizationId: 'org-1', sourceKind: 'legacy-widget', sourceId: 'plugin-old',
    objectKeys: ['org/org-1/widget-plugins/old/index.html'], chargedBytes: 3,
    inventoryBytes: 0, expectedRevision: null, attempts: 0, nextAttemptAt: new Date(), createdAt: new Date(),
  }, partial);
  f.rows(MediaCleanupJob).push(row);
  return row;
}
function restarted(f: Fixture) { return new MediaCleanupService(f.db, f.storage, f.cdn, f.config, f.sweeps); }
function legacy(f: Fixture, keys: string[]): WidgetPlugin {
  const row = Object.assign(new WidgetPlugin(), {
    id: 'legacy-1', organizationId: 'org-1', bundleContentId: null, legacyStoredBytes: null,
    revision: 1, objectKeys: keys, name: 'Legacy widget',
  });
  f.rows(WidgetPlugin).push(row);
  job(f, { sourceKind: 'widget-inventory', sourceId: row.id, chargedBytes: 0, expectedRevision: 1, objectKeys: [...keys] });
  return row;
}

beforeEach(() => jest.useFakeTimers({ now: NOW }));
afterEach(() => jest.useRealTimers());

describe('MediaCleanupService durable work', () => {
  it.each(['pending-upload', 'upload-adoption'] as const)('quarantines unresolved %s debt across worker recreation and confirmed object absence', async sourceKind => {
    const f = createStorageFixture();
    job(f, { sourceKind, sourceId: 'pending-entry', chargedBytes: 31612 });
    expect(await f.cleanup.sweep()).toBe(0);
    expect(await restarted(f).sweep()).toBe(0);
    expect(f.rows(MediaCleanupJob)).toHaveLength(1);
    expect(await f.usage.usedBytes('org-1')).toBe(31612);
    expect(f.objects.size).toBe(0);
  });
  it('keeps a failed deletion and its quota charge across worker recreation', async () => {
    const f = createStorageFixture();
    const pending = job(f);
    f.objects.set(pending.objectKeys[0], Buffer.from('abc'));
    f.failures.delete.add('*');
    expect(await f.cleanup.sweep()).toBe(0);
    expect(f.rows(MediaCleanupJob)[0]).toMatchObject({ attempts: 1, chargedBytes: 3, objectKeys: pending.objectKeys });
    expect(await f.usage.usedBytes('org-1')).toBe(3);
    f.failures.delete.clear();
    jest.setSystemTime(new Date(NOW.getTime() + 60_001));
    expect(await restarted(f).sweep()).toBe(1);
    expect(f.rows(MediaCleanupJob)).toHaveLength(0);
    expect(f.objects.size).toBe(0);
    expect(await f.usage.usedBytes('org-1')).toBe(0);
  });

  it('does not acknowledge a failed CDN purge even after origin deletion succeeded', async () => {
    const f = createStorageFixture();
    const pending = job(f);
    f.objects.set(pending.objectKeys[0], Buffer.from('abc'));
    f.failures.purge.add('*');
    await f.cleanup.sweep();
    expect(f.objects.size).toBe(0);
    expect(f.rows(MediaCleanupJob)[0].objectKeys).toEqual(pending.objectKeys);
    expect(await f.usage.usedBytes('org-1')).toBe(3);
    f.failures.purge.clear();
    jest.setSystemTime(new Date(NOW.getTime() + 60_001));
    await restarted(f).sweep();
    expect(f.rows(MediaCleanupJob)).toHaveLength(0);
  });

  it('checkpoints a bounded key batch and retains the charge until every key is done', async () => {
    const f = createStorageFixture(); f.settings.MEDIA_CLEANUP_KEYS_PER_SWEEP = 1;
    job(f, { objectKeys: ['a', 'b', 'c'] });
    for (const key of ['a', 'b', 'c']) f.objects.set(key, Buffer.from('x'));
    await f.cleanup.sweep();
    expect(f.objects.size).toBe(2);
    expect(f.rows(MediaCleanupJob)[0].objectKeys).toEqual(['b', 'c']);
    expect(await f.usage.usedBytes('org-1')).toBe(3);
    await restarted(f).sweep(); await restarted(f).sweep();
    expect(f.objects.size).toBe(0);
    expect(await f.usage.usedBytes('org-1')).toBe(0);
  });

  it('rolls back outbox insertion if the protected blob cannot be retired', async () => {
    const f = createStorageFixture();
    f.rows(MediaContent).push(Object.assign(new MediaContent(), {
      id: 'blob-1', organizationId: 'org-1', fileSize: 3, storageKey: 'raw-key', widgetBundleKeys: ['raw-key'],
      widgetBundleBytesKnown: true, lastReferencedAt: NOW, renditions: [], optimizedVariants: null,
    }));
    f.objects.set('raw-key', Buffer.from('abc'));
    f.hooks.beforeContentDelete = () => { throw new Error('Fixture FK race'); };
    await expect(f.cleanup.queueOrphan('org-1', 'blob-1')).rejects.toThrow('FK race');
    expect(f.rows(MediaContent)).toHaveLength(1);
    expect(f.rows(MediaCleanupJob)).toHaveLength(0);
    expect(f.objects.get('raw-key')?.toString()).toBe('abc');
  });

  it('protects both active plugin references and persisted install references', async () => {
    const f = createStorageFixture();
    f.rows(MediaContent).push(Object.assign(new MediaContent(), {
      id: 'blob-1', organizationId: 'org-1', fileSize: 3, storageKey: 'raw-key', widgetBundleKeys: ['raw-key'],
      widgetBundleBytesKnown: true, lastReferencedAt: NOW,
    }));
    f.rows(WidgetPlugin).push(Object.assign(new WidgetPlugin(), { id: 'p', organizationId: 'org-1', bundleContentId: 'blob-1' }));
    expect(await f.cleanup.queueOrphan('org-1', 'blob-1')).toBe(false);
    f.rows(WidgetPlugin).splice(0);
    f.rows(WidgetBundleInstall).push(Object.assign(new WidgetBundleInstall(), {
      id: 'i', organizationId: 'org-1', contentId: 'blob-1', expiresAt: new Date(Date.now() + 60_000),
    }));
    expect(await f.cleanup.queueOrphan('org-1', 'blob-1')).toBe(false);
    expect(f.rows(MediaContent)).toHaveLength(1);
    expect(f.rows(MediaCleanupJob)).toHaveLength(0);
  });

  it('can finish cleanup after the source organization is no longer present', async () => {
    const f = createStorageFixture(); const pending = job(f);
    f.objects.set(pending.objectKeys[0], Buffer.from('abc'));
    f.rows(Organization).splice(0);
    await restarted(f).sweep();
    expect(f.rows(MediaCleanupJob)).toHaveLength(0);
    expect(f.objects.size).toBe(0);
  });
});

describe('legacy widget inventory', () => {
  it('counts each physical key once even when an old install recorded duplicate paths', async () => {
    const f = createStorageFixture(); legacy(f, ['same-object', 'same-object']);
    f.objects.set('same-object', Buffer.from('abc'));
    await f.cleanup.sweep();
    expect(await f.usage.usedBytes('org-1')).toBe(3);
  });
  it('retains unknown usage across partial HEAD batches, errors and worker recreation', async () => {
    const f = createStorageFixture(); f.settings.MEDIA_CLEANUP_KEYS_PER_SWEEP = 1;
    const row = legacy(f, ['first', 'second']);
    f.objects.set('first', Buffer.from('aa')); f.objects.set('second', Buffer.from('bbb'));
    await expect(f.usage.usedBytes('org-1')).rejects.toMatchObject({ status: 503 });
    await f.cleanup.sweep();
    expect(f.rows(MediaCleanupJob)[0]).toMatchObject({ inventoryBytes: 2, objectKeys: ['second'] });
    expect(f.rows(WidgetPlugin)[0].legacyStoredBytes).toBeNull();
    f.failures.head.add('second');
    await restarted(f).sweep();
    expect(f.rows(WidgetPlugin)[0].legacyStoredBytes).toBeNull();
    await expect(f.usage.usedBytes('org-1')).rejects.toMatchObject({ status: 503 });
    f.failures.head.clear(); jest.setSystemTime(new Date(NOW.getTime() + 60_001));
    await restarted(f).sweep();
    expect(f.rows(WidgetPlugin).find((value) => value.id === row.id)?.legacyStoredBytes).toBe(5);
    expect(await f.usage.usedBytes('org-1')).toBe(5);
  });

  it('restarts a partial inventory if the plugin revision changes', async () => {
    const f = createStorageFixture(); f.settings.MEDIA_CLEANUP_KEYS_PER_SWEEP = 1;
    legacy(f, ['first', 'second']);
    f.objects.set('first', Buffer.from('aa')); f.objects.set('second', Buffer.from('bbb'));
    await f.cleanup.sweep();
    const row = f.rows(WidgetPlugin)[0]; row.revision++; row.name = 'Renamed';
    await f.cleanup.sweep();
    expect(f.rows(MediaCleanupJob)[0].inventoryBytes).toBe(2);
    expect(row.legacyStoredBytes).toBeNull();
    await f.cleanup.sweep();
    expect(await f.usage.usedBytes('org-1')).toBe(5);
  });

  it('counts a confirmed missing object as zero without treating an I/O error as absence', async () => {
    const f = createStorageFixture(); legacy(f, ['present', 'confirmed-missing']);
    f.objects.set('present', Buffer.from('abc'));
    await f.cleanup.sweep();
    expect(await f.usage.usedBytes('org-1')).toBe(3);
    expect(f.events.some((value) => value.startsWith('object-delete:'))).toBe(false);
  });
});
