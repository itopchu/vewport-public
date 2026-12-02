import { MediaAssetStatus } from '@vewport/shared-types';
import type { EntityManager } from 'typeorm';
import { MediaAsset } from './entities/media-asset.entity';
import { enqueueMediaCleanupJob } from './enqueue-media-cleanup-job';

/** Caller holds the organization write lock and deletes entries in this transaction. */
export async function queuePendingUploadCleanup(manager: EntityManager, orgId: string): Promise<void> {
  const pending = await manager.getRepository(MediaAsset).createQueryBuilder('asset')
    .select(['asset.id', 'asset.organizationId', 'asset.storageKey', 'asset.fileSize', 'asset.isSample'])
    .where('asset.organizationId = :orgId', { orgId })
    .andWhere('asset.status = :pendingStatus', { pendingStatus: MediaAssetStatus.PENDING_UPLOAD })
    .andWhere('asset.contentId IS NULL')
    .orderBy('asset.id', 'ASC')
    .setLock('pessimistic_write')
    .getMany();
  for (const asset of pending) {
    // The existing worker quarantines this kind. Deletion/absence/expiry is not
    // a fence against a still-issued raw PUT or an uncertain remote completion.
    await enqueueMediaCleanupJob(manager, { kind: 'pending-upload', asset });
  }
}
