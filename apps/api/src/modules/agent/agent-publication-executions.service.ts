import { BadRequestException, ConflictException, ForbiddenException, GoneException, HttpException, Injectable, InternalServerErrorException, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isUUID } from 'class-validator';
import { DataSource, type EntityManager } from 'typeorm';
import { SystemRole } from '@vewport/shared-types';
import type { AgentOperationSnapshot, AgentPublicationCommitRecord, AgentPublicationOperationResult, ExecuteAgentPublicationRequest } from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { Organization } from '../organizations/entities/organization.entity';
import { User } from '../users/entities/user.entity';
import { Design } from '../designs/entities/design.entity';
import { CompositionsService } from '../compositions/compositions.service';
import { PlaylistItem } from '../playlists/entities/playlist-item.entity';
import { ScreensService } from '../screens/screens.service';
import { AgentOperationsService, type AgentOperationPrincipal } from './agent-operations.service';
import { AgentPublicationPlansService } from './agent-publication-plans.service';
import { PublicationRevisionsService } from './publication-revisions.service';
import { AgentOperation } from './entities/agent-operation.entity';
import { AgentDesignDraft } from './entities/agent-design-draft.entity';
import { AgentPublicationPlan } from './entities/agent-publication-plan.entity';
import { AgentPublicationDecision } from './entities/agent-publication-decision.entity';
import { AgentPublicationCommit } from './entities/agent-publication-commit.entity';
import { AgentPublicationDelivery } from './entities/agent-publication-delivery.entity';
import { PublicationResourceRevision } from './entities/publication-resource-revision.entity';
import { withAgentTransaction } from './agent-transaction.util';

/** One SQL aggregate commit. Notification I/O belongs exclusively to the durable relay. */
@Injectable()
export class AgentPublicationExecutionsService {
  private readonly logger = new Logger(AgentPublicationExecutionsService.name);
  constructor(private readonly source: DataSource, private readonly config: ConfigService<EnvConfig, true>,
    private readonly operations: AgentOperationsService, private readonly plans: AgentPublicationPlansService,
    private readonly revisions: PublicationRevisionsService, private readonly screens: ScreensService,
    private readonly compositions: CompositionsService) {}

  async execute(principal: AgentOperationPrincipal, id: string, input: ExecuteAgentPublicationRequest): Promise<AgentOperationSnapshot> {
    if (!isUUID(id, '4') || !input || !isUUID(input.approvedDecisionId, '4')) throw new BadRequestException('An original publication and exact approval identity are required.');
    id = id.toLowerCase(); input = { approvedDecisionId: input.approvedDecisionId.toLowerCase() };
    try {
      const result = await withAgentTransaction(this.source, async manager => {
        const org = await manager.getRepository(Organization).findOne({ where: { id: principal.orgId }, lock: { mode: 'pessimistic_write' } });
        if (!org || org.suspendedAt) throw new ForbiddenException('Workspace is unavailable for publication.');
        const repo = manager.getRepository(AgentOperation);
        const operation = await repo.findOne({ where: { id, organizationId: principal.orgId, createdByUserId: principal.userId, apiKeyId: principal.apiKeyId }, lock: { mode: 'pessimistic_write' } });
        if (!operation || operation.action !== 'publish') throw new NotFoundException('Publication operation not found for this key.');
        await this.operations.assertAuthority(manager, principal, 'publish');
        // A committed assignment changes its own old plan context. Recovery
        // must precede context/deadline checks and never invoke assignment again.
        if (operation.result) {
          if (operation.result.kind !== 'publication' || operation.result.publication.approvedDecisionId !== input.approvedDecisionId)
            throw new ConflictException('The original publication completed with a different approval.');
          return { snapshot: await this.operations.snapshotWithProgress(manager, operation), created: false };
        }
        if (!this.config.get('AGENT_PUBLICATION_EXECUTION_ENABLED', { infer: true }))
          throw new ServiceUnavailableException({ code: 'AGENT_PUBLICATION_EXECUTION_DISABLED', message: 'Reviewed publication execution is not enabled on this installation.' });
        if (operation.cancelledAt) throw new ConflictException('This original publication was cancelled.');
        if (operation.expiresAt.getTime() <= Date.now() || operation.retainedUntil.getTime() <= Date.now()) throw new GoneException('Publication operation expired.');
        const plan = await manager.getRepository(AgentPublicationPlan).findOne({ where: { id, organizationId: principal.orgId, createdByUserId: principal.userId, apiKeyId: principal.apiKeyId }, lock: { mode: 'pessimistic_write' } });
        if (!plan) throw new NotFoundException('Prepared publication not found for this key.');
        if (plan.kind === 'restore' || !plan.draftOperationId) throw new ConflictException('A design publication plan is required.');
        const decision = await manager.getRepository(AgentPublicationDecision).findOne({ where: { organizationId: principal.orgId, planId: id }, order: { sequence: 'DESC' }, lock: { mode: 'pessimistic_read' } });
        if (!decision || decision.id !== input.approvedDecisionId || decision.decision !== 'approved') throw new ConflictException('The exact current human approval is required.');
        this.assertDeadlines(operation, plan, decision);

        // Lock every pre-existing business resource before the final generation
        // fence. Re-entering these locks in domain services is safe; new rows
        // created after the fence have no competing business owner.
        const draftOperation = await repo.findOne({ where: { id: plan.draftOperationId, organizationId: principal.orgId, createdByUserId: principal.userId, apiKeyId: principal.apiKeyId }, lock: { mode: 'pessimistic_write' } });
        if (!draftOperation || draftOperation.action !== 'create_design') throw new NotFoundException('Original publication draft is unavailable.');
        const draft = await manager.getRepository(AgentDesignDraft).findOne({ where: { organizationId: principal.orgId, operationId: plan.draftOperationId }, lock: { mode: 'pessimistic_read' } });
        if (!draft) throw new NotFoundException('Original publication draft is unavailable.');
        const design = await manager.getRepository(Design).findOne({ where: { id: draft.designId, organizationId: principal.orgId, createdById: principal.userId }, lock: { mode: 'pessimistic_write' } });
        if (!design || design.disabledAt || !design.canvasData) throw new NotFoundException('Original publication design is unavailable.');
        const issuer = await manager.getRepository(User).findOne({ where: { id: principal.userId }, select: { id: true, systemRole: true }, lock: { mode: 'pessimistic_read' } });
        if (!issuer) throw new ForbiddenException('Publication creator is unavailable.');
        const ownership = { userId: principal.userId, isSuperAdmin: issuer.systemRole === SystemRole.SUPER_ADMIN };
        await this.screens.findOne(principal.orgId, plan.screenId, ownership, manager);
        const wrapping = await this.compositions.prepareAutoDesignPublication(design, manager);
        const review = await this.plans.review(principal.orgId, decision.reviewerUserId, id, manager, 'deferred');
        if (design.width !== review.body.canvas.width || design.height !== review.body.canvas.height) throw new ConflictException('Saved design dimensions differ from the approved canvas.');
        await this.revisions.lockExpected(principal.orgId, plan.context.revisions, manager);
        this.assertDeadlines(operation, plan, decision);

        const screen = await this.screens.publishContentToScreen(principal.orgId, plan.screenId, { designId: design.id }, principal.userId, ownership, manager, wrapping);
        if (!screen.currentPlaylistId) throw new InternalServerErrorException('Publication assignment is unavailable.');
        const items = await manager.getRepository(PlaylistItem).find({ where: { playlistId: screen.currentPlaylistId, playlist: { organizationId: principal.orgId } }, take: 2 });
        if (items.length !== 1 || !items[0]?.compositionId) throw new InternalServerErrorException('Publication programme is unavailable.');
        const afterRevisions = await this.captureAfter(principal.orgId, manager);
        const committedAt = new Date();
        const publication: AgentPublicationOperationResult = { kind: 'publication', publication: { state: 'committed', planId: id, approvedDecisionId: decision.id,
          screenId: plan.screenId, playlistId: screen.currentPlaylistId, compositionId: items[0].compositionId, designId: design.id, deliveryIntentId: id, committedAt: committedAt.toISOString() } };
        const record: AgentPublicationCommitRecord = { format: 1, planId: id, approvedDecisionId: decision.id, reviewerUserId: decision.reviewerUserId,
          screenId: plan.screenId, designId: design.id, playlistId: screen.currentPlaylistId, compositionId: items[0].compositionId,
          contextSha256: plan.contextSha256, draftSha256: plan.draftSha256, priorAssignment: plan.context.priorAssignment, afterRevisions, committedAt: committedAt.toISOString() };
        const maximum = this.config.get('AGENT_PUBLICATION_MAX_COMMIT_BYTES', { infer: true });
        if (!Number.isSafeInteger(maximum) || maximum < 4096 || maximum > 1_048_576 || Buffer.byteLength(JSON.stringify(record)) > maximum)
          throw new BadRequestException('Publication recovery metadata exceeds its configured budget.');
        operation.result = publication; operation.completedAt = committedAt;
        await repo.save(operation);
        const commits = manager.getRepository(AgentPublicationCommit);
        const stored = await commits.save(commits.create({ operationId: id, organizationId: principal.orgId, record, createdAt: committedAt }));
        if (!Number.isSafeInteger(stored.storedBytes) || stored.storedBytes <= 0 || stored.storedBytes > maximum) throw new BadRequestException('Stored publication recovery metadata exceeds its configured budget.');
        const deliveries = manager.getRepository(AgentPublicationDelivery);
        await deliveries.save(deliveries.create({ operationId: id, organizationId: principal.orgId, screenId: plan.screenId,
          state: 'pending', attempts: 0, nextAttemptAt: committedAt, attemptToken: null, lastReason: null, notifiedAt: null, createdAt: committedAt }));
        await this.plans.assertStorageBudget(manager, org);
        const snapshot = await this.operations.snapshotWithProgress(manager, operation);
        this.assertDeadlines(operation, plan, decision);
        return { snapshot, created: true };
      });
      if (result.created) this.logger.log('Committed publication ' + id + ' in org ' + principal.orgId);
      return result.snapshot;
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Publication execution transaction failed', new Error('Sanitized publication execution failure').stack);
      throw new InternalServerErrorException('Publication outcome is uncertain. Read or retry this original operation and approval; do not reserve another publication to recover it.');
    }
  }

  private assertDeadlines(operation: AgentOperation, plan: AgentPublicationPlan, decision: AgentPublicationDecision): void {
    const now = Date.now();
    if (operation.expiresAt.getTime() <= now || operation.retainedUntil.getTime() <= now || plan.expiresAt.getTime() <= now || decision.expiresAt.getTime() <= now)
      throw new GoneException('The original publication or approval expired.');
  }

  private async captureAfter(orgId: string, manager: EntityManager) {
    const maximum = this.config.get('AGENT_PUBLICATION_MAX_REFERENCES', { infer: true });
    if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 512) throw new InternalServerErrorException('Publication recovery budget is unavailable.');
    const rows = await manager.getRepository(PublicationResourceRevision).find({ where: { organizationId: orgId },
      select: { resourceKind: true, resourceId: true }, take: maximum + 1 });
    if (rows.length > maximum) throw new BadRequestException('Post-publication recovery context exceeds the configured resource budget.');
    return this.revisions.readMany(orgId, rows.map(row => ({ kind: row.resourceKind, resourceId: row.resourceId })), manager);
  }
}
