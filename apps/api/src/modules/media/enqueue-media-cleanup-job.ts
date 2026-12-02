import { randomUUID } from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { MediaCleanupJob } from './entities/media-cleanup-job.entity';
import { MediaContent } from './entities/media-content.entity';
import { MediaAsset } from './entities/media-asset.entity';
import { WidgetPlugin } from './entities/widget-plugin.entity';
import { WidgetBundleInstall } from './entities/widget-bundle-install.entity';
import { AgentMediaImport } from './entities/agent-media-import.entity';
import { collectOptimizedVariantKeys, extractKeyFromUrl, hlsTokenManifestKey } from './media-keys';

/** Snapshot ownership inside the caller's retirement transaction, before metadata can cascade away. */
export async function enqueueMediaCleanupJob(
  manager: EntityManager,
  source: { kind: 'media-content'; content: MediaContent } | { kind: 'legacy-widget'; plugin: WidgetPlugin } | { kind: 'pending-upload'; asset: MediaAsset },
  notBefore: Date = new Date(),
): Promise<MediaCleanupJob | null> {
  const owner = source.kind === 'media-content' ? source.content : source.kind === 'legacy-widget' ? source.plugin : source.asset;
  let keys: string[];
  let chargedBytes: number | null;
  if (source.kind === 'pending-upload') {
    const asset = source.asset;
    if (!asset.storageKey || !Number.isSafeInteger(asset.fileSize) || asset.fileSize <= 0) {
      throw new ServiceUnavailableException('Pending upload ownership cannot be confirmed');
    }
    // This is unresolved write authority, not an ordinary deletable blob. The
    // system cleanup worker must retain it until a separate writer fence exists.
    keys = [asset.storageKey];
    chargedBytes = asset.isSample ? 0 : asset.fileSize;
  } else if (source.kind === 'media-content') {
    const blob = source.content;
    keys = [blob.storageKey, ...(blob.widgetBundleKeys ?? [])];
    const thumb = blob.thumbnailUrl ? extractKeyFromUrl(blob.thumbnailUrl) : null;
    if (thumb) keys.push(thumb);
    if (blob.hlsManifestKey) keys.push(blob.hlsManifestKey, hlsTokenManifestKey(blob.hlsManifestKey));
    for (const rendition of blob.renditions ?? []) {
      if (rendition.playlistKey) keys.push(rendition.playlistKey, hlsTokenManifestKey(rendition.playlistKey));
    }
    keys.push(...collectOptimizedVariantKeys(blob.optimizedVariants));
    chargedBytes = blob.isImmutable || blob.sourceSha256 != null ? blob.fileSize : blob.widgetBundleKeys == null ? 0 : blob.widgetBundleBytesKnown ? blob.fileSize : null;
  } else {
    keys = source.plugin.objectKeys;
    chargedBytes = source.plugin.legacyStoredBytes;
  }
  if (keys.length === 0) return null;
  const repo = manager.getRepository(MediaCleanupJob);
  return repo.save(repo.create({
    id: randomUUID(), organizationId: owner.organizationId, sourceKind: source.kind, sourceId: owner.id,
    objectKeys: [...new Set(keys)], chargedBytes, inventoryBytes: 0, expectedRevision: null,
    attempts: 0, nextAttemptAt: notBefore,
  }));
}

/** Caller owns the transaction. Restrictive FKs recheck races at deletion too. */
export async function retireMediaContentIfOrphan(manager: EntityManager, orgId: string, contentId: string, cutoff?: Date): Promise<boolean> {
  const contents = manager.getRepository(MediaContent);
  const blob = await contents.findOne({ where: { id: contentId, organizationId: orgId }, lock: { mode: 'pessimistic_write' } });
  if (!blob || (cutoff && blob.lastReferencedAt.getTime() >= cutoff.getTime())) return false;
  if (!cutoff && blob.widgetBundleKeys == null && !blob.isImmutable) return false;
  const [assets, plugins, installs, imports] = await Promise.all([
    manager.getRepository(MediaAsset).count({ where: { organizationId: orgId, contentId } }),
    manager.getRepository(WidgetPlugin).count({ where: { organizationId: orgId, bundleContentId: contentId } }),
    manager.getRepository(WidgetBundleInstall).count({ where: { organizationId: orgId, contentId } }),
    manager.getRepository(AgentMediaImport).count({ where: { organizationId: orgId, contentId } }),
  ]);
  if (assets + plugins + installs + imports > 0) return false;
  await enqueueMediaCleanupJob(manager, { kind: 'media-content', content: blob });
  await contents.delete({ id: contentId, organizationId: orgId });
  return true;
}
