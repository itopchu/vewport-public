import { BadRequestException, ConflictException, GoneException, HttpException, HttpStatus, Injectable, InternalServerErrorException, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isUUID } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { DataSource, type EntityManager } from 'typeorm';
import type { AgentPublicationDecisionReceipt, AgentPublicationDecisionSnapshot, AgentPublicationDecisionState, DecideAgentPublicationRequest } from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { Organization } from '../organizations/entities/organization.entity';
import { AgentPublicationPlan } from './entities/agent-publication-plan.entity';
import { AgentPublicationDecision } from './entities/agent-publication-decision.entity';
import { AgentPublicationPlansService } from './agent-publication-plans.service';
import type { AgentOperationPrincipal } from './agent-operations.service';
import { AgentPublicationRestoresService } from './agent-publication-restores.service';
import { withAgentTransaction } from './agent-transaction.util';

/** Persisted human consent only. It never assigns content or emits a player update. */
@Injectable()
export class AgentPublicationDecisionsService {
  private readonly logger = new Logger(AgentPublicationDecisionsService.name);
  constructor(private readonly dataSource: DataSource, private readonly config: ConfigService<EnvConfig, true>, private readonly plans: AgentPublicationPlansService,
    private readonly restores: AgentPublicationRestoresService) {}

  async decide(orgId: string, reviewerId: string, id: string, input: DecideAgentPublicationRequest): Promise<AgentPublicationDecisionReceipt> {
    if (!isUUID(id, '4') || !input || !isUUID(input.clientNonce, '4') || !['approved', 'rejected'].includes(input.decision)
      || (input.expectedDecisionId !== null && !isUUID(input.expectedDecisionId, '4'))) throw new BadRequestException('Invalid publication decision request.');
    id = id.toLowerCase();
    input = { decision: input.decision, clientNonce: input.clientNonce.toLowerCase(), expectedDecisionId: input.expectedDecisionId?.toLowerCase() ?? null };
    const result = await this.transaction(async manager => {
      const org = await this.organization(manager, orgId);
      const plan = await manager.getRepository(AgentPublicationPlan).findOne({ where: { id, organizationId: orgId }, lock: { mode: 'pessimistic_write' } });
      if (!plan) throw new NotFoundException('Prepared publication not found.');
      const repo = manager.getRepository(AgentPublicationDecision);
      const previous = await repo.findOne({ where: { organizationId: orgId, planId: id, clientNonce: input.clientNonce } });
      const latest = await repo.findOne({ where: { organizationId: orgId, planId: id }, order: { sequence: 'DESC' } });
      const count = await repo.count({ where: { organizationId: orgId, planId: id } });
      // All contended business locks precede the existing final resource fence.
      if (plan.kind === 'restore') await this.restores.review(orgId, reviewerId, id, manager);
      else await this.plans.review(orgId, reviewerId, id, manager);
      if (previous) {
        if (previous.reviewerUserId !== reviewerId || previous.decision !== input.decision || previous.expectedDecisionId !== input.expectedDecisionId)
          throw new ConflictException('This nonce already identifies another decision.');
        if (!latest) throw new InternalServerErrorException('Decision history is unavailable.');
        return { value: { planId: id, receipt: this.snapshot(previous), current: this.snapshot(latest), currentRequest: latest.id === previous.id }, created: false };
      }
      if ((latest?.id ?? null) !== input.expectedDecisionId) throw new ConflictException('Another decision was recorded. Refresh this review before deciding again.');
      const maximum = this.config.get('AGENT_PUBLICATION_MAX_DECISIONS', { infer: true });
      if (!Number.isSafeInteger(maximum) || maximum < 2 || maximum > 256) throw new InternalServerErrorException('Decision history budget is unavailable.');
      const withdrawal = latest?.decision === 'approved' && input.decision === 'rejected';
      // Reserve a terminal rejection slot. Lowering the soft cap cannot trap
      // existing consent; one withdrawal still fits the fixed database bound.
      if ((!withdrawal && count >= maximum) || (input.decision === 'approved' && count >= maximum - 1))
        throw new HttpException({ code: 'AGENT_REVIEW_DECISION_CAPACITY', message: 'This review reached its decision limit. Prepare a new publication request.' }, HttpStatus.TOO_MANY_REQUESTS);
      const sequence = (latest?.sequence ?? 0) + 1;
      if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > 256) throw new ConflictException('Decision history requires a new review request.');
      const createdAt = new Date();
      if (plan.expiresAt.getTime() <= createdAt.getTime()) throw new GoneException('This publication review expired.');
      const ttl = this.config.get('AGENT_PUBLICATION_APPROVAL_TTL_SECONDS', { infer: true });
      if (!Number.isSafeInteger(ttl) || ttl < 60 || ttl > 86_400) throw new InternalServerErrorException('Approval validity is unavailable.');
      const expiresAt = input.decision === 'approved' ? new Date(Math.min(plan.expiresAt.getTime(), createdAt.getTime() + ttl * 1000)) : plan.expiresAt;
      const record: AgentPublicationDecisionSnapshot = { id: randomUUID(), planId: id, decision: input.decision, sequence,
        reviewerUserId: reviewerId, createdAt: createdAt.toISOString(), expiresAt: expiresAt.toISOString() };
      const row = await repo.save(repo.create({ id: record.id, organizationId: orgId, planId: id, reviewerUserId: reviewerId,
        clientNonce: input.clientNonce, expectedDecisionId: input.expectedDecisionId, sequence, decision: input.decision,
        contextSha256: plan.contextSha256, draftSha256: plan.draftSha256, record, createdAt, expiresAt }));
      // A bounded revocation is charged normally but must remain possible when
      // other review metadata consumed the last storage bytes after approval.
      if (!withdrawal) await this.plans.assertStorageBudget(manager, org);
      if (plan.expiresAt.getTime() <= Date.now()) throw new GoneException('This publication review expired.');
      return { value: { planId: id, receipt: this.snapshot(row), current: this.snapshot(row), currentRequest: true }, created: true };
    });
    if (result.created) this.logger.log('Recorded ' + input.decision + ' decision for plan ' + id + ' in org ' + orgId);
    return result.value;
  }

  async readForReviewer(orgId: string, reviewerId: string, id: string): Promise<AgentPublicationDecisionState> {
    return this.transaction(async manager => {
      await this.organization(manager, orgId);
      const plan = await manager.getRepository(AgentPublicationPlan).findOne({ where: { id, organizationId: orgId }, lock: { mode: 'pessimistic_read' } });
      if (!plan) throw new NotFoundException('Prepared review not found.');
      if (plan.kind === 'restore') await this.restores.review(orgId, reviewerId, id, manager);
      else await this.plans.review(orgId, reviewerId, id, manager);
      return this.current(manager, orgId, id);
    });
  }

  async readForKey(principal: AgentOperationPrincipal, id: string): Promise<AgentPublicationDecisionState> {
    return this.transaction(async manager => {
      await this.organization(manager, principal.orgId);
      const plan = await manager.getRepository(AgentPublicationPlan).findOne({ where: { id, organizationId: principal.orgId,
        createdByUserId: principal.userId, apiKeyId: principal.apiKeyId }, lock: { mode: 'pessimistic_read' } });
      if (!plan) throw new NotFoundException('Prepared review not found for this key.');
      if (plan.kind === 'restore') await this.restores.read(principal, id, manager);
      else await this.plans.read(principal, id, manager);
      return this.current(manager, principal.orgId, id);
    });
  }

  private async current(manager: EntityManager, orgId: string, id: string): Promise<AgentPublicationDecisionState> {
    const row = await manager.getRepository(AgentPublicationDecision).findOne({ where: { organizationId: orgId, planId: id }, order: { sequence: 'DESC' } });
    return { planId: id, current: row ? this.snapshot(row) : null };
  }
  private snapshot(row: AgentPublicationDecision): AgentPublicationDecisionSnapshot {
    return { id: row.id, planId: row.planId, decision: row.decision, sequence: row.sequence, reviewerUserId: row.reviewerUserId,
      createdAt: row.createdAt.toISOString(), expiresAt: row.expiresAt.toISOString() };
  }
  private async organization(manager: EntityManager, orgId: string): Promise<Organization> {
    const org = await manager.getRepository(Organization).findOne({ where: { id: orgId }, lock: { mode: 'pessimistic_write' } });
    if (!org || org.suspendedAt) throw new NotFoundException('Publication workspace is unavailable.');
    return org;
  }
  private async transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    try { return await withAgentTransaction(this.dataSource, work); }
    catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Publication decision transaction failed', new Error('Sanitized publication decision storage failure').stack);
      throw new InternalServerErrorException('Decision state is unavailable. Retry only this original nonce; no new decision identity was created by this reply.');
    }
  }
}
