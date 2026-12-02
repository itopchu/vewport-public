import { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { MediaContent } from './entities/media-content.entity';
import { MediaProcessingDispatch } from './entities/media-processing-dispatch.entity';

const logger = new Logger('MediaProcessingDispatch');

/** The caller holds the Org write lock; this intent commits with protected adoption. */
export async function enqueueProtectedMediaProcessing(manager: EntityManager, orgId: string, blob: MediaContent): Promise<void> {
  if (blob.organizationId !== orgId) throw new Error('Processing content ownership changed');
  if (blob.status !== 'processing' || blob.isImmutable) return;
  if (!blob.sourceSha256 || !/^[a-f0-9]{64}$/.test(blob.sourceSha256) || !blob.storageKey.startsWith('protected/' + orgId + '/')) throw new Error('Processing requires verified protected content');
  const repo = manager.getRepository(MediaProcessingDispatch);
  if (await repo.findOne({ where: { contentId: blob.id, organizationId: orgId } })) return;
  await repo.insert({ contentId: blob.id, organizationId: orgId, state: 'pending', attempts: 0, attemptToken: null, nextAttemptAt: new Date(), lastReason: null });
  logger.log('Processing delivery intent recorded in adoption transaction for content ' + blob.id + ' in org ' + orgId);
}
