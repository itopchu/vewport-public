import { BadRequestException, ConflictException, ForbiddenException, GoneException, HttpException, Injectable, InternalServerErrorException, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { isUUID } from 'class-validator';
import { DataSource, type EntityManager } from 'typeorm';
import { CompositionStatus, SystemRole, serializeAgentRestoreContext, serializeAgentRestoreRequest } from '@vewport/shared-types';
import type { AgentOperationSnapshot, AgentPublicationContext, AgentPublicationRestoreData, AgentRestoreCommitRecord, AgentRestoreOperationResult, AgentRestorePlanSnapshot, ExecuteAgentPublicationRequest, PrepareAgentRestoreRequest, PublicationRevisionRef } from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { Organization } from '../organizations/entities/organization.entity';
import { User } from '../users/entities/user.entity';
import { Playlist } from '../playlists/entities/playlist.entity';
import { PlaylistItem } from '../playlists/entities/playlist-item.entity';
import { Composition } from '../compositions/entities/composition.entity';
import { Design } from '../designs/entities/design.entity';
import { ScreensService } from '../screens/screens.service';
import { AgentOperationsService, type AgentOperationPrincipal } from './agent-operations.service';
import { AgentPublicationPlansService } from './agent-publication-plans.service';
import { PublicationPlanContextService } from './publication-plan-context.service';
import { PublicationRevisionsService } from './publication-revisions.service';
import { AgentOperation } from './entities/agent-operation.entity';
import { AgentPublicationPlan } from './entities/agent-publication-plan.entity';
import { AgentPublicationCommit } from './entities/agent-publication-commit.entity';
import { AgentPublicationDecision } from './entities/agent-publication-decision.entity';
import { AgentPublicationDelivery } from './entities/agent-publication-delivery.entity';
import { PublicationResourceRevision } from './entities/publication-resource-revision.entity';
import { withAgentTransaction } from './agent-transaction.util';

const sha = (value: string): string => createHash('sha256').update(value).digest('hex');
const revisionBytes = (rows: PublicationRevisionRef[]): string => JSON.stringify([...rows].sort((a, b) => {
  const left = a.kind + ':' + a.resourceId, right = b.kind + ':' + b.resourceId;
  return left < right ? -1 : left > right ? 1 : 0;
}).map(row => ({ kind: row.kind, resourceId: row.resourceId, incarnationId: row.incarnationId, revision: row.revision })));

/** Restores only a retained publication's unchanged standalone design binding. */
@Injectable()
export class AgentPublicationRestoresService {
  private readonly logger = new Logger(AgentPublicationRestoresService.name);
  constructor(private readonly source: DataSource, private readonly config: ConfigService<EnvConfig, true>,
    private readonly operations: AgentOperationsService, private readonly plans: AgentPublicationPlansService,
    private readonly contexts: PublicationPlanContextService, private readonly revisions: PublicationRevisionsService,
    private readonly screens: ScreensService) {}

  async prepare(principal: AgentOperationPrincipal, id: string, input: PrepareAgentRestoreRequest): Promise<AgentRestorePlanSnapshot> {
    this.validId(id);
    if (!input || !isUUID(input.publicationOperationId, '4')) throw new BadRequestException('An original publication identity is required for restore.');
    id = id.toLowerCase(); input = { publicationOperationId: input.publicationOperationId.toLowerCase() };
    const result = await this.transaction(async manager => {
      const org = await this.organization(manager, principal.orgId);
      const operation = await this.operation(manager, principal, id);
      this.unfinished(operation);
      if (operation.requestFingerprint !== sha(serializeAgentRestoreRequest(input))) throw new ConflictException('Restore request differs from its reserved identity.');
      const repo = manager.getRepository(AgentPublicationPlan);
      const previous = await repo.findOne({ where: { id, organizationId: principal.orgId, createdByUserId: principal.userId, apiKeyId: principal.apiKeyId }, lock: { mode: 'pessimistic_write' } });
      if (previous) {
        if (previous.kind !== 'restore' || previous.sourcePublicationOperationId !== input.publicationOperationId) throw new ConflictException('This operation already binds another request.');
        await this.validate(manager, principal, previous, 'lock');
        return { value: this.snapshot(previous), created: false };
      }
      const captured = await this.capture(manager, principal, input.publicationOperationId);
      const createdAt = new Date(), expiresAt = operation.expiresAt;
      if (expiresAt.getTime() <= createdAt.getTime()) throw new GoneException('Restore preparation expired.');
      this.budget(captured.context, captured.restore, 'AGENT_PUBLICATION_MAX_PLAN_BYTES');
      await this.revisions.lockExpected(principal.orgId, captured.context.revisions, manager);
      const plan = await repo.save(repo.create({ id, kind: 'restore', organizationId: principal.orgId, createdByUserId: principal.userId,
        apiKeyId: principal.apiKeyId, draftOperationId: null, sourcePublicationOperationId: input.publicationOperationId,
        screenId: captured.context.target.id, restore: captured.restore, context: captured.context,
        draftSha256: captured.restore.sourceCommitSha256, contextSha256: sha(serializeAgentRestoreContext(captured.context, captured.restore)), createdAt, expiresAt }));
      await this.plans.assertStorageBudget(manager, org);
      this.storedBudget(plan.storedBytes, 'AGENT_PUBLICATION_MAX_PLAN_BYTES');
      return { value: this.snapshot(plan), created: true };
    });
    if (result.created) this.logger.log('Prepared guarded restore ' + id + ' in org ' + principal.orgId);
    return result.value;
  }

  async read(principal: AgentOperationPrincipal, id: string, transaction?: EntityManager): Promise<AgentRestorePlanSnapshot> {
    this.validId(id);
    return this.inTransaction(transaction, async manager => {
      await this.organization(manager, principal.orgId);
      this.unfinished(await this.operation(manager, principal, id));
      const plan = await this.plan(manager, principal.orgId, id, principal);
      await this.validate(manager, principal, plan, 'lock');
      return this.snapshot(plan);
    });
  }

  async review(orgId: string, reviewerId: string, id: string, transaction?: EntityManager, fence: 'lock' | 'deferred' = 'lock'): Promise<AgentRestorePlanSnapshot> {
    this.validId(id);
    if (fence === 'deferred' && !transaction) throw new InternalServerErrorException('Deferred restore review requires its supplied transaction');
    return this.inTransaction(transaction, async manager => {
      await this.organization(manager, orgId);
      const plan = await this.plan(manager, orgId, id);
      await this.plans.assertReviewer(manager, orgId, reviewerId, plan.createdByUserId);
      const principal = { orgId, userId: plan.createdByUserId, apiKeyId: plan.apiKeyId };
      this.unfinished(await this.operation(manager, principal, id));
      await this.validate(manager, principal, plan, fence);
      return this.snapshot(plan);
    });
  }

  async execute(principal: AgentOperationPrincipal, id: string, input: ExecuteAgentPublicationRequest): Promise<AgentOperationSnapshot> {
    this.validId(id);
    if (!input || !isUUID(input.approvedDecisionId, '4')) throw new BadRequestException('The exact current restore approval is required.');
    id = id.toLowerCase(); input = { approvedDecisionId: input.approvedDecisionId.toLowerCase() };
    const result = await this.transaction(async manager => {
      const org = await this.organization(manager, principal.orgId), operation = await this.operation(manager, principal, id);
      if (operation.result) {
        if (operation.result.kind !== 'restore' || operation.result.restore.approvedDecisionId !== input.approvedDecisionId) throw new ConflictException('The original restore completed with a different approval.');
        return { value: await this.operations.snapshotWithProgress(manager, operation), created: false };
      }
      if (!this.config.get('AGENT_PUBLICATION_EXECUTION_ENABLED', { infer: true })) throw new ServiceUnavailableException('Reviewed restore execution is not enabled on this installation.');
      this.unfinished(operation);
      const plan = await this.plan(manager, principal.orgId, id, principal);
      const decision = await manager.getRepository(AgentPublicationDecision).findOne({ where: { organizationId: principal.orgId, planId: id }, order: { sequence: 'DESC' }, lock: { mode: 'pessimistic_read' } });
      if (!decision || decision.id !== input.approvedDecisionId || decision.decision !== 'approved') throw new ConflictException('The exact current human restore approval is required.');
      this.deadlines(operation, plan, decision);
      await this.review(principal.orgId, decision.reviewerUserId, id, manager, 'deferred');
      if (!plan.restore) throw new InternalServerErrorException('Restore destination is unavailable.');
      const issuer = await manager.getRepository(User).findOne({ where: { id: principal.userId }, select: { id: true, systemRole: true }, lock: { mode: 'pessimistic_read' } });
      if (!issuer) throw new ForbiddenException('Restore creator is unavailable.');
      await this.revisions.lockExpected(principal.orgId, plan.context.revisions, manager);
      this.deadlines(operation, plan, decision);
      await this.screens.assignPlaylist(principal.orgId, plan.screenId, plan.restore.destination.playlistId,
        { userId: principal.userId, isSuperAdmin: issuer.systemRole === SystemRole.SUPER_ADMIN }, manager);
      const committedAt = new Date(), destination = plan.restore.destination;
      const value: AgentRestoreOperationResult = { kind: 'restore', restore: { state: 'committed', planId: id, approvedDecisionId: decision.id,
        publicationOperationId: plan.restore.publicationOperationId, screenId: plan.screenId, playlistId: destination.playlistId,
        deliveryIntentId: id, committedAt: committedAt.toISOString() } };
      const record: AgentRestoreCommitRecord = { format: 1, kind: 'restore', planId: id, approvedDecisionId: decision.id, reviewerUserId: decision.reviewerUserId,
        publicationOperationId: plan.restore.publicationOperationId, screenId: plan.screenId, contextSha256: plan.contextSha256, draftSha256: plan.draftSha256,
        priorAssignment: plan.context.priorAssignment, restoredAssignment: { playlistId: destination.playlistId, groupId: null, kioskAppId: null },
        afterRevisions: await this.captureAfter(principal.orgId, manager), committedAt: committedAt.toISOString() };
      const maximum = this.config.get('AGENT_PUBLICATION_MAX_COMMIT_BYTES', { infer: true });
      if (Buffer.byteLength(JSON.stringify(record)) > maximum) throw new BadRequestException('Restore recovery metadata exceeds its configured budget.');
      operation.result = value; operation.completedAt = committedAt;
      await manager.getRepository(AgentOperation).save(operation);
      const commits = manager.getRepository(AgentPublicationCommit);
      const stored = await commits.save(commits.create({ operationId: id, organizationId: principal.orgId, record, createdAt: committedAt }));
      this.storedBudget(stored.storedBytes, 'AGENT_PUBLICATION_MAX_COMMIT_BYTES');
      const deliveries = manager.getRepository(AgentPublicationDelivery);
      await deliveries.save(deliveries.create({ operationId: id, organizationId: principal.orgId, screenId: plan.screenId, state: 'pending', attempts: 0,
        nextAttemptAt: committedAt, attemptToken: null, lastReason: null, notifiedAt: null, createdAt: committedAt }));
      await this.plans.assertStorageBudget(manager, org);
      this.deadlines(operation, plan, decision);
      const snapshot = await this.operations.snapshotWithProgress(manager, operation);
      this.deadlines(operation, plan, decision);
      return { value: snapshot, created: true };
    });
    if (result.created) this.logger.log('Committed guarded restore ' + id + ' in org ' + principal.orgId);
    return result.value;
  }

  private async capture(manager: EntityManager, principal: AgentOperationPrincipal, publicationId: string, retainedByPlan = false) {
    const original = await manager.getRepository(AgentOperation).findOne({ where: { id: publicationId, organizationId: principal.orgId,
      createdByUserId: principal.userId, apiKeyId: principal.apiKeyId }, lock: { mode: 'pessimistic_write' } });
    const commit = await manager.getRepository(AgentPublicationCommit).findOne({ where: { operationId: publicationId, organizationId: principal.orgId }, lock: { mode: 'pessimistic_read' } });
    if (!original || original.action !== 'publish' || original.result?.kind !== 'publication' || !commit || commit.record.kind === 'restore') throw new NotFoundException('Retained original publication is unavailable for this key.');
    // Preparation must start from an available original receipt. A retained
    // immutable restore plan subsequently owns its restrictive private-commit
    // pin; ordinary source receipt expiry must not revoke that in-flight review.
    if (!retainedByPlan) await this.operations.snapshotWithProgress(manager, original);
    const record = commit.record;
    if (record.priorAssignment.groupId !== null || record.priorAssignment.kioskAppId !== null) throw new ConflictException('Grouped or kiosk restore is not supported by this review.');
    const issuer = await manager.getRepository(User).findOne({ where: { id: principal.userId }, select: { id: true, systemRole: true }, lock: { mode: 'pessimistic_read' } });
    if (!issuer) throw new ForbiddenException('Restore creator is unavailable.');
    await this.screens.findOne(principal.orgId, record.screenId, { userId: principal.userId, isSuperAdmin: issuer.systemRole === SystemRole.SUPER_ADMIN }, manager);
    const context = await this.contexts.capture(principal.orgId, record.screenId, record.designId, manager, new Date());
    if (context.priorAssignment.playlistId !== record.playlistId || revisionBytes(context.revisions) !== revisionBytes(record.afterRevisions)) throw new ConflictException('Later independent screen or programme work prevents this restore, including changes away and back.');
    let playlistName: string | null = null;
    if (record.priorAssignment.playlistId !== null) playlistName = await this.destination(manager, principal, record.priorAssignment.playlistId, issuer.systemRole === SystemRole.SUPER_ADMIN);
    const restore: AgentPublicationRestoreData = { publicationOperationId: publicationId, sourceCommitSha256: sha(JSON.stringify(record)),
      sourceCommittedAt: record.committedAt, destination: { playlistId: record.priorAssignment.playlistId, playlistName, mode: record.priorAssignment.playlistId === null ? 'inherit' : 'playlist' } };
    return { context, restore };
  }

  private async destination(manager: EntityManager, principal: AgentOperationPrincipal, id: string, superAdmin: boolean): Promise<string> {
    const playlist = await manager.getRepository(Playlist).findOne({ where: { id, organizationId: principal.orgId, ...(superAdmin ? {} : { createdByUserId: principal.userId }) }, lock: { mode: 'pessimistic_write' } });
    if (!playlist) throw new NotFoundException('The previous playlist is unavailable for restore.');
    const maximum = this.config.get('AGENT_PUBLICATION_MAX_REFERENCES', { infer: true });
    const items = await manager.getRepository(PlaylistItem).find({ where: { playlistId: id, playlist: { organizationId: principal.orgId } }, order: { position: 'ASC' }, take: maximum + 1 });
    if (!items.length || items.length > maximum) throw new ConflictException('The previous playlist is empty or exceeds this restore review budget.');
    for (const item of items) {
      if (!item.compositionId) throw new ConflictException('The previous programme has unavailable content.');
      const composition = await manager.getRepository(Composition).findOne({ where: { id: item.compositionId, organizationId: principal.orgId,
        ...(superAdmin ? {} : { createdById: principal.userId }) }, lock: { mode: 'pessimistic_read' } });
      if (!composition || composition.status !== CompositionStatus.PUBLISHED || composition.audioTrack !== null || !composition.placements.length || composition.placements.length > maximum)
        throw new ConflictException('Restore currently requires an available, silent design playlist. Use manual assignment for other previous content.');
      for (const placement of composition.placements) {
        if (placement.content.kind !== 'design') throw new ConflictException('Restore currently supports previous design playlists; other content requires manual assignment.');
        const design = await manager.getRepository(Design).findOne({ where: { id: placement.content.designId, organizationId: principal.orgId,
          ...(superAdmin ? {} : { createdById: principal.userId }) }, lock: { mode: 'pessimistic_read' } });
        if (!design || design.disabledAt || !design.canvasData) throw new NotFoundException('Required previous design content is unavailable.');
      }
    }
    return playlist.name;
  }

  private async validate(manager: EntityManager, principal: AgentOperationPrincipal, plan: AgentPublicationPlan, fence: 'lock' | 'deferred'): Promise<void> {
    if (!plan.restore || !plan.sourcePublicationOperationId || plan.kind !== 'restore') throw new NotFoundException('Prepared restore not found.');
    if (plan.expiresAt.getTime() <= Date.now()) throw new GoneException('This restore review expired.');
    const current = await this.capture(manager, principal, plan.sourcePublicationOperationId, true);
    if (plan.draftSha256 !== current.restore.sourceCommitSha256 || sha(serializeAgentRestoreContext(plan.context, plan.restore)) !== plan.contextSha256
      || sha(serializeAgentRestoreContext(current.context, current.restore)) !== plan.contextSha256) throw new ConflictException('The exact restore context changed.');
    if (fence === 'lock') await this.revisions.lockExpected(principal.orgId, current.context.revisions, manager);
    if (plan.expiresAt.getTime() <= Date.now()) throw new GoneException('This restore review expired.');
  }

  private async plan(manager: EntityManager, orgId: string, id: string, principal?: AgentOperationPrincipal): Promise<AgentPublicationPlan> {
    const plan = await manager.getRepository(AgentPublicationPlan).findOne({ where: { id, organizationId: orgId,
      ...(principal ? { createdByUserId: principal.userId, apiKeyId: principal.apiKeyId } : {}) }, lock: { mode: 'pessimistic_write' } });
    if (!plan || plan.kind !== 'restore') throw new NotFoundException('Prepared restore not found.');
    return plan;
  }
  private async operation(manager: EntityManager, principal: AgentOperationPrincipal, id: string): Promise<AgentOperation> {
    const operation = await manager.getRepository(AgentOperation).findOne({ where: { id, organizationId: principal.orgId,
      createdByUserId: principal.userId, apiKeyId: principal.apiKeyId }, lock: { mode: 'pessimistic_write' } });
    if (!operation || operation.action !== 'restore') throw new NotFoundException('Restore operation not found for this key.');
    await this.operations.assertAuthority(manager, principal, 'restore');
    return operation;
  }
  private unfinished(operation: AgentOperation): void {
    if (operation.result || operation.cancelledAt) throw new ConflictException('An unfinished, uncancelled restore operation is required.');
    if (operation.expiresAt.getTime() <= Date.now() || operation.retainedUntil.getTime() <= Date.now()) throw new GoneException('The original restore operation expired.');
  }
  private deadlines(operation: AgentOperation, plan: AgentPublicationPlan, decision: AgentPublicationDecision): void {
    const now = Date.now();
    if ([operation.expiresAt, operation.retainedUntil, plan.expiresAt, decision.expiresAt].some(value => value.getTime() <= now)) throw new GoneException('This restore or exact approval expired.');
  }
  private async organization(manager: EntityManager, orgId: string): Promise<Organization> {
    const org = await manager.getRepository(Organization).findOne({ where: { id: orgId }, lock: { mode: 'pessimistic_write' } });
    if (!org || org.suspendedAt) throw new ForbiddenException('Workspace is unavailable for restore.');
    return org;
  }
  private snapshot(plan: AgentPublicationPlan): AgentRestorePlanSnapshot {
    if (!plan.restore) throw new InternalServerErrorException('Restore review metadata is unavailable.');
    return { id: plan.id, kind: 'restore', state: 'prepared', publicationOperationId: plan.restore.publicationOperationId,
      sourceCommittedAt: plan.restore.sourceCommittedAt, context: { capturedAt: plan.context.capturedAt, target: plan.context.target,
        priorAssignment: plan.context.priorAssignment, effective: plan.context.effective }, restoreTo: plan.restore.destination,
      createdAt: plan.createdAt.toISOString(), expiresAt: plan.expiresAt.toISOString(), reviewPath: '/v1/agent/restore-reviews/' + plan.id,
      reviewUrl: new URL('/agent/restores/' + plan.id, this.config.get('APP_URL', { infer: true })).toString() };
  }
  private budget(context: AgentPublicationContext, restore: AgentPublicationRestoreData, key: 'AGENT_PUBLICATION_MAX_PLAN_BYTES'): void {
    const maximum = this.config.get(key, { infer: true });
    if (!Number.isSafeInteger(maximum) || maximum < 4096 || maximum > 1_048_576 || Buffer.byteLength(JSON.stringify(context)) + Buffer.byteLength(JSON.stringify(restore)) > maximum) throw new BadRequestException('Restore review exceeds its configured metadata budget.');
  }
  private storedBudget(bytes: number, key: 'AGENT_PUBLICATION_MAX_PLAN_BYTES' | 'AGENT_PUBLICATION_MAX_COMMIT_BYTES'): void {
    const maximum = this.config.get(key, { infer: true });
    if (!Number.isSafeInteger(maximum) || maximum < 4096 || maximum > 1_048_576 || !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > maximum) throw new BadRequestException('Stored restore metadata exceeds its configured budget.');
  }
  private async captureAfter(orgId: string, manager: EntityManager): Promise<PublicationRevisionRef[]> {
    const maximum = this.config.get('AGENT_PUBLICATION_MAX_REFERENCES', { infer: true });
    const rows = await manager.getRepository(PublicationResourceRevision).find({ where: { organizationId: orgId }, select: { resourceKind: true, resourceId: true }, take: maximum + 1 });
    if (rows.length > maximum) throw new BadRequestException('Post-restore resource budget exceeded.');
    return this.revisions.readMany(orgId, rows.map(row => ({ kind: row.resourceKind, resourceId: row.resourceId })), manager);
  }
  private validId(id: string): void { if (!isUUID(id, '4')) throw new BadRequestException('Invalid restore operation identity.'); }
  private inTransaction<T>(manager: EntityManager | undefined, work: (manager: EntityManager) => Promise<T>): Promise<T> {
    if (manager && !manager.queryRunner?.isTransactionActive) throw new InternalServerErrorException('Restore requires an active supplied transaction');
    return manager ? work(manager) : this.transaction(work);
  }
  private async transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    try { return await withAgentTransaction(this.source, work); }
    catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Guarded restore transaction failed', new Error('Sanitized restore storage failure').stack);
      throw new InternalServerErrorException('Restore outcome is uncertain. Recover only this original operation and exact approval before another request.');
    }
  }
}
