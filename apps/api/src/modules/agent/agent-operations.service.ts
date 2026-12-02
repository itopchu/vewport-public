import {
  BadRequestException, ConflictException, ForbiddenException, GoneException, HttpException, HttpStatus,
  Injectable, InternalServerErrorException, Logger, NotFoundException,
  OnApplicationShutdown, OnModuleInit, UnauthorizedException,

  Inject, Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, type EntityManager, IsNull, LessThanOrEqual, MoreThan, QueryFailedError } from 'typeorm';
import { createHash, randomUUID } from 'node:crypto';
import { isUUID } from 'class-validator';
import { API_KEY_INVALID_CODE, AgentMediaInputError, DesignSpecValidationError, MEDIA_ERROR_CODES, OrgRole, parseAgentMediaImport, parseRenderableDesignSpec, serializeAgentDesignRequest, serializeAgentMediaRequest, type AgentMediaImportRequest, type AgentOperationAction, type AgentOperationSnapshot, type ApiKeyScope, type DesignSpec } from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { SweepCoordinatorService } from '../../common/sweeps/sweep-coordinator.service';
import { ApiKey } from '../api-keys/entities/api-key.entity';
import { Membership } from '../organizations/entities/membership.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { User } from '../users/entities/user.entity';
import { DesignsService } from '../designs/designs.service';
import { effectiveLimitsFor } from '../organizations/organizations.service';
import { StorageUsageService } from '../../common/storage-usage/storage-usage.service';
import { MediaService } from '../media/media.service';
import { ImmutableMediaLoaderService } from '../media/services/immutable-media-loader.service';
import { AgentMediaImport } from '../media/entities/agent-media-import.entity';
import { MediaContent } from '../media/entities/media-content.entity';
import { retireMediaContentIfOrphan } from '../media/enqueue-media-cleanup-job';
import { ReserveAgentOperationDto } from './dto/reserve-agent-operation.dto';
import { AgentOperation } from './entities/agent-operation.entity';
import { AgentDesignDraft } from './entities/agent-design-draft.entity';
import { AgentPublicationPlan } from './entities/agent-publication-plan.entity';
import { AgentPublicationDelivery } from './entities/agent-publication-delivery.entity';
import { AgentDesignDraftError, PLAN_LIMIT_ERROR_CODE, serializeAgentDesignDraft } from '@vewport/shared-types';
import type { AgentDesignDraftBody, AgentDesignDraftSnapshot, PlanLimitError, RenderableDesignSpec } from '@vewport/shared-types';
import type { Design } from '../designs/entities/design.entity';
import { nextTierFor, toBillingPlan } from '../../common/guards/plan-limit.util';
import { SoftwareRightsService } from '../../common/limits/software-rights.service';

export interface AgentOperationPrincipal { orgId: string; userId: string; apiKeyId: string }

const ACTION_SCOPE: Record<AgentOperationAction, ApiKeyScope> = {
  create_design: 'designs:write', import_media: 'media:write', stage_widget: 'widgets:write',
  publish: 'screens:publish', restore: 'screens:publish',
};
type MediaAdmission = { snapshot: AgentOperationSnapshot } | { ticket: AgentMediaImport };
type PreparedMedia = { content: MediaContent; reused: boolean };
type DesignDraftExpiryCandidate = Pick<AgentDesignDraft, 'organizationId' | 'operationId' | 'expiresAt'>;

/** Durable creation receipts and leased immutable-image staging; screen publication remains a separate contract. */
@Injectable()
export class AgentOperationsService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(AgentOperationsService.name);
  private timer: NodeJS.Timeout | null = null;
  private mediaInFlight = 0;

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly sweeps: SweepCoordinatorService,
    private readonly designs: DesignsService,
    private readonly media: MediaService,
    private readonly mediaLoader: ImmutableMediaLoaderService,
    private readonly usage: StorageUsageService,
    @Optional() @Inject(SoftwareRightsService) private readonly softwareRights?: SoftwareRightsService,
  
  ) {}

  onModuleInit(): void {
    if (!this.config.get('BACKGROUND_SCHEDULERS_ENABLED', { infer: true })) return;
    const interval = this.config.get('AGENT_OPERATION_SWEEP_INTERVAL_MS', { infer: true });
    this.timer = setInterval(() => { void this.runSweep(interval); }, interval);
    this.timer.unref();
  }

  onApplicationShutdown(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }

  private async runSweep(interval: number): Promise<void> {
    try { await this.sweeps.withLeaderLock('agent-operation-reservations', interval, async () => {
      await this.prunePublicationPlans();
      await this.pruneDesignDrafts();
      await this.expireMediaImports();
      await this.pruneReservations();
    }); }
    catch (error: unknown) { this.logFailure('Reservation sweep failed', error); }
  }

  private logFailure(message: string, error: unknown): void {
    // Database/native errors may retain query parameters or source URLs.
    const category = error instanceof QueryFailedError ? 'database' : 'operation';
    this.logger.error(message, new Error('Sanitized ' + category + ' failure').stack);
  }

  private async databaseWork<T>(work: () => Promise<T>): Promise<T> {
    try { return await work(); }
    catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      this.logFailure('Operation metadata transaction failed', error);
      throw new InternalServerErrorException('Operation state is unavailable; recover by the same nonce before making a new request.');
    }
  }

  /** Re-read and lock live authority; guard/cache snapshots cannot authorize a reservation/replay. */
  async assertAuthority(manager: EntityManager, principal: AgentOperationPrincipal, action: AgentOperationAction): Promise<void> {
    if (!manager.queryRunner?.isTransactionActive) throw new InternalServerErrorException('Operation authority requires an active transaction');
    const org = await manager.getRepository(Organization).findOne({ where: { id: principal.orgId }, lock: { mode: 'pessimistic_read' } });
    if (!org || org.suspendedAt) throw new ForbiddenException('Workspace is unavailable for agent operations.');
    const key = await manager.getRepository(ApiKey).findOne({
      where: { id: principal.apiKeyId, organizationId: principal.orgId, createdByUserId: principal.userId },
      lock: { mode: 'pessimistic_read' },
    });
    if (!key || key.revokedAt) throw new UnauthorizedException({ code: API_KEY_INVALID_CODE, message: 'API key is invalid or revoked' });
    const member = await manager.getRepository(Membership).findOne({
      where: { organizationId: principal.orgId, userId: principal.userId, isActive: true }, lock: { mode: 'pessimistic_read' },
    });
    const user = await manager.getRepository(User).findOne({
      where: { id: principal.userId }, lock: { mode: 'pessimistic_read' },
      select: { id: true, disabledAt: true, deletedAt: true, mustSetPassword: true, emailVerified: true },
    });
    if (!member || !user || user.disabledAt || user.deletedAt) {
      throw new UnauthorizedException({ code: API_KEY_INVALID_CODE, message: 'API key creator is no longer active in this organization' });
    }
    if (user.mustSetPassword || !user.emailVerified) throw new ForbiddenException('Complete account verification before preparing an operation.');
    const roles = action === 'stage_widget' ? [OrgRole.OWNER, OrgRole.ADMIN] : [OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR];
    if (!roles.includes(member.role) || !key.scopes.includes(ACTION_SCOPE[action])) {
      throw new ForbiddenException('Current role and key scope do not permit this operation.');
    }
  }

  private publicSnapshot(row: AgentOperation, deliveryRetentionHeld = false): AgentOperationSnapshot {
    const identity = {
      id: row.id, clientNonce: row.clientNonce, action: row.action, requestFingerprint: row.requestFingerprint,
      createdAt: row.createdAt.toISOString(), expiresAt: row.expiresAt.toISOString(), retainedUntil: row.retainedUntil.toISOString(),
    };
    const committedBinding = (row.action === 'publish' && row.result?.kind === 'publication') || (row.action === 'restore' && row.result?.kind === 'restore');
    if (row.retainedUntil.getTime() <= Date.now() && !(deliveryRetentionHeld && committedBinding)) throw new GoneException({ code: 'AGENT_OPERATION_EXPIRED', message: 'Operation recovery retention expired. Explicitly start a new request; no identity was recreated.' });
    if (row.cancelledAt) {
      if (row.result || row.completedAt) throw new InternalServerErrorException('Operation terminal state is unavailable');
      return { ...identity, state: 'cancelled', cancelledAt: row.cancelledAt.toISOString(), stagingHeld: false, retryAfterSeconds: 0 };
    }
    if (row.result) {
      if (!row.completedAt) throw new InternalServerErrorException('Operation result is unavailable');
      if (row.action === 'create_design' && row.result.kind === 'design') return { ...identity, action: 'create_design', state: 'completed', completedAt: row.completedAt.toISOString(),
        result: { kind: 'design', design: { id: row.result.design.id, name: row.result.design.name } } };
      if (row.action === 'import_media' && row.result.kind === 'media') {
        const media = row.result.media;
        return { ...identity, action: 'import_media', state: 'completed', completedAt: row.completedAt.toISOString(),
          result: { kind: 'media', media: { id: media.id, name: media.name, mediaType: media.mediaType, width: media.width, height: media.height }, sha256: row.result.sha256, sizeBytes: row.result.sizeBytes } };
      }
      if (row.action === 'publish' && row.result.kind === 'publication') {
        const value = row.result.publication;
        if (!value || value.state !== 'committed' || value.planId !== row.id || value.deliveryIntentId !== row.id
          || ![value.approvedDecisionId, value.screenId, value.playlistId, value.compositionId, value.designId].every(id => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))
          || value.committedAt !== row.completedAt.toISOString()) throw new InternalServerErrorException('Publication receipt is unavailable');
        return { ...identity, action: 'publish', state: 'completed', completedAt: row.completedAt.toISOString(), result: { kind: 'publication', publication: {
          state: 'committed', planId: row.id, approvedDecisionId: value.approvedDecisionId, screenId: value.screenId,
          playlistId: value.playlistId, compositionId: value.compositionId, designId: value.designId, deliveryIntentId: row.id, committedAt: value.committedAt,
        } } };
      }
      if (row.action === 'restore' && row.result.kind === 'restore') {
        const value = row.result.restore;
        if (!value || value.state !== 'committed' || value.planId !== row.id || value.deliveryIntentId !== row.id
          || ![value.approvedDecisionId, value.publicationOperationId, value.screenId, ...(value.playlistId === null ? [] : [value.playlistId])].every(id => typeof id === 'string' && isUUID(id, '4'))
          || value.committedAt !== row.completedAt.toISOString()) throw new InternalServerErrorException('Restore receipt is unavailable');
        return { ...identity, action: 'restore', state: 'completed', completedAt: row.completedAt.toISOString(), result: { kind: 'restore', restore: {
          state: 'committed', planId: row.id, approvedDecisionId: value.approvedDecisionId, publicationOperationId: value.publicationOperationId,
          screenId: value.screenId, playlistId: value.playlistId, deliveryIntentId: row.id, committedAt: value.committedAt,
        } } };
      }
      throw new InternalServerErrorException('Operation result is unavailable');
    }
    if (row.expiresAt.getTime() <= Date.now()) throw new GoneException({ code: 'AGENT_OPERATION_EXPIRED', message: 'Operation expired. It cannot be resumed or recreated; explicitly start a new request.' });
    return { ...identity, state: 'reserved' };
  }

  async snapshotWithProgress(manager: EntityManager, row: AgentOperation): Promise<AgentOperationSnapshot> {
    if ((row.action === 'publish' && row.result?.kind === 'publication') || (row.action === 'restore' && row.result?.kind === 'restore')) {
      const delivery = await manager.getRepository(AgentPublicationDelivery).findOne({ where: { organizationId: row.organizationId, operationId: row.id } });
      if (!delivery) throw new InternalServerErrorException('Publication notification state is unavailable');
      const retentionHeld = delivery.state !== 'notified';
      const value = this.publicSnapshot(row, retentionHeld);
      if (value.state !== 'completed' || (value.action !== 'publish' && value.action !== 'restore')) throw new InternalServerErrorException('Binding receipt is unavailable');
      return { ...value, retentionHeld, delivery: { state: delivery.state, attempts: delivery.attempts, nextAttemptAt: delivery.nextAttemptAt.toISOString(),
        notifiedAt: delivery.notifiedAt?.toISOString() ?? null, lastReason: delivery.lastReason } };
    }
    const snapshot = this.publicSnapshot(row);
    if (!['reserved', 'cancelled'].includes(snapshot.state) || row.action !== 'import_media') return snapshot;
    const ticket = await manager.getRepository(AgentMediaImport).findOne({ where: { operationId: row.id, organizationId: row.organizationId } });
    if (snapshot.state === 'cancelled') return { ...snapshot, stagingHeld: ticket !== null,
      retryAfterSeconds: ticket ? Math.max(0, Math.ceil((ticket.retireAfter.getTime() - Date.now()) / 1000)) : 0 };
    return ticket ? this.mediaProgress(row, ticket) : snapshot;
  }

  private assertNotCancelled(snapshot: AgentOperationSnapshot): void {
    if (snapshot.state === 'cancelled') throw new ConflictException({ code: 'AGENT_OPERATION_CANCELLED', message: 'This operation was cancelled. Read its original state; only an explicitly new intent may start new work.' });
  }

  private mediaProgress(row: AgentOperation, ticket: AgentMediaImport): AgentOperationSnapshot {
    const identity = this.publicSnapshot(row);
    return { ...identity, action: 'import_media', state: 'processing', phase: ticket.phase === 'prepared' ? 'storing' : 'downloading',
      retryAfterSeconds: Math.max(0, Math.ceil((ticket.retireAfter.getTime() - Date.now()) / 1000)) };
  }

  async reserve(principal: AgentOperationPrincipal, input: ReserveAgentOperationDto): Promise<AgentOperationSnapshot> {
    const result = await this.databaseWork(() => this.dataSource.transaction(async manager => {
      const org = await manager.getRepository(Organization).findOne({ where: { id: principal.orgId }, lock: { mode: 'pessimistic_write' } });
      if (!org) throw new NotFoundException('Organization not found');
      await this.assertAuthority(manager, principal, input.action);
      const repo = manager.getRepository(AgentOperation);
      const where = { organizationId: principal.orgId, createdByUserId: principal.userId, apiKeyId: principal.apiKeyId };
      const previous = await repo.findOne({ where: { ...where, clientNonce: input.clientNonce } });
      if (previous) {
        if (previous.action !== input.action || previous.requestFingerprint !== input.requestFingerprint) {
          throw new ConflictException({ code: 'AGENT_OPERATION_CONFLICT', message: 'The nonce already identifies a different action or request.' });
        }
        return { reservation: await this.snapshotWithProgress(manager, previous), created: false };
      }
      const now = new Date();
      const active = await repo.count({ where: { organizationId: principal.orgId, expiresAt: MoreThan(now), result: IsNull(), cancelledAt: IsNull() } });
      const retained = await repo.count({ where: { organizationId: principal.orgId } });
      if (active >= this.config.get('AGENT_OPERATION_MAX_ACTIVE', { infer: true }) || retained >= this.config.get('AGENT_OPERATION_MAX_RETAINED', { infer: true })) {
        throw new HttpException({ code: 'AGENT_OPERATION_CAPACITY', message: 'Workspace operation capacity reached. Recover existing requests or wait for metadata retention cleanup.' }, HttpStatus.TOO_MANY_REQUESTS);
      }
      const expiresAt = new Date(now.getTime() + this.config.get('AGENT_OPERATION_TTL_SECONDS', { infer: true }) * 1000);
      const retainedUntil = new Date(now.getTime() + this.config.get('AGENT_OPERATION_RETENTION_SECONDS', { infer: true }) * 1000);
      const row = await repo.save(repo.create({ ...where, clientNonce: input.clientNonce, action: input.action,
        requestFingerprint: input.requestFingerprint, createdAt: now, expiresAt, retainedUntil }));
      return { reservation: this.publicSnapshot(row), created: true };
    }));
    if (result.created) this.logger.log('Reserved agent operation ' + result.reservation.id + ' in org ' + principal.orgId + ' for key ' + principal.apiKeyId);
    return result.reservation;
  }

  async read(principal: AgentOperationPrincipal, selector: { id: string } | { clientNonce: string }): Promise<AgentOperationSnapshot> {
    return this.databaseWork(() => this.dataSource.transaction(async manager => {
      const row = await manager.getRepository(AgentOperation).findOne({ where: {
        ...selector, organizationId: principal.orgId, createdByUserId: principal.userId, apiKeyId: principal.apiKeyId,
      } });
      if (!row) throw new NotFoundException({ code: 'AGENT_OPERATION_UNKNOWN', message: 'Operation not found for this key. No operation was created; do not blindly repeat a mutation.' });
      await this.assertAuthority(manager, principal, row.action);
      return this.snapshotWithProgress(manager, row);
    }));
  }

  /** Terminal identity update only. In-flight media ownership/charges keep their original retirement fence. */
  async cancel(principal: AgentOperationPrincipal, id: string): Promise<AgentOperationSnapshot> {
    return this.databaseWork(() => this.dataSource.transaction(async manager => {
      const org = await manager.getRepository(Organization).findOne({ where: { id: principal.orgId }, lock: { mode: 'pessimistic_write' } });
      if (!org) throw new NotFoundException('Organization not found');
      const repo = manager.getRepository(AgentOperation);
      const row = await repo.findOne({ where: { id, organizationId: principal.orgId, createdByUserId: principal.userId, apiKeyId: principal.apiKeyId }, lock: { mode: 'pessimistic_write' } });
      if (!row) throw new NotFoundException({ code: 'AGENT_OPERATION_UNKNOWN', message: 'Operation not found for this key. No operation was created; do not blindly repeat a mutation.' });
      // The action-specific scope and current role apply to cancellation/replay too.
      await this.assertAuthority(manager, principal, row.action);
      if (row.retainedUntil.getTime() <= Date.now()) throw new GoneException({ code: 'AGENT_OPERATION_EXPIRED', message: 'Operation recovery retention expired. No cancellation or replacement was created.' });
      if (row.result || row.completedAt) throw new ConflictException({ code: 'AGENT_OPERATION_COMPLETED', message: 'Completed library creation cannot be cancelled. Its original receipt and content are unchanged.' });
      if (!row.cancelledAt) {
        row.cancelledAt = new Date(Date.now());
        await repo.save(row);
        this.logger.log('Cancelled unfinished agent operation ' + row.id + ' in org ' + principal.orgId);
      }
      return this.snapshotWithProgress(manager, row);
    }));
  }

  async materializeDesign(principal: AgentOperationPrincipal, id: string, input: DesignSpec): Promise<AgentOperationSnapshot> {
    let normalized: ReturnType<typeof parseRenderableDesignSpec>;
    let fingerprint: string;
    try {
      normalized = parseRenderableDesignSpec(input);
      fingerprint = createHash('sha256').update(serializeAgentDesignRequest(normalized)).digest('hex');
    } catch (error: unknown) {
      if (error instanceof DesignSpecValidationError) throw new BadRequestException(error.message);
      throw error;
    }
    return this.databaseWork(() => this.dataSource.transaction(async manager => {
      const org = await manager.getRepository(Organization).findOne({ where: { id: principal.orgId }, lock: { mode: 'pessimistic_write' } });
      if (!org) throw new NotFoundException('Organization not found');
      await this.assertAuthority(manager, principal, 'create_design');
      const repo = manager.getRepository(AgentOperation);
      const operation = await repo.findOne({ where: { id, organizationId: principal.orgId, createdByUserId: principal.userId, apiKeyId: principal.apiKeyId }, lock: { mode: 'pessimistic_write' } });
      if (!operation) throw new NotFoundException({ code: 'AGENT_OPERATION_UNKNOWN', message: 'Reserved operation not found for this key. No content was created.' });
      if (operation.action !== 'create_design' || operation.requestFingerprint !== fingerprint) throw new ConflictException({ code: 'AGENT_OPERATION_CONFLICT', message: 'Operation does not match this normalized design request.' });
      // Completed creation survives the action deadline until receipt retention; never recreate deleted/edited content.
      const snapshot = this.publicSnapshot(operation);
      this.assertNotCancelled(snapshot);
      if (snapshot.state === 'completed') return snapshot;
      const design = await this.designs.createFromSpec(principal.orgId, principal.userId, normalized, manager);
      this.publicSnapshot(operation);
      await this.saveDesignDraft(manager, operation, design, normalized, org);
      // A long transaction must not extend the original authorization window.
      this.publicSnapshot(operation);
      operation.result = { kind: 'design', design: { id: design.id, name: design.name } };
      operation.completedAt = new Date();
      await repo.save(operation);
      this.logger.log('Completed design creation operation ' + operation.id + ' in org ' + principal.orgId);
      return this.publicSnapshot(operation);
    }));
  }

  private draftBudget(): number {
    const maximum = this.config.get('AGENT_DESIGN_DRAFT_MAX_BYTES', { infer: true });
    if (!Number.isSafeInteger(maximum) || maximum < 4096 || maximum > 1_048_576) throw new InternalServerErrorException('Design draft budget is unavailable');
    return maximum;
  }

  private async saveDesignDraft(manager: EntityManager, operation: AgentOperation, design: Design, spec: RenderableDesignSpec, org: Organization): Promise<void> {
    if (!design.canvasData || design.organizationId !== operation.organizationId || design.createdById !== operation.createdByUserId) {
      throw new InternalServerErrorException('Generated design draft is unavailable');
    }
    const body: AgentDesignDraftBody = { format: 1, sourceDesignId: design.id, spec, canvas: design.canvasData, animation: design.animationData ?? null };
    let encoded: string;
    try { encoded = serializeAgentDesignDraft(body); }
    catch (error: unknown) { if (error instanceof AgentDesignDraftError) throw new BadRequestException(error.message); throw error; }
    const maximum = this.draftBudget();
    if (Buffer.byteLength(encoded, 'utf8') > maximum) throw new BadRequestException('Generated design draft exceeds the configured byte budget');
    // Persist precisely the data that was hashed, without library object aliases
    // or custom serialization behavior. The encoder emitted this typed body.
    const persisted: unknown = JSON.parse(encoded);
    const repo = manager.getRepository(AgentDesignDraft);
    const saved = await repo.save(repo.create({ organizationId: operation.organizationId, operationId: operation.id, designId: design.id,
      snapshot: persisted as AgentDesignDraftBody, sha256: createHash('sha256').update(encoded).digest('hex'), createdAt: new Date(), expiresAt: operation.expiresAt }));
    // PostgreSQL's generated byte count includes JSONB text separators; never
    // assume the compact canonical encoding is the complete on-disk budget.
    if (!Number.isSafeInteger(saved.storedBytes) || saved.storedBytes <= 0) throw new InternalServerErrorException('Design draft accounting is unavailable');
    if (saved.storedBytes > maximum) throw new BadRequestException('Stored design draft exceeds the configured byte budget');
    const used = await this.usage.usedBytes(operation.organizationId, manager), limit = this.storageLimit(org);
    if (!Number.isSafeInteger(used) || used < 0 || !Number.isSafeInteger(limit) || limit < 0) throw new InternalServerErrorException('Design draft storage accounting is unavailable');
    if (used > limit) {
      const plan = toBillingPlan(org.plan);
      const payload: PlanLimitError = { code: PLAN_LIMIT_ERROR_CODE, kind: 'storageBytes', current: used, limit, plan, upgradePath: '/billing?suggested=' + nextTierFor(plan) };
      throw new ForbiddenException(payload);
    }
    this.logger.log('Stored immutable design draft for operation ' + operation.id + ' in org ' + operation.organizationId);
  }

  /** Private server consumer only. No route exposes a draft or accepts caller-supplied snapshot JSON. */
  async readDesignDraft(principal: AgentOperationPrincipal, id: string, transaction?: EntityManager): Promise<AgentDesignDraftSnapshot> {
    if (transaction && !transaction.queryRunner?.isTransactionActive) throw new InternalServerErrorException('Draft reads require an active supplied transaction');
    const read = async (manager: EntityManager): Promise<AgentDesignDraftSnapshot> => {
      await this.assertAuthority(manager, principal, 'create_design');
      const operation = await manager.getRepository(AgentOperation).findOne({ where: { id, organizationId: principal.orgId, createdByUserId: principal.userId, apiKeyId: principal.apiKeyId }, lock: { mode: 'pessimistic_read' } });
      if (!operation) throw new NotFoundException('Design draft is unavailable');
      const snapshot = this.publicSnapshot(operation); this.assertNotCancelled(snapshot);
      if (snapshot.state !== 'completed' || snapshot.action !== 'create_design') throw new ConflictException('A completed design creation identity is required');
      const draft = await manager.getRepository(AgentDesignDraft).findOne({ where: { organizationId: principal.orgId, operationId: id }, lock: { mode: 'pessimistic_read' } });
      if (!draft) throw new ConflictException('The original immutable draft is unavailable. Explicitly create a new draft; no snapshot was reconstructed.');
      if (draft.expiresAt.getTime() <= Date.now()) throw new GoneException('The temporary design draft expired. Its normal library design was not removed.');
      if (draft.designId !== snapshot.result.design.id || draft.expiresAt.getTime() !== operation.expiresAt.getTime()
        || draft.storedBytes <= 0 || !Number.isSafeInteger(draft.storedBytes) || draft.storedBytes > this.draftBudget()
        || createHash('sha256').update(serializeAgentDesignDraft(draft.snapshot)).digest('hex') !== draft.sha256) {
        throw new InternalServerErrorException('Immutable design draft integrity is unavailable');
      }
      return { operationId: id, sourceDesignId: draft.designId, sha256: draft.sha256, storedBytes: draft.storedBytes,
        expiresAt: draft.expiresAt.toISOString(), body: draft.snapshot };
    };
    return this.databaseWork(() => transaction ? read(transaction) : this.dataSource.transaction(read));
  }

  /** Bounded system enumeration; every lock/deletion is re-scoped to its tenant. No library deletion. */
  async prunePublicationPlans(): Promise<void> {
    const repo = this.dataSource.getRepository(AgentPublicationPlan);
    const rows = await repo.find({ where: { expiresAt: LessThanOrEqual(new Date()) },
      select: { id: true, organizationId: true }, order: { expiresAt: 'ASC', id: 'ASC' },
      take: this.config.get('AGENT_OPERATION_SWEEP_BATCH_SIZE', { infer: true }) });
    for (const candidate of rows) {
      const removed = await this.databaseWork(() => this.dataSource.transaction(async manager => {
        await manager.getRepository(Organization).findOne({ where: { id: candidate.organizationId }, lock: { mode: 'pessimistic_write' } });
        await manager.getRepository(AgentOperation).findOne({ where: { id: candidate.id, organizationId: candidate.organizationId }, lock: { mode: 'pessimistic_write' } });
        return manager.getRepository(AgentPublicationPlan).delete({ id: candidate.id, organizationId: candidate.organizationId, expiresAt: LessThanOrEqual(new Date()) });
      }));
      if (removed.affected) this.logger.log('Expired publication plan ' + candidate.id + ' in org ' + candidate.organizationId);
    }
  }

  /** Bounded system enumeration; every lock/deletion is re-scoped to its tenant. No library deletion. */
  async pruneDesignDrafts(): Promise<void> {
    const now = new Date(), repo = this.dataSource.getRepository(AgentDesignDraft);
    const rows: DesignDraftExpiryCandidate[] = await repo.find({ where: { expiresAt: LessThanOrEqual(now) },
      select: { organizationId: true, operationId: true, expiresAt: true },
      order: { expiresAt: 'ASC' }, take: this.config.get('AGENT_OPERATION_SWEEP_BATCH_SIZE', { infer: true }) });
    for (const candidate of rows) {
      const removed = await this.databaseWork(() => this.dataSource.transaction(async manager => {
        await manager.getRepository(Organization).findOne({ where: { id: candidate.organizationId }, lock: { mode: 'pessimistic_write' } });
        await manager.getRepository(AgentOperation).findOne({ where: { id: candidate.operationId, organizationId: candidate.organizationId }, lock: { mode: 'pessimistic_write' } });
        const drafts = manager.getRepository(AgentDesignDraft);
        const current: DesignDraftExpiryCandidate | null = await drafts.findOne({ where: { operationId: candidate.operationId, organizationId: candidate.organizationId },
          select: { organizationId: true, operationId: true, expiresAt: true }, lock: { mode: 'pessimistic_write' } });
        if (!current || current.expiresAt.getTime() > Date.now()) return { affected: 0 };
        // Bounded plan pruning may lag this draft. Keep its ownership pin and
        // let the next sweep drain it; the deferred FK remains the race fence.
        const pins = await manager.getRepository(AgentPublicationPlan).count({ where: { organizationId: candidate.organizationId, draftOperationId: candidate.operationId } });
        if (pins > 0) return { affected: 0 };
        return drafts.delete({ operationId: current.operationId, organizationId: current.organizationId, expiresAt: LessThanOrEqual(now) });
      }));
      if (removed.affected) this.logger.log('Expired immutable design draft for operation ' + candidate.operationId + ' in org ' + candidate.organizationId);
    }
  }

  private storageLimit(org: Organization): number {
    const maximum = effectiveLimitsFor(org, this.softwareRights).maxStorage;
    return maximum >= Number.MAX_SAFE_INTEGER / (1024 * 1024) ? Number.MAX_SAFE_INTEGER : maximum * 1024 * 1024;
  }

  private async lockedMediaOperation(manager: EntityManager, principal: AgentOperationPrincipal, id: string, fingerprint: string) {
    const org = await manager.getRepository(Organization).findOne({ where: { id: principal.orgId }, lock: { mode: 'pessimistic_write' } });
    if (!org) throw new NotFoundException('Organization not found');
    await this.assertAuthority(manager, principal, 'import_media');
    const operation = await manager.getRepository(AgentOperation).findOne({ where: { id, organizationId: principal.orgId, createdByUserId: principal.userId, apiKeyId: principal.apiKeyId }, lock: { mode: 'pessimistic_write' } });
    if (!operation) throw new NotFoundException({ code: 'AGENT_OPERATION_UNKNOWN', message: 'Reserved media operation not found for this key. No media was created.' });
    if (operation.action !== 'import_media' || operation.requestFingerprint !== fingerprint) throw new ConflictException({ code: 'AGENT_OPERATION_CONFLICT', message: 'Operation does not match this normalized media request.' });
    this.assertNotCancelled(this.publicSnapshot(operation));
    return { org, operation };
  }

  private async currentTicket(manager: EntityManager, principal: AgentOperationPrincipal, ticket: AgentMediaImport): Promise<AgentMediaImport> {
    const current = await manager.getRepository(AgentMediaImport).findOne({ where: { id: ticket.id, organizationId: principal.orgId, operationId: ticket.operationId }, lock: { mode: 'pessimistic_write' } });
    if (!current || current.expiresAt.getTime() <= Date.now()) throw new ConflictException({ code: 'AGENT_MEDIA_ATTEMPT_EXPIRED', message: 'Media attempt changed or expired. Recover the operation; no replacement was committed.' });
    return current;
  }

  /** Drop the lease and transfer orphan-byte ownership to persistent cleanup in the same transaction. */
  private async releaseMediaImport(manager: EntityManager, ticket: AgentMediaImport): Promise<void> {
    await manager.getRepository(AgentMediaImport).delete({ id: ticket.id, organizationId: ticket.organizationId });
    if (ticket.contentId) await retireMediaContentIfOrphan(manager, ticket.organizationId, ticket.contentId);
  }

  async materializeMedia(principal: AgentOperationPrincipal, id: string, input: AgentMediaImportRequest): Promise<AgentOperationSnapshot> {
    let normalized: ReturnType<typeof parseAgentMediaImport>;
    try { normalized = parseAgentMediaImport(input); }
    catch (error: unknown) { if (error instanceof AgentMediaInputError) throw new BadRequestException(error.message); throw error; }
    const fingerprint = createHash('sha256').update(serializeAgentMediaRequest(normalized)).digest('hex');
    const hasSlot = this.mediaInFlight < this.config.get('AGENT_MEDIA_LOCAL_CONCURRENCY', { infer: true });
    if (hasSlot) this.mediaInFlight++;
    try {
      const admission = await this.databaseWork(() => this.dataSource.transaction<MediaAdmission>(async manager => {
        const { org, operation } = await this.lockedMediaOperation(manager, principal, id, fingerprint);
        if (operation.result) return { snapshot: this.publicSnapshot(operation) };
        const repo = manager.getRepository(AgentMediaImport);
        const prior = await repo.findOne({ where: { operationId: id, organizationId: principal.orgId }, lock: { mode: 'pessimistic_write' } });
        if (prior && prior.retireAfter.getTime() > Date.now()) return { snapshot: this.mediaProgress(operation, prior) };
        if (!hasSlot) throw new HttpException({ code: 'AGENT_MEDIA_BUSY', message: 'This API process is at its image import capacity. Recover existing operations before starting more work.' }, HttpStatus.TOO_MANY_REQUESTS);
        if (prior) await this.releaseMediaImport(manager, prior);
        const pending = await repo.count({ where: { organizationId: principal.orgId } });
        if (pending >= this.config.get('AGENT_MEDIA_MAX_PENDING_PER_ORG', { infer: true })) throw new HttpException({ code: 'AGENT_MEDIA_BUSY', message: 'Workspace already has pending image imports. Recover existing operations or wait for staged cleanup.' }, HttpStatus.TOO_MANY_REQUESTS);
        const available = this.storageLimit(org) - await this.usage.usedBytes(principal.orgId, manager);
        const reservedBytes = Math.min(available, this.config.get('AGENT_MEDIA_MAX_STORED_BYTES', { infer: true }));
        if (!Number.isSafeInteger(reservedBytes) || reservedBytes <= 0) throw new ForbiddenException({ code: MEDIA_ERROR_CODES.STORAGE_QUOTA_EXCEEDED, message: 'Workspace has no capacity for image staging.' });
        const expiresAt = new Date(Math.min(operation.expiresAt.getTime(), Date.now() + this.config.get('AGENT_MEDIA_ATTEMPT_TTL_SECONDS', { infer: true }) * 1000));
        const ticket = await repo.save(repo.create({ id: randomUUID(), organizationId: principal.orgId, operationId: id,
          phase: 'downloading', reservedBytes, contentId: null, expiresAt,
          retireAfter: new Date(expiresAt.getTime() + this.config.get('AGENT_MEDIA_PUT_TIMEOUT_MS', { infer: true })) }));
        this.logger.log('Admitted media import ' + ticket.id + ' in org ' + principal.orgId);
        return { ticket };
      }));
      if ('snapshot' in admission) return admission.snapshot;
      const ticket = admission.ticket;
      const image = await this.mediaLoader.load(normalized, ticket.reservedBytes, ticket.expiresAt);
      const prepared = await this.databaseWork(() => this.dataSource.transaction<PreparedMedia>(async manager => {
        const { org } = await this.lockedMediaOperation(manager, principal, id, fingerprint);
        const current = await this.currentTicket(manager, principal, ticket);
        if (current.phase !== 'downloading') throw new ConflictException('Media attempt is already prepared');
        const contents = manager.getRepository(MediaContent);
        // Separate immutable identity from legacy source/URL hashes. Dedup is
        // exclusively by the verified canonical bytes within this organization.
        const checksumSha256 = createHash('sha256').update('vewport-immutable-png-v1\0').update(image.sha256).digest('hex');
        let content = await contents.findOne({ where: { organizationId: principal.orgId, checksumSha256 }, lock: { mode: 'pessimistic_write' } });
        const reused = content !== null;
        if (content && (!content.isImmutable || content.immutableSha256 !== image.sha256 || content.status !== 'ready')) throw new ConflictException('Matching image bytes are still staged or unavailable. Recover after cleanup.');
        if (!content) {
          const contentId = randomUUID();
          content = await contents.save(contents.create({ id: contentId, organizationId: principal.orgId, checksumSha256,
            isImmutable: true, immutableSha256: image.sha256, storageKey: 'org/' + principal.orgId + '/media/' + contentId + '.png',
            mimeType: 'image/png', fileSize: image.buffer.length, width: image.width, height: image.height, duration: null,
            widgetBundleKeys: null, widgetBundleEntryKey: null, widgetBundleBytesKnown: true, thumbnailUrl: null,
            renditions: [], hlsManifestKey: null, transcodeStatus: 'pending', optimizedVariants: null,
            status: 'processing', lastReferencedAt: new Date() }));
        }
        current.phase = 'prepared'; current.contentId = content.id; current.reservedBytes = 0;
        await manager.getRepository(AgentMediaImport).save(current);
        if (await this.usage.usedBytes(principal.orgId, manager) > this.storageLimit(org)) throw new ForbiddenException({ code: MEDIA_ERROR_CODES.STORAGE_QUOTA_EXCEEDED, message: 'Workspace storage changed during import; no image was stored.' });
        return { content, reused };
      }));
      if (!prepared.reused) {
        await this.databaseWork(() => this.dataSource.transaction(async manager => {
          await this.lockedMediaOperation(manager, principal, id, fingerprint);
          const current = await this.currentTicket(manager, principal, ticket);
          if (current.phase !== 'prepared' || current.contentId !== prepared.content.id) throw new ConflictException('Media storage ownership changed');
        }));
        await this.mediaLoader.store(prepared.content.storageKey, image.buffer, ticket.expiresAt);
      }
      return await this.databaseWork(() => this.dataSource.transaction(async manager => {
        const { org, operation } = await this.lockedMediaOperation(manager, principal, id, fingerprint);
        if (operation.result) return this.publicSnapshot(operation);
        const current = await this.currentTicket(manager, principal, ticket);
        if (current.phase !== 'prepared' || current.contentId !== prepared.content.id) throw new ConflictException('Media attachment ownership changed');
        const contents = manager.getRepository(MediaContent);
        const content = await contents.findOne({ where: { id: prepared.content.id, organizationId: principal.orgId }, lock: { mode: 'pessimistic_write' } });
        if (!content?.isImmutable || content.immutableSha256 !== image.sha256) throw new ConflictException('Immutable image revision is unavailable');
        content.status = 'ready'; content.lastReferencedAt = new Date(); await contents.save(content);
        const asset = await this.media.createImmutableImportEntry(manager, principal.orgId, principal.userId, content, operation.id, normalized.name);
        if (await this.usage.usedBytes(principal.orgId, manager) > this.storageLimit(org)) throw new ForbiddenException({ code: MEDIA_ERROR_CODES.STORAGE_QUOTA_EXCEEDED, message: 'Workspace storage changed before image attachment.' });
        this.publicSnapshot(operation);
        operation.result = { kind: 'media', media: { id: asset.id, name: asset.originalName, mediaType: asset.mediaType, width: asset.width, height: asset.height }, sha256: image.sha256, sizeBytes: content.fileSize };
        operation.completedAt = new Date();
        await manager.getRepository(AgentOperation).save(operation);
        if (current.expiresAt.getTime() <= Date.now()) throw new ConflictException({ code: 'AGENT_MEDIA_ATTEMPT_EXPIRED', message: 'Media attempt expired during attachment; the transaction was rolled back.' });
        await manager.getRepository(AgentMediaImport).delete({ id: current.id, organizationId: principal.orgId });
        this.logger.log('Completed immutable media operation ' + operation.id + ' in org ' + principal.orgId);
        return this.publicSnapshot(operation);
      }));
    } finally { if (hasSlot) this.mediaInFlight--; }
  }

  /** Cross-org enumeration is bounded; every subsequent lock/mutation carries the candidate org. */
  async expireMediaImports(): Promise<void> {
    const rows = await this.dataSource.getRepository(AgentMediaImport).find({ where: { retireAfter: LessThanOrEqual(new Date()) },
      order: { retireAfter: 'ASC' }, take: this.config.get('AGENT_OPERATION_SWEEP_BATCH_SIZE', { infer: true }) });
    for (const candidate of rows) {
      await this.databaseWork(() => this.dataSource.transaction(async manager => {
        await manager.getRepository(Organization).findOne({ where: { id: candidate.organizationId }, lock: { mode: 'pessimistic_write' } });
        await manager.getRepository(AgentOperation).findOne({ where: { id: candidate.operationId, organizationId: candidate.organizationId }, lock: { mode: 'pessimistic_write' } });
        const row = await manager.getRepository(AgentMediaImport).findOne({ where: { id: candidate.id, organizationId: candidate.organizationId }, lock: { mode: 'pessimistic_write' } });
        if (!row || row.retireAfter.getTime() > Date.now()) return;
        await this.releaseMediaImport(manager, row);
        this.logger.log('Retired staged media import ' + row.id + ' in org ' + row.organizationId);
      }));
    }
  }

  /** Bounded maintenance: normal library content is independent; unresolved import ownership prevents pruning. */
  async pruneReservations(): Promise<void> {
    const repo = this.dataSource.getRepository(AgentOperation);
    const now = new Date();
    // Indefinitely pinned rows cannot occupy the oldest batch forever. Select
    // eligible candidates first, then recheck every pin under the scoped locks.
    const rows = await repo.createQueryBuilder('operation')
      .leftJoin(AgentMediaImport, 'media_pin', 'media_pin.operationId = operation.id AND media_pin.organizationId = operation.organizationId')
      .leftJoin(AgentPublicationPlan, 'draft_pin', 'draft_pin.draftOperationId = operation.id AND draft_pin.organizationId = operation.organizationId')
      .leftJoin(AgentPublicationPlan, 'restore_pin', 'restore_pin.sourcePublicationOperationId = operation.id AND restore_pin.organizationId = operation.organizationId')
      .leftJoin(AgentPublicationDelivery, 'delivery_pin', 'delivery_pin.operationId = operation.id AND delivery_pin.organizationId = operation.organizationId AND delivery_pin.state <> :notified', { notified: 'notified' })
      .where('operation.retainedUntil <= :now', { now })
      .andWhere('media_pin.id IS NULL').andWhere('draft_pin.id IS NULL').andWhere('restore_pin.id IS NULL').andWhere('delivery_pin.operationId IS NULL')
      .orderBy('operation.retainedUntil', 'ASC').addOrderBy('operation.id', 'ASC')
      .take(this.config.get('AGENT_OPERATION_SWEEP_BATCH_SIZE', { infer: true })).getMany();
    for (const row of rows) {
      const removed = await this.dataSource.transaction(async manager => {
        await manager.getRepository(Organization).findOne({ where: { id: row.organizationId }, lock: { mode: 'pessimistic_write' } });
        const current = await manager.getRepository(AgentOperation).findOne({ where: { id: row.id, organizationId: row.organizationId }, lock: { mode: 'pessimistic_write' } });
        if (!current || current.retainedUntil.getTime() > Date.now()) return { affected: 0 };
        if (await manager.getRepository(AgentMediaImport).count({ where: { operationId: row.id, organizationId: row.organizationId } })) return { affected: 0 };
        if (await manager.getRepository(AgentPublicationPlan).count({ where: { draftOperationId: row.id, organizationId: row.organizationId } })) return { affected: 0 };
        if (await manager.getRepository(AgentPublicationPlan).count({ where: { sourcePublicationOperationId: row.id, organizationId: row.organizationId } })) return { affected: 0 };
        const delivery = await manager.getRepository(AgentPublicationDelivery).findOne({ where: { operationId: row.id, organizationId: row.organizationId }, lock: { mode: 'pessimistic_write' } });
        if (delivery && delivery.state !== 'notified') return { affected: 0 };
        if (delivery) await manager.getRepository(AgentPublicationDelivery).delete({ operationId: row.id, organizationId: row.organizationId });
        return manager.getRepository(AgentOperation).delete({ id: row.id, organizationId: row.organizationId, retainedUntil: LessThanOrEqual(now) });
      });
      if (removed.affected) this.logger.log('Pruned expired agent reservation ' + row.id + ' in org ' + row.organizationId);
    }
  }
}
