import { BadRequestException, ConflictException, ForbiddenException, GoneException, HttpException, Injectable, InternalServerErrorException, Logger, NotFoundException ,
  Inject, Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { isUUID } from 'class-validator';
import { DataSource, type EntityManager } from 'typeorm';
import { OrgRole, SystemRole, serializeAgentDesignDraft, serializeAgentPublicationContext, serializeAgentPublicationRequest } from '@vewport/shared-types';
import type { AgentDesignDraftSnapshot, AgentPublicationPlanReview, AgentPublicationPlanSnapshot, PrepareAgentPublicationRequest } from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { StorageUsageService } from '../../common/storage-usage/storage-usage.service';
import { Organization } from '../organizations/entities/organization.entity';
import { Membership } from '../organizations/entities/membership.entity';
import { effectiveLimitsFor } from '../organizations/organizations.service';
import { User } from '../users/entities/user.entity';
import { Design } from '../designs/entities/design.entity';
import { ScreensService } from '../screens/screens.service';
import { AgentOperationsService, type AgentOperationPrincipal } from './agent-operations.service';
import { AgentOperation } from './entities/agent-operation.entity';
import { AgentPublicationPlan } from './entities/agent-publication-plan.entity';
import { PublicationRevisionsService } from './publication-revisions.service';
import { PublicationPlanContextService } from './publication-plan-context.service';
import { withAgentTransaction } from './agent-transaction.util';
import { SoftwareRightsService } from '../../common/limits/software-rights.service';

const sha = (value: string): string => createHash('sha256').update(value).digest('hex');

/** Prepares immutable review metadata only. Approval, execution and restore are separate actions. */
@Injectable()
export class AgentPublicationPlansService {
  private readonly logger = new Logger(AgentPublicationPlansService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly operations: AgentOperationsService,
    private readonly contexts: PublicationPlanContextService,
    private readonly revisions: PublicationRevisionsService,
    private readonly screens: ScreensService,
    private readonly usage: StorageUsageService,
    @Optional() @Inject(SoftwareRightsService) private readonly softwareRights?: SoftwareRightsService,
  
  ) {}

  async prepare(principal: AgentOperationPrincipal, id: string, input: PrepareAgentPublicationRequest): Promise<AgentPublicationPlanSnapshot> {
    this.validateInput(id, input);
    id = id.toLowerCase();
    input = { draftOperationId: input.draftOperationId.toLowerCase(), screenId: input.screenId.toLowerCase() };
    const result = await this.transaction(async manager => {
      const org = await this.lockOrganization(manager, principal.orgId);
      const operation = await this.publishOperation(manager, principal, id);
      if (operation.requestFingerprint !== sha(serializeAgentPublicationRequest(input))) throw new ConflictException('Publication request differs from its reserved identity.');
      const repo = manager.getRepository(AgentPublicationPlan);
      const previous = await repo.findOne({ where: { id, organizationId: principal.orgId, createdByUserId: principal.userId, apiKeyId: principal.apiKeyId }, lock: { mode: 'pessimistic_write' } });
      if (previous) {
        if (previous.draftOperationId !== input.draftOperationId || previous.screenId !== input.screenId) throw new ConflictException('The publication identity already binds another request.');
        const draft = await this.validateExisting(manager, principal, previous);
        return { value: this.snapshot(previous, draft), created: false };
      }
      const draft = await this.readDraftAndTarget(manager, principal, input.draftOperationId, input.screenId);
      const createdAt = new Date();
      const expiresAt = new Date(Math.min(operation.expiresAt.getTime(), Date.parse(draft.expiresAt)));
      if (expiresAt.getTime() <= createdAt.getTime()) throw new GoneException('Publication preparation expired.');
      const context = await this.contexts.capture(principal.orgId, input.screenId, draft.sourceDesignId, manager, createdAt);
      const maximum = this.config.get('AGENT_PUBLICATION_MAX_PLAN_BYTES', { infer: true });
      if (!Number.isSafeInteger(maximum) || maximum < 4096 || maximum > 1_048_576) throw new InternalServerErrorException('Publication plan budget is unavailable.');
      if (Buffer.byteLength(JSON.stringify(context), 'utf8') > maximum) throw new BadRequestException('Publication context exceeds the configured plan budget.');
      // All contended business rows are already held; resource generations are locked last.
      await this.revisions.lockExpected(principal.orgId, context.revisions, manager);
      const row = await repo.save(repo.create({ id, organizationId: principal.orgId, createdByUserId: principal.userId, apiKeyId: principal.apiKeyId,
        draftOperationId: input.draftOperationId, screenId: input.screenId, draftSha256: draft.sha256,
        contextSha256: sha(serializeAgentPublicationContext(context)), context, createdAt, expiresAt }));
      await this.assertStorageBudget(manager, org);
      if (!Number.isSafeInteger(row.storedBytes) || row.storedBytes <= 0 || row.storedBytes > maximum) throw new BadRequestException('Stored publication context exceeds its configured budget.');
      return { value: this.snapshot(row, draft), created: true };
    });
    if (result.created) this.logger.log('Prepared publication plan ' + id + ' in org ' + principal.orgId);
    return result.value;
  }

  async read(principal: AgentOperationPrincipal, id: string, transaction?: EntityManager): Promise<AgentPublicationPlanSnapshot> {
    this.validateId(id);
    const work = async (manager: EntityManager): Promise<AgentPublicationPlanSnapshot> => {
      await this.lockOrganization(manager, principal.orgId);
      await this.publishOperation(manager, principal, id);
      const plan = await manager.getRepository(AgentPublicationPlan).findOne({ where: { id, organizationId: principal.orgId, createdByUserId: principal.userId, apiKeyId: principal.apiKeyId }, lock: { mode: 'pessimistic_read' } });
      if (!plan) throw new NotFoundException('Prepared publication not found for this key.');
      return this.snapshot(plan, await this.validateExisting(manager, principal, plan));
    };
    if (transaction && !transaction.queryRunner?.isTransactionActive) throw new InternalServerErrorException('Plan reads require an active supplied transaction');
    return transaction ? work(transaction) : this.transaction(work);
  }

  async review(orgId: string, reviewerId: string, id: string, transaction?: EntityManager, revisionFence: 'lock' | 'deferred' = 'lock'): Promise<AgentPublicationPlanReview> {
    this.validateId(id);
    if (revisionFence === 'deferred' && !transaction) throw new InternalServerErrorException('Deferred revision fencing requires the execution transaction');
    const work = async (manager: EntityManager): Promise<AgentPublicationPlanReview> => {
      await this.lockOrganization(manager, orgId);
      const plan = await manager.getRepository(AgentPublicationPlan).findOne({ where: { id, organizationId: orgId }, lock: { mode: 'pessimistic_read' } });
      if (!plan) throw new NotFoundException('Prepared publication not found.');
      await this.assertReviewer(manager, orgId, reviewerId, plan.createdByUserId);
      const principal = { orgId, userId: plan.createdByUserId, apiKeyId: plan.apiKeyId };
      await this.publishOperation(manager, principal, id);
      const draft = await this.validateExisting(manager, principal, plan, revisionFence);
      return { ...this.snapshot(plan, draft), body: draft.body };
    };
    if (transaction && !transaction.queryRunner?.isTransactionActive) throw new InternalServerErrorException('Plan review requires an active supplied transaction');
    return transaction ? work(transaction) : this.transaction(work);
  }

  async assertStorageBudget(manager: EntityManager, org: Organization): Promise<void> {
    if (!manager.queryRunner?.isTransactionActive) throw new InternalServerErrorException('Review storage admission requires an active transaction');
    const maximumMb = effectiveLimitsFor(org, this.softwareRights).maxStorage;
    const limit = maximumMb >= Number.MAX_SAFE_INTEGER / (1024 * 1024) ? Number.MAX_SAFE_INTEGER : maximumMb * 1024 * 1024;
    if (await this.usage.usedBytes(org.id, manager) > limit) throw new ForbiddenException({ code: 'AGENT_PLAN_STORAGE_LIMIT', message: 'Workspace storage cannot admit this review request.' });
  }

  /** Shared current-account policy for publication and separately prepared restore reviews. */
  async assertReviewer(manager: EntityManager, orgId: string, reviewerId: string, creatorId: string): Promise<void> {
    if (!manager.queryRunner?.isTransactionActive) throw new InternalServerErrorException('Review authority requires an active transaction');
    const member = await manager.getRepository(Membership).findOne({ where: { organizationId: orgId, userId: reviewerId, isActive: true }, lock: { mode: 'pessimistic_read' } });
    const reviewer = await manager.getRepository(User).findOne({ where: { id: reviewerId }, lock: { mode: 'pessimistic_read' },
      select: { id: true, deletedAt: true, disabledAt: true, mustSetPassword: true, emailVerified: true } });
    if (!member || !reviewer || reviewer.deletedAt || reviewer.disabledAt || reviewer.mustSetPassword || !reviewer.emailVerified
      || ![OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR].includes(member.role)) throw new ForbiddenException('Current account cannot review this publication request.');
    if (member.role === OrgRole.EDITOR && reviewerId !== creatorId) throw new NotFoundException('Prepared request not found.');
  }

  private async validateExisting(manager: EntityManager, principal: AgentOperationPrincipal, plan: AgentPublicationPlan, revisionFence: 'lock' | 'deferred' = 'lock'): Promise<AgentDesignDraftSnapshot> {
    if (plan.kind === 'restore' || !plan.draftOperationId) throw new ConflictException('This identity is a restore review, not a design publication.');
    if (plan.expiresAt.getTime() <= Date.now()) throw new GoneException('Prepared publication expired; prepare a new request explicitly.');
    const draft = await this.readDraftAndTarget(manager, principal, plan.draftOperationId, plan.screenId);
    if (draft.sha256 !== plan.draftSha256 || sha(serializeAgentPublicationContext(plan.context)) !== plan.contextSha256) throw new ConflictException('Prepared publication integrity changed.');
    const current = await this.contexts.capture(principal.orgId, plan.screenId, draft.sourceDesignId, manager, new Date());
    if (sha(serializeAgentPublicationContext(current)) !== plan.contextSha256) throw new ConflictException('Screen or workspace resources changed; prepare and review a new publication.');
    if (plan.expiresAt.getTime() <= Date.now()) throw new GoneException('Prepared publication expired.');
    if (revisionFence === 'lock') await this.revisions.lockExpected(principal.orgId, current.revisions, manager);
    return draft;
  }

  private async readDraftAndTarget(manager: EntityManager, principal: AgentOperationPrincipal, draftId: string, screenId: string): Promise<AgentDesignDraftSnapshot> {
    const draft = await this.operations.readDesignDraft(principal, draftId, manager);
    const issuer = await manager.getRepository(User).findOne({ where: { id: principal.userId }, select: { id: true, systemRole: true } });
    if (!issuer) throw new ForbiddenException('Publication creator is unavailable.');
    await this.screens.findOne(principal.orgId, screenId, { userId: principal.userId, isSuperAdmin: issuer.systemRole === SystemRole.SUPER_ADMIN }, manager);
    const design = await manager.getRepository(Design).findOne({ where: { id: draft.sourceDesignId, organizationId: principal.orgId } });
    if (!design || design.disabledAt || design.createdById !== principal.userId || !design.canvasData) throw new NotFoundException('Original design is unavailable for this publication.');
    const liveHash = sha(serializeAgentDesignDraft({ ...draft.body, canvas: design.canvasData, animation: design.animationData }));
    if (liveHash !== draft.sha256 || design.name !== draft.body.spec.name) throw new ConflictException('The library design changed after draft creation; create a new draft explicitly.');
    return draft;
  }

  private async publishOperation(manager: EntityManager, principal: AgentOperationPrincipal, id: string): Promise<AgentOperation> {
    const row = await manager.getRepository(AgentOperation).findOne({ where: { id, organizationId: principal.orgId, createdByUserId: principal.userId, apiKeyId: principal.apiKeyId }, lock: { mode: 'pessimistic_write' } });
    if (!row) throw new NotFoundException('Publication operation not found for this key.');
    await this.operations.assertAuthority(manager, principal, 'publish');
    if (row.action !== 'publish' || row.result || row.cancelledAt) throw new ConflictException('A reserved uncancelled publish operation is required.');
    if (row.expiresAt.getTime() <= Date.now() || row.retainedUntil.getTime() <= Date.now()) throw new GoneException('Publication operation expired.');
    return row;
  }

  private async lockOrganization(manager: EntityManager, orgId: string): Promise<Organization> {
    const org = await manager.getRepository(Organization).findOne({ where: { id: orgId }, lock: { mode: 'pessimistic_write' } });
    if (!org || org.suspendedAt) throw new ForbiddenException('Workspace is unavailable for publication review.');
    return org;
  }

  private snapshot(plan: AgentPublicationPlan, draft: AgentDesignDraftSnapshot): AgentPublicationPlanSnapshot {
    if (!plan.draftOperationId) throw new InternalServerErrorException('Publication draft identity is unavailable.');
    return { id: plan.id, state: 'prepared', draft: { operationId: plan.draftOperationId, sourceDesignId: draft.sourceDesignId, sha256: plan.draftSha256, expiresAt: draft.expiresAt },
      context: { capturedAt: plan.context.capturedAt, target: plan.context.target, priorAssignment: plan.context.priorAssignment, effective: plan.context.effective },
      createdAt: plan.createdAt.toISOString(), expiresAt: plan.expiresAt.toISOString(), reviewPath: '/v1/agent/publication-reviews/' + plan.id,
      reviewUrl: new URL('/agent/publications/' + plan.id, this.config.get('APP_URL', { infer: true })).toString() };
  }

  private validateId(id: string): void { if (!isUUID(id, '4')) throw new BadRequestException('Invalid publication operation identity.'); }
  private validateInput(id: string, input: PrepareAgentPublicationRequest): void {
    this.validateId(id);
    if (!input || !isUUID(input.draftOperationId, '4') || !isUUID(input.screenId, '4')) throw new BadRequestException('Invalid publication draft or screen identity.');
  }

  private async transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    try { return await withAgentTransaction(this.dataSource, work); }
    catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Publication plan transaction failed', new Error('Sanitized publication plan storage failure').stack);
      throw new InternalServerErrorException('Publication review state is unavailable; recover the original operation before another request.');
    }
  }
}
