import { ConflictException } from '@nestjs/common';
import { Not, type EntityManager } from 'typeorm';
import { Organization } from '../organizations/entities/organization.entity';
import { Membership } from '../organizations/entities/membership.entity';
import { WidgetBundleInstall } from './entities/widget-bundle-install.entity';
import { WidgetPlugin } from './entities/widget-plugin.entity';
import { MediaContent } from './entities/media-content.entity';
import { AgentMediaImport } from './entities/agent-media-import.entity';
import { enqueueMediaCleanupJob } from './enqueue-media-cleanup-job';
import { queuePendingUploadCleanup } from './queue-pending-upload-cleanup';

/** Account deletion must preserve object ownership before its organization cascade. No object I/O here. */
export async function queueOrganizationMediaCleanup(manager: EntityManager, orgId: string, userId: string): Promise<void> {
  const org = await manager.getRepository(Organization).findOne({ where: { id: orgId }, lock: { mode: 'pessimistic_write' } });
  if (!org) return;
  // Fence existing inactive members too: invitation/join acceptance can reactivate
  // them without changing FK keys. The organization lock fences new FK inserts.
  await manager.getRepository(Membership).createQueryBuilder('m').select('m.id')
    .where('m.organizationId = :orgId', { orgId }).orderBy('m.id', 'ASC').setLock('pessimistic_write').getMany();
  const others = await manager.getRepository(Membership).count({ where: { organizationId: orgId, isActive: true, userId: Not(userId) } });
  if (others > 0) throw new ConflictException('Workspace members changed; review the workspace before deleting your account');
  // Keep unresolved raw-writer ownership independent of the organization/source
  // cascade. A missing/invalid hold aborts the entire account transaction.
  await queuePendingUploadCleanup(manager, orgId);
  // Same order as admission/activation: org → lease → content → plugin.
  const installs = await manager.getRepository(WidgetBundleInstall).createQueryBuilder('i')
    .where('i.organizationId = :orgId', { orgId }).orderBy('i.id', 'ASC').setLock('pessimistic_write').getMany();
  const imports = await manager.getRepository(AgentMediaImport).createQueryBuilder('i')
    .where('i.organizationId = :orgId', { orgId }).orderBy('i.id', 'ASC').setLock('pessimistic_write').getMany();
  const contents = await manager.getRepository(MediaContent).createQueryBuilder('c')
    .where('c.organizationId = :orgId', { orgId }).orderBy('c.id', 'ASC').setLock('pessimistic_write').getMany();
  const plugins = await manager.getRepository(WidgetPlugin).createQueryBuilder('p')
    .where('p.organizationId = :orgId', { orgId }).orderBy('p.id', 'ASC').setLock('pessimistic_write').getMany();
  for (const blob of contents) {
    const notBefore = new Date(Math.max(Date.now(), ...installs.filter((row) => row.contentId === blob.id).map((row) => row.expiresAt.getTime()),
      ...imports.filter(row => row.contentId === blob.id).map(row => row.retireAfter.getTime())));
    await enqueueMediaCleanupJob(manager, { kind: 'media-content', content: blob }, notBefore);
  }
  for (const plugin of plugins) {
    if (plugin.bundleContentId === null) await enqueueMediaCleanupJob(manager, { kind: 'legacy-widget', plugin });
  }
  // The immutable-key cleanup plans now survive teardown; active/waiting installers lose their tickets.
  await manager.getRepository(WidgetBundleInstall).delete({ organizationId: orgId });
  await manager.getRepository(AgentMediaImport).delete({ organizationId: orgId });
  await manager.getRepository(WidgetPlugin).delete({ organizationId: orgId });
}
