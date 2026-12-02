import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  WIDGET_PLUGIN_RUNTIME_KEY_SUFFIX,
  type PlayerWidgetPlugin,
  type WidgetPlugin as WidgetPluginDto,
  type WidgetPluginManifest,
  type WidgetPluginDeliveryProfile,
} from '@vewport/shared-types';
import { WidgetPlugin } from '../entities/widget-plugin.entity';
import { MediaUrlSigner } from './media-url-signer.service';
import { WidgetBundleStorageService } from './widget-bundle-storage.service';
import { WidgetBundlePreparationService } from './widget-bundle-preparation.service';
import { WidgetPluginsChangedSignalService } from '../../../common/signals/widget-plugins-changed-signal.service';
import { looksLikeZip, readZip, ZipReadError } from '../util/zip-reader';
import {
  ManifestValidationError,
  parseManifest,
} from '../util/widget-plugin-manifest';

/** Hard cap on a plugin bundle `.zip` (compressed) and on its decompressed size. */
const MAX_BUNDLE_BYTES = 5 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 10 * 1024 * 1024;
const MAX_BUNDLE_ENTRIES = 200;

/**
 * Third-party widget plugins (ADR 183) — org-private install/list/update/delete.
 *
 * Mirrors {@link FontsService} in shape (a thin façade over the media storage
 * layer). After validation, WidgetBundleStorageService retains the original
 * archive and expanded assets in one content-addressed blob, with durable
 * admission leases and cleanup. A replacement switches the plugin pointer
 * only after storage succeeds; its old files never get overwritten in place.
 *
 * Tenant isolation (Rule 6): every query is `organizationId`-bound; a load by id
 * is (id AND organizationId), so a foreign id is a 404, never a cross-org read.
 */
@Injectable()
export class WidgetPluginsService {
  private readonly logger = new Logger(WidgetPluginsService.name);

  constructor(
    @InjectRepository(WidgetPlugin)
    private readonly pluginRepo: Repository<WidgetPlugin>,
    private readonly bundles: WidgetBundleStorageService,
    private readonly signer: MediaUrlSigner,
    private readonly preparation: WidgetBundlePreparationService,
    // Always provided by MediaModule; optional for positional unit-test fixtures.
    @Optional()
    @Inject(WidgetPluginsChangedSignalService)
    private readonly changes: WidgetPluginsChangedSignalService | undefined = undefined,
  ) {}

  /** List the org's plugins (all statuses) as {@link WidgetPluginDto}[]. */
  async list(orgId: string): Promise<WidgetPluginDto[]> {
    const rows = await this.pluginRepo.find({
      where: { organizationId: orgId },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    const out: WidgetPluginDto[] = [];
    for (const row of rows) out.push(await this.toDto(row));
    return out;
  }

  /** Org-scoped load-by-id (id AND orgId). 404 on a foreign/missing id. */
  private async findRow(orgId: string, id: string): Promise<WidgetPlugin> {
    const row = await this.pluginRepo.findOne({
      where: { id, organizationId: orgId },
    });
    if (!row) {
      throw new NotFoundException('Widget plugin ' + id + ' not found in this organization');
    }
    return row;
  }

  /** The manifest for a plugin (designer config form). Org-scoped. */
  async getManifest(orgId: string, id: string): Promise<WidgetPluginManifest> {
    const row = await this.findRow(orgId, id);
    return row.manifest;
  }

  /**
   * Install a plugin from a `.zip` bundle: validate → unpack → store → upsert.
   * Idempotent on (org, slug, version): a re-upload of the same slug+version
   * replaces the previous unpacked objects and row.
   */
  async install(
    orgId: string,
    userId: string,
    file: Express.Multer.File,
  ): Promise<WidgetPluginDto> {
    if (!file || !file.buffer) {
      throw new BadRequestException('No bundle file provided');
    }
    if (file.size > MAX_BUNDLE_BYTES || file.buffer.length > MAX_BUNDLE_BYTES) {
      throw new BadRequestException(
        'Plugin bundle exceeds the ' + MAX_BUNDLE_BYTES + '-byte limit',
      );
    }
    if (!looksLikeZip(file.buffer)) {
      throw new BadRequestException(
        'Plugin bundle must be a .zip archive (missing PK signature)',
      );
    }

    let entries: Array<{ path: string; data: Buffer }>;
    try {
      entries = readZip(file.buffer, {
        maxEntries: MAX_BUNDLE_ENTRIES,
        maxTotalBytes: MAX_UNPACKED_BYTES,
      });
    } catch (error: unknown) {
      if (error instanceof ZipReadError) {
        throw new BadRequestException('Invalid plugin bundle: ' + error.message);
      }
      throw error;
    }

    const manifestEntry = entries.find((e) => e.path === 'manifest.json');
    if (!manifestEntry) {
      throw new BadRequestException('Plugin bundle is missing manifest.json');
    }

    let manifest: WidgetPluginManifest;
    try {
      manifest = parseManifest(manifestEntry.data);
    } catch (error: unknown) {
      if (error instanceof ManifestValidationError) {
        throw new BadRequestException('Invalid manifest: ' + error.message);
      }
      throw error;
    }

    // Sandboxed plugins must carry their entry HTML in the bundle.
    if (manifest.mode === 'sandboxed') {
      const hasEntry = entries.some((e) => e.path === manifest.entry);
      if (!hasEntry) {
        throw new BadRequestException(
          "Plugin bundle is missing its entry file '" + manifest.entry + "'",
        );
      }
    }

    const slug = slugify(manifest.id);
    if (slug.length === 0) {
      throw new BadRequestException('manifest.id does not yield a usable slug');
    }

    const prepared = await this.preparation.prepare(entries, manifest);
    const saved = await this.bundles.install(orgId, userId, slug, manifest, file.buffer, prepared.entries, prepared.entryPath);
    this.notifyChanged(orgId);
    return this.toDto(saved);
  }

  /** Enable/disable and/or rename a plugin (org-scoped). */
  async update(
    orgId: string,
    id: string,
    patch: { name?: string; status?: 'active' | 'disabled' },
  ): Promise<WidgetPluginDto> {
    const saved = await this.bundles.update(orgId, id, patch);
    this.notifyChanged(orgId);
    return this.toDto(saved);
  }

  /** Remove the plugin immediately; durable origin/CDN cleanup follows (org-scoped). */
  async remove(orgId: string, id: string): Promise<void> {
    await this.bundles.remove(orgId, id);
    this.notifyChanged(orgId);
  }

  private notifyChanged(orgId: string): void {
    try {
      this.changes?.notifyChanged(orgId);
    } catch (error: unknown) {
      // The durable mutation has committed; a notification failure cannot undo it.
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('Committed widget catalogue refresh failed', err.stack);
    }
  }

  /**
   * Active plugins projected for the player config (`orgWidgetPlugins`). Narrow
   * shape (no configSchema): only what the player needs to mount + drive a
   * plugin. Declarative plugins are host-drawn and need no entry URL.
   */
  async listForPlayer(orgId: string): Promise<PlayerWidgetPlugin[]> {
    const rows = await this.pluginRepo.find({
      where: { organizationId: orgId, status: 'active' },
      order: { slug: 'ASC', id: 'ASC' },
    });
    const out: PlayerWidgetPlugin[] = [];
    for (const row of rows) {
      const delivery = this.delivery(row);
      out.push({
        id: row.id,
        slug: row.slug,
        version: row.version,
        entryUrl: delivery.url,
        deliveryProfile: delivery.profile,
        mode: row.mode,
        size: row.manifest.size,
        dataNeeds: row.manifest.dataNeeds ?? [],
      });
    }
    return out;
  }

  /** Project a row to the {@link WidgetPluginDto}. */
  private async toDto(row: WidgetPlugin): Promise<WidgetPluginDto> {
    const delivery = this.delivery(row);
    return {
      id: row.id,
      organizationId: row.organizationId,
      name: row.name,
      slug: row.slug,
      version: row.version,
      status: row.status,
      manifest: row.manifest,
      bundleUrl: delivery.url,
      deliveryProfile: delivery.profile,
      size: row.manifest.size,
      mode: row.mode,
      dataNeeds: row.manifest.dataNeeds ?? [],
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private delivery(row: WidgetPlugin): { url: string; profile?: WidgetPluginDeliveryProfile } {
    if (row.mode === 'declarative') return { url: '' };
    const key = row.bundleContentId ? 'org/' + row.organizationId + '/widget-plugins/' + row.bundleContentId + '/' + WIDGET_PLUGIN_RUNTIME_KEY_SUFFIX : null;
    if (!key || row.entryKey !== key) return { url: '', profile: 'reinstall-required' };
    const url = this.signer.signWidgetRuntimeKey(key);
    return url ? { url, profile: 'isolated-v1' } : { url: '', profile: 'gateway-required' };
  }
}

/** Lowercase, url-safe slug from a manifest id. */
function slugify(id: string): string {
  return id
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 140);
}
