import {
  BadRequestException, ConflictException, ForbiddenException, HttpException, Inject, Injectable,
  Logger, NotFoundException, ServiceUnavailableException, HttpStatus,

  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource, type EntityManager, QueryFailedError } from 'typeorm';
import { MEDIA_ERROR_CODES, WIDGET_PLUGIN_RUNTIME_ENTRY, WIDGET_PLUGIN_RUNTIME_KEY_SUFFIX, type WidgetPluginManifest } from '@vewport/shared-types';
import type { EnvConfig } from '../../../config/app.config';
import { StorageUsageService } from '../../../common/storage-usage/storage-usage.service';
import { MEDIA_STORAGE } from '../../../workers/storage/media-storage.token';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';
import { Organization } from '../../organizations/entities/organization.entity';
import { effectiveLimitsFor } from '../../organizations/organizations.service';
import { MediaContent } from '../entities/media-content.entity';
import { WidgetPlugin } from '../entities/widget-plugin.entity';
import { WidgetBundleInstall } from '../entities/widget-bundle-install.entity';
import { bundleAssetContentType } from '../util/widget-plugin-manifest';
import { MediaCleanupService } from './media-cleanup.service';
import { SoftwareRightsService } from '../../../common/limits/software-rights.service';

/** ADR 183's blob-backed widget storage. All mutation coordination is organization-scoped. */
@Injectable()
export class WidgetBundleStorageService {
  private readonly logger = new Logger(WidgetBundleStorageService.name);

  /** Only the platform-generated entry is outside the customer assets namespace. */
  private objectKey(prefix: string, path: string, mode: WidgetPluginManifest['mode']): string {
    return prefix + (mode === 'sandboxed' && path === WIDGET_PLUGIN_RUNTIME_ENTRY
      ? WIDGET_PLUGIN_RUNTIME_KEY_SUFFIX : 'assets/' + path);
  }

  constructor(
    private readonly dataSource: DataSource,
    @Inject(MEDIA_STORAGE) private readonly storage: MediaStorage,
    private readonly usage: StorageUsageService,
    private readonly cleanup: MediaCleanupService,
    private readonly config: ConfigService<EnvConfig, true>,
    @Optional() @Inject(SoftwareRightsService) private readonly softwareRights?: SoftwareRightsService,
  
  ) {}

  async install(
    orgId: string, userId: string, slug: string, manifest: WidgetPluginManifest,
    zip: Buffer, entries: ReadonlyArray<{ path: string; data: Buffer }>,
    entryPath = manifest.entry,
  ): Promise<WidgetPlugin> {
    let ticket: WidgetBundleInstall | undefined;
    let materialized = false;
    try {
      ticket = await this.reserve(orgId, slug, manifest, zip, entries, entryPath);
      await this.materialize(orgId, ticket.id, zip, entries);
      materialized = true;
      const result = await this.activate(orgId, userId, ticket.id, manifest);
      if (result.oldContentId && result.oldContentId !== ticket.contentId) {
        await this.tryRetire(orgId, result.oldContentId);
      }
      this.logger.log('Installed widget ' + result.plugin.id + ' with content ' + ticket.contentId + ' in org ' + orgId);
      return result.plugin;
    } catch (error: unknown) {
      // A failed/uncertain PUT keeps its persisted lease until expiry. Never race an eager DELETE against it.
      if (ticket && materialized) {
        try {
          await this.dataSource.getRepository(WidgetBundleInstall).delete({ id: ticket.id, organizationId: orgId });
          await this.tryRetire(orgId, ticket.contentId);
        } catch (cleanupError: unknown) {
          this.logError('Failed install remains leased for recovery ' + ticket.id, cleanupError);
        }
      }
      this.rethrow('Widget install failed', error);
    }
  }

  private async reserve(
    orgId: string, slug: string, manifest: WidgetPluginManifest,
    zip: Buffer, entries: ReadonlyArray<{ path: string; data: Buffer }>,
    entryPath: string,
  ): Promise<WidgetBundleInstall> {
    if (new Set(entries.map((entry) => entry.path)).size !== entries.length) {
      throw new BadRequestException('Widget bundle contains duplicate asset paths');
    }
    // The original ZIP alone cannot identify a prepared entry: old ready blobs
    // must not bypass new preparation, and future compiler output may change.
    const identity = createHash('sha256').update('vewport-widget-prepared-v1\0').update(zip).update(entryPath);
    for (const entry of [...entries].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) {
      identity.update(JSON.stringify([entry.path, entry.data.length])).update(entry.data);
    }
    const checksumSha256 = identity.digest('hex');
    return this.withOrg(orgId, async (manager, org) => {
      const installs = manager.getRepository(WidgetBundleInstall);
      const pending = await installs.count({ where: { organizationId: orgId } });
      if (pending >= this.config.get('WIDGET_BUNDLE_MAX_PENDING_INSTALLS', { infer: true })) {
        throw new HttpException('This workspace already has pending widget imports; wait for recovery before retrying', HttpStatus.TOO_MANY_REQUESTS);
      }
      const existing = await manager.getRepository(WidgetPlugin).findOne({
        where: { organizationId: orgId, slug, version: manifest.version },
      });
      const contents = manager.getRepository(MediaContent);
      let content = await contents.findOne({
        where: { organizationId: orgId, checksumSha256 }, lock: { mode: 'pessimistic_write' },
      });
      const usedBytes = await this.usage.usedBytes(orgId, manager);
      if (content && content.widgetBundleKeys == null) {
        throw new ConflictException('These bytes already belong to a different media import');
      }
      if (!content) {
        const fileSize = zip.length + entries.reduce((total, entry) => total + (entry.path === 'manifest.json' ? 0 : entry.data.length), 0);
        const maxStorage = effectiveLimitsFor(org, this.softwareRights).maxStorage;
        const limitBytes = maxStorage >= Number.MAX_SAFE_INTEGER / (1024 * 1024) ? Number.MAX_SAFE_INTEGER : maxStorage * 1024 * 1024;
        if (usedBytes + fileSize > limitBytes) {
          throw new ForbiddenException({
            code: MEDIA_ERROR_CODES.STORAGE_QUOTA_EXCEEDED, message: 'Organization storage quota exceeded',
            details: { usedBytes, limitBytes, requestedBytes: fileSize },
          });
        }
        const id = randomUUID();
        const prefix = 'org/' + orgId + '/widget-plugins/' + id + '/';
        const assets = entries.filter((entry) => entry.path !== 'manifest.json');
        content = contents.create({
          id, organizationId: orgId, checksumSha256, storageKey: prefix + 'bundle.zip',
          mimeType: 'application/zip', fileSize,
          widgetBundleKeys: [prefix + 'bundle.zip', ...assets.map((entry) => this.objectKey(prefix, entry.path, manifest.mode))],
          widgetBundleEntryKey: assets.some((entry) => entry.path === entryPath) ? this.objectKey(prefix, entryPath, manifest.mode) : null,
          widgetBundleBytesKnown: true, status: 'processing', width: null, height: null, duration: null,
          thumbnailUrl: null, renditions: [], hlsManifestKey: null, transcodeStatus: 'skipped', optimizedVariants: null,
          lastReferencedAt: new Date(),
        });
        content = await contents.save(content);
      }
      const ticket = await installs.save(installs.create({
        id: randomUUID(), organizationId: orgId, contentId: content.id, slug, version: manifest.version,
        pluginId: existing?.id ?? null, expectedRevision: existing?.revision ?? null,
        cancelled: false,
        expiresAt: new Date(Date.now() + this.config.get('WIDGET_BUNDLE_INSTALL_LEASE_MS', { infer: true })),
      }));
      this.logger.log('Reserved widget import ' + ticket.id + ' in org ' + orgId);
      return ticket;
    });
  }

  private async materialize(
    orgId: string, ticketId: string, zip: Buffer, entries: ReadonlyArray<{ path: string; data: Buffer }>,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const installs = manager.getRepository(WidgetBundleInstall);
      const ticket = await installs.findOne({
        where: { id: ticketId, organizationId: orgId }, lock: { mode: 'pessimistic_write' },
      });
      if (!ticket || ticket.cancelled) throw new ConflictException('Widget import was cancelled');
      const contents = manager.getRepository(MediaContent);
      const content = await contents.findOne({
        where: { id: ticket.contentId, organizationId: orgId }, lock: { mode: 'pessimistic_write' },
      });
      if (!content || content.widgetBundleKeys == null) throw new ConflictException('Widget import content is unavailable');
      const timeout = this.config.get('WIDGET_BUNDLE_IO_TIMEOUT_MS', { infer: true });
      // The persisted lease outlasts bounded I/O, even when a connection fails during the PUT.
      if (ticket.expiresAt.getTime() - Date.now() <= timeout * 2) {
        throw new ConflictException('Widget import lease has insufficient time remaining; refresh before retrying');
      }
      if (content.status === 'ready') return;
      if (!content.storageKey.endsWith('/bundle.zip')) {
        throw new ConflictException('Legacy widget bytes must be reconciled before this import can be rebuilt');
      }
      const prefix = content.storageKey.slice(0, -'bundle.zip'.length);
      // The persisted entry key selects the same server-authored layout on a retry.
      const mode = content.widgetBundleEntryKey === prefix + WIDGET_PLUGIN_RUNTIME_KEY_SUFFIX ? 'sandboxed' : 'declarative';
      const expectedKeys = [content.storageKey, ...entries.filter((entry) => entry.path !== 'manifest.json').map((entry) => this.objectKey(prefix, entry.path, mode))];
      if (expectedKeys.length !== content.widgetBundleKeys.length || expectedKeys.some((key) => !content.widgetBundleKeys?.includes(key))) {
        throw new ConflictException('Widget storage plan does not match the validated bundle');
      }
      const signal = AbortSignal.timeout(timeout);
      signal.throwIfAborted();
      await this.storage.putObject(content.storageKey, zip, 'application/zip', zip.length, signal);
      for (const entry of entries) {
        if (entry.path === 'manifest.json') continue;
        signal.throwIfAborted();
        await this.storage.putObject(this.objectKey(prefix, entry.path, mode), entry.data, bundleAssetContentType(entry.path), entry.data.length, signal);
      }
      signal.throwIfAborted();
      content.status = 'ready';
      content.lastReferencedAt = new Date();
      await contents.save(content);
    });
  }

  private async activate(orgId: string, userId: string, ticketId: string, manifest: WidgetPluginManifest): Promise<{ plugin: WidgetPlugin; oldContentId: string | null }> {
    return this.withOrg(orgId, async (manager) => {
      const installs = manager.getRepository(WidgetBundleInstall);
      const ticket = await installs.findOne({
        where: { id: ticketId, organizationId: orgId }, lock: { mode: 'pessimistic_write' },
      });
      if (!ticket) throw new ConflictException('Widget import was cancelled');
      const contents = manager.getRepository(MediaContent);
      const content = await contents.findOne({
        where: { id: ticket.contentId, organizationId: orgId }, lock: { mode: 'pessimistic_write' },
      });
      const plugins = manager.getRepository(WidgetPlugin);
      const current = await plugins.findOne({
        where: { organizationId: orgId, slug: ticket.slug, version: ticket.version }, lock: { mode: 'pessimistic_write' },
      });
      // Recheck after every final lock: a wait can outlive the lease or an administrator's change.
      if (ticket.cancelled || ticket.expiresAt.getTime() <= Date.now() || !content || content.status !== 'ready' ||
          content.widgetBundleKeys == null || !content.widgetBundleBytesKnown) {
        throw new ConflictException('Widget import expired or is not ready');
      }
      if ((ticket.pluginId === null && current !== null) ||
          (ticket.pluginId !== null && (!current || current.id !== ticket.pluginId || current.revision !== ticket.expectedRevision))) {
        throw new ConflictException('Widget changed during import; refresh before replacing it');
      }
      const oldContentId = current?.bundleContentId ?? null;
      if (current && current.bundleContentId === null) await this.cleanup.queueLegacy(manager, current);
      const plugin = current ?? plugins.create({ id: randomUUID(), organizationId: orgId, createdByUserId: userId });
      Object.assign(plugin, {
        name: manifest.name, slug: ticket.slug, version: manifest.version, manifest, mode: manifest.mode, status: 'active',
        bundleContentId: content.id, entryKey: content.widgetBundleEntryKey, legacyStoredBytes: 0,
        objectKeys: content.widgetBundleKeys.filter((key) => key !== content.storageKey),
      });
      const saved = await plugins.save(plugin);
      content.lastReferencedAt = new Date();
      await contents.save(content);
      await installs.delete({ id: ticketId, organizationId: orgId });
      return { plugin: saved, oldContentId };
    });
  }

  async update(orgId: string, id: string, patch: { name?: string; status?: 'active' | 'disabled' }): Promise<WidgetPlugin> {
    try {
      return await this.withOrg(orgId, async (manager) => {
        const repo = manager.getRepository(WidgetPlugin);
        const row = await repo.findOne({ where: { id, organizationId: orgId }, lock: { mode: 'pessimistic_write' } });
        if (!row) throw new NotFoundException('Widget plugin not found in this organization');
        if (patch.name?.trim()) row.name = patch.name.trim();
        if (patch.status) row.status = patch.status;
        const result = await repo.save(row);
        this.logger.log('Updated widget ' + id + ' in org ' + orgId);
        return result;
      });
    } catch (error: unknown) { this.rethrow('Widget update failed', error); }
  }

  async remove(orgId: string, id: string): Promise<void> {
    try {
      const retired = await this.withOrg(orgId, async (manager) => {
        const repo = manager.getRepository(WidgetPlugin);
        const row = await repo.findOne({ where: { id, organizationId: orgId }, lock: { mode: 'pessimistic_write' } });
        if (!row) throw new NotFoundException('Widget plugin not found in this organization');
        // Slug/version also cancels imports admitted before the now-deleted plugin existed (ABA).
        const installs = manager.getRepository(WidgetBundleInstall);
        const pending = await installs.find({ where: { organizationId: orgId, slug: row.slug, version: row.version } });
        // Retain the reference until its lease expires: an uncertain PUT may still finish server-side.
        await installs.update({ organizationId: orgId, slug: row.slug, version: row.version }, { cancelled: true });
        if (row.bundleContentId === null) await this.cleanup.queueLegacy(manager, row);
        await repo.delete({ id, organizationId: orgId });
        return [...new Set([row.bundleContentId, ...pending.map((ticket) => ticket.contentId)].filter((value): value is string => value !== null))];
      });
      this.logger.log('Removed widget ' + id + ' in org ' + orgId);
      for (const contentId of retired) await this.tryRetire(orgId, contentId);
    } catch (error: unknown) { this.rethrow('Widget removal failed', error); }
  }

  private async withOrg<T>(orgId: string, run: (manager: EntityManager, org: Organization) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(async (manager) => {
      const org = await manager.getRepository(Organization).findOne({ where: { id: orgId }, lock: { mode: 'pessimistic_write' } });
      if (!org) throw new NotFoundException('Organization not found');
      return run(manager, org);
    });
  }

  private async tryRetire(orgId: string, contentId: string): Promise<void> {
    try { await this.cleanup.queueOrphan(orgId, contentId); }
    catch (error: unknown) { this.logError('Widget blob retained for a later GC pass ' + contentId, error); }
  }

  private logError(message: string, error: unknown): void {
    const err = error instanceof Error ? error : new Error(String(error));
    this.logger.error(message + ': ' + err.message, err.stack);
  }

  private rethrow(message: string, error: unknown): never {
    if (error instanceof HttpException) throw error;
    this.logError(message, error);
    if (error instanceof QueryFailedError) {
      const driver: unknown = error.driverError;
      if (driver && typeof driver === 'object' && 'code' in driver && driver.code === '23505') {
        throw new ConflictException('Widget changed during import; refresh before retrying');
      }
    }
    throw new ServiceUnavailableException('Widget storage is temporarily unavailable; existing content is retained and imports recover through their persisted leases');
  }
}
