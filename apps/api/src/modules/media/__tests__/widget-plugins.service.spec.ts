import { BadRequestException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { WidgetPluginsService } from '../services/widget-plugins.service';
import { WidgetPlugin } from '../entities/widget-plugin.entity';
import { MediaContent } from '../entities/media-content.entity';
import type { MediaUrlSigner } from '../services/media-url-signer.service';
import { makeZip, goodManifest } from './widget-bundle.fixture';
import { createStorageFixture } from './widget-storage.fixture';
import { WidgetBundlePreparationService } from '../services/widget-bundle-preparation.service';
import { WidgetPluginsChangedSignalService } from '../../../common/signals/widget-plugins-changed-signal.service';

const ORG = 'org-1';
const OTHER_ORG = 'org-2';
const USER = 'user-1';
function goodBundle(): Express.Multer.File {
  const zip = makeZip([
    { path: 'manifest.json', data: Buffer.from(JSON.stringify(goodManifest)) },
    { path: 'index.html', data: Buffer.from('<html>hi</html>') },
    { path: 'app.js', data: Buffer.from('console.log(1)') },
  ]);
  return { buffer: zip, size: zip.length } as Express.Multer.File;
}
function setup() {
  const fixture = createStorageFixture();
  const signer = { signWidgetRuntimeKey: (key: string) => 'https://cdn.invalid/m/fixture/' + key } as unknown as MediaUrlSigner;
  const values: Record<string, number> = {
    WIDGET_BUNDLE_PREPARE_CONCURRENCY: 2, WIDGET_BUNDLE_PREPARE_TIMEOUT_MS: 5000,
    WIDGET_BUNDLE_MAX_ENTRY_BYTES: 512 * 1024, WIDGET_BUNDLE_MAX_PREPARED_BYTES: 15 * 1024 * 1024,
    WIDGET_BUNDLE_MAX_PREPARE_REFERENCES: 1000,
  };
  const config = { get: (key: string) => values[key] } as unknown as ConstructorParameters<typeof WidgetBundlePreparationService>[0];
  const changes = new WidgetPluginsChangedSignalService();
  const notify = jest.spyOn(changes, 'notifyChanged');
  return { ...fixture, changes, notify, service: new WidgetPluginsService(fixture.repo(WidgetPlugin), fixture.bundles, signer, new WidgetBundlePreparationService(config), changes) };
}

describe('WidgetPluginsService', () => {
  it('notifies after each committed install, status change and removal', async () => {
    const f = setup();
    const observed: string[] = [];
    f.changes.subscribe(orgId => {
      expect(f.manager.queryRunner?.isTransactionActive).toBe(false);
      expect(f.events.at(-1)).toBe('commit');
      expect(orgId).toBe(ORG);
      observed.push(f.rows(WidgetPlugin)[0]?.status ?? 'removed');
    });
    const installed = await f.service.install(ORG, USER, goodBundle());
    await f.service.update(ORG, installed.id, { status: 'disabled' });
    await f.service.remove(ORG, installed.id);
    expect(observed).toEqual(['active', 'disabled', 'removed']);
    expect(f.notify.mock.calls).toEqual([[ORG], [ORG], [ORG]]);
  });

  it('never notifies for failed preparation or rolled-back storage writes', async () => {
    const f = setup();
    const original = await f.service.install(ORG, USER, goodBundle());
    f.notify.mockClear();
    await expect(f.service.install(ORG, USER, { buffer: Buffer.from('invalid'), size: 7 } as Express.Multer.File)).rejects.toBeInstanceOf(BadRequestException);
    f.hooks.beforeSave = target => { if (target === WidgetPlugin) throw new Error('Synthetic write failure'); };
    await expect(f.service.update(ORG, original.id, { status: 'disabled' })).rejects.toMatchObject({ status: 503 });
    expect(f.rows(WidgetPlugin)[0].status).toBe('active');
    expect(f.notify).not.toHaveBeenCalled();
  });

  it('preserves committed success if notification delivery throws', async () => {
    const f = setup();
    f.notify.mockImplementation(() => { throw new Error('Synthetic notification failure'); });
    const installed = await f.service.install(ORG, USER, goodBundle());
    expect(installed.status).toBe('active');
    expect((await f.service.update(ORG, installed.id, { status: 'disabled' })).status).toBe('disabled');
    await expect(f.service.remove(ORG, installed.id)).resolves.toBeUndefined();
    expect(f.rows(WidgetPlugin)).toHaveLength(0);
  });

  it('preserves legacy bytes but withholds executable URLs until an owner reimports', async () => {
    const f = setup();
    const upload = goodBundle();
    const dto = await f.service.install(ORG, USER, upload);
    const row = f.rows(WidgetPlugin)[0];
    row.entryKey = 'org/' + ORG + '/widget-plugins/' + row.bundleContentId + '/assets/index.html';
    const bytes = await f.usage.usedBytes(ORG);
    const keys = [...f.objects.keys()];
    expect(await f.service.list(ORG)).toMatchObject([{ id: dto.id, bundleUrl: '', deliveryProfile: 'reinstall-required' }]);
    expect(await f.service.listForPlayer(ORG)).toMatchObject([{ id: dto.id, entryUrl: '', deliveryProfile: 'reinstall-required' }]);
    expect([...f.objects.keys()]).toEqual(keys);
    expect(await f.usage.usedBytes(ORG)).toBe(bytes);
    const reimported = await f.service.install(ORG, USER, upload);
    expect(reimported).toMatchObject({ id: dto.id, deliveryProfile: 'isolated-v1' });
    expect(reimported.bundleUrl).toContain('/runtime/isolated-v1.html');
  });

  it('requires the exact organization/content runtime key and keeps customer runtime-like paths under assets', async () => {
    const f = setup();
    const upload = goodBundle();
    const dto = await f.service.install(ORG, USER, upload);
    const row = f.rows(WidgetPlugin)[0];
    row.entryKey = row.entryKey!.replace('org/' + ORG + '/', 'org/' + OTHER_ORG + '/');
    expect(await f.service.listForPlayer(ORG)).toMatchObject([{ id: dto.id, entryUrl: '', deliveryProfile: 'reinstall-required' }]);
    const zip = makeZip([
      { path: 'manifest.json', data: Buffer.from(JSON.stringify({ ...goodManifest, entry: 'runtime/isolated-v1.html' })) },
      { path: 'runtime/isolated-v1.html', data: Buffer.from('<p>customer</p>') },
    ]);
    const next = await f.service.install(ORG, USER, { buffer: zip, size: zip.length } as Express.Multer.File);
    expect(next.deliveryProfile).toBe('isolated-v1');
    expect([...f.objects.keys()].some(key => key.endsWith('/assets/runtime/isolated-v1.html'))).toBe(true);
  });

  it('installs a valid bundle and accounts for the ZIP plus expanded assets', async () => {
    const f = setup();
    const dto = await f.service.install(ORG, USER, goodBundle());
    expect(dto).toMatchObject({ slug: 'my-widget', status: 'active', mode: 'sandboxed' });
    expect(dto.bundleUrl).toContain('/m/fixture/');
    expect(dto.bundleUrl).toContain('/runtime/isolated-v1.html');
    expect(dto.deliveryProfile).toBe('isolated-v1');
    const keys = [...f.objects.keys()];
    expect(keys.some((key) => key.endsWith('/index.html'))).toBe(true);
    expect(keys.some((key) => key.endsWith('/app.js'))).toBe(true);
    expect(keys.some((key) => key.endsWith('/manifest.json'))).toBe(false);
    expect(keys.some((key) => key.endsWith('/bundle.zip'))).toBe(true);
    expect(f.rows(WidgetPlugin)).toHaveLength(1);
    expect(f.rows(MediaContent)).toHaveLength(1);
    expect(await f.usage.usedBytes(ORG)).toBe([...f.objects.values()].reduce((total, bytes) => total + bytes.length, 0));
  });

  it('rejects a bundle missing manifest.json', async () => {
    const f = setup();
    const zip = makeZip([{ path: 'index.html', data: Buffer.from('x') }]);
    await expect(f.service.install(ORG, USER, { buffer: zip, size: zip.length } as Express.Multer.File)).rejects.toBeInstanceOf(BadRequestException);
    expect(f.objects.size).toBe(0);
  });

  it('rejects failed preparation before reservation/I/O and keeps the installed version', async () => {
    const f = setup();
    const original = await f.service.install(ORG, USER, goodBundle());
    const puts = f.events.filter((event) => event.startsWith('put:')).length;
    const zip = makeZip([
      { path: 'manifest.json', data: Buffer.from(JSON.stringify(goodManifest)) },
      { path: 'index.html', data: Buffer.from('<script src="missing.js"></script>') },
    ]);
    await expect(f.service.install(ORG, USER, { buffer: zip, size: zip.length } as Express.Multer.File)).rejects.toMatchObject({ status: 400 });
    expect(f.events.filter((event) => event.startsWith('put:'))).toHaveLength(puts);
    expect((await f.service.list(ORG))[0].bundleUrl).toBe(original.bundleUrl);
    expect(f.rows(MediaContent)).toHaveLength(1);
  });

  it('deduplicates the same prepared archive without another object write', async () => {
    const f = setup(); const upload = goodBundle();
    const first = await f.service.install(ORG, USER, upload);
    const puts = f.events.filter((event) => event.startsWith('put:')).length;
    const second = await f.service.install(ORG, USER, upload);
    expect(second.bundleUrl).toBe(first.bundleUrl);
    expect(f.rows(MediaContent)).toHaveLength(1);
    expect(f.events.filter((event) => event.startsWith('put:'))).toHaveLength(puts);
  });

  it('does not reuse a ready blob identified only by the old raw archive checksum', async () => {
    const f = setup(); const upload = goodBundle();
    const prior = await f.service.install(ORG, USER, upload);
    // Simulate the pre-preparation identity rule; its keys stay immutable.
    f.rows(MediaContent)[0].checksumSha256 = createHash('sha256').update(upload.buffer).digest('hex');
    const oldKeys = [...f.objects.keys()];
    const next = await f.service.install(ORG, USER, upload);
    expect(next.bundleUrl).not.toBe(prior.bundleUrl);
    expect(oldKeys.every((key) => f.objects.has(key))).toBe(true);
    expect(await f.usage.usedBytes(ORG)).toBe([...f.objects.values()].reduce((total, bytes) => total + bytes.length, 0));
    await f.cleanup.sweep();
    expect(oldKeys.some((key) => f.objects.has(key))).toBe(false);
  });

  it('rejects a non-zip upload', async () => {
    const f = setup();
    const buffer = Buffer.from('not a zip');
    await expect(f.service.install(ORG, USER, { buffer, size: buffer.length } as Express.Multer.File)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('checks buffer length even if file-size metadata understates it', async () => {
    const f = setup();
    const buffer = Buffer.alloc(5 * 1024 * 1024 + 1);
    await expect(f.service.install(ORG, USER, { buffer, size: 1 } as Express.Multer.File)).rejects.toThrow(/exceeds/);
    expect(f.objects.size).toBe(0);
  });

  it('returns the same not-found result for a foreign plugin across all CRUD paths', async () => {
    const f = setup();
    const dto = await f.service.install(ORG, USER, goodBundle());
    await expect(f.service.getManifest(OTHER_ORG, dto.id)).rejects.toBeInstanceOf(NotFoundException);
    await expect(f.service.update(OTHER_ORG, dto.id, { status: 'disabled' })).rejects.toBeInstanceOf(NotFoundException);
    await expect(f.service.remove(OTHER_ORG, dto.id)).rejects.toBeInstanceOf(NotFoundException);
    expect(await f.service.list(OTHER_ORG)).toEqual([]);
    expect(f.rows(WidgetPlugin)).toHaveLength(1);
  });

  it('exposes only active plugins to player configuration', async () => {
    const f = setup();
    const dto = await f.service.install(ORG, USER, goodBundle());
    expect(await f.service.listForPlayer(ORG)).toMatchObject([{ id: dto.id, dataNeeds: ['weather'] }]);
    await f.service.update(ORG, dto.id, { status: 'disabled' });
    expect(await f.service.listForPlayer(ORG)).toEqual([]);
  });

  it('includes host-drawn declarative plugins without an HTML entry', async () => {
    const f = setup();
    const zip = makeZip([{ path: 'manifest.json', data: Buffer.from(JSON.stringify({ ...goodManifest, mode: 'declarative' })) }]);
    const dto = await f.service.install(ORG, USER, { buffer: zip, size: zip.length } as Express.Multer.File);
    expect(dto.bundleUrl).toBe('');
    expect(await f.service.listForPlayer(ORG)).toMatchObject([{ id: dto.id, mode: 'declarative', entryUrl: '' }]);
  });

  it('removes the registry row and reaps all bytes through durable cleanup', async () => {
    const f = setup();
    const dto = await f.service.install(ORG, USER, goodBundle());
    await f.service.remove(ORG, dto.id);
    expect(f.rows(WidgetPlugin)).toHaveLength(0);
    expect(f.objects.size).toBeGreaterThan(0);
    await f.cleanup.sweep();
    expect(f.objects.size).toBe(0);
    expect(await f.usage.usedBytes(ORG)).toBe(0);
  });
});
