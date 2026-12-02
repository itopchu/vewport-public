import { ConflictException, ForbiddenException, GoneException, InternalServerErrorException, Logger, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { SystemRole } from '@vewport/shared-types';
import type {
  AgentOperationSnapshot, AgentPublicationPlanReview, AgentPublicationAutoWrapAdmission,
  PublicationResourceRef, PublicationRevisionRef,
} from '@vewport/shared-types';
import type { DataSource, EntityManager } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import type { CompositionsService } from '../../compositions/compositions.service';
import { Design } from '../../designs/entities/design.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import { PlaylistItem } from '../../playlists/entities/playlist-item.entity';
import { Screen } from '../../screens/entities/screen.entity';
import type { ScreensService } from '../../screens/screens.service';
import { User } from '../../users/entities/user.entity';
import type { AgentOperationsService, AgentOperationPrincipal } from '../agent-operations.service';
import { AgentPublicationExecutionsService } from '../agent-publication-executions.service';
import type { AgentPublicationPlansService } from '../agent-publication-plans.service';
import type { PublicationRevisionsService } from '../publication-revisions.service';
import { AgentDesignDraft } from '../entities/agent-design-draft.entity';
import { AgentOperation } from '../entities/agent-operation.entity';
import { AgentPublicationCommit } from '../entities/agent-publication-commit.entity';
import { AgentPublicationDecision } from '../entities/agent-publication-decision.entity';
import { AgentPublicationDelivery } from '../entities/agent-publication-delivery.entity';
import { AgentPublicationPlan } from '../entities/agent-publication-plan.entity';
import { PublicationResourceRevision } from '../entities/publication-resource-revision.entity';

const NOW = Date.parse('2030-01-01T12:00:00.000Z');
const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const KEY = '33333333-3333-4333-8333-333333333333';
const OP = 'a4444444-4444-4444-8444-444444444444';
const DRAFT = '55555555-5555-4555-8555-555555555555';
const SCREEN = '66666666-6666-4666-8666-666666666666';
const DESIGN = '77777777-7777-4777-8777-777777777777';
const APPROVAL = 'b8888888-8888-4888-8888-888888888888';
const REVIEWER = '99999999-9999-4999-8999-999999999999';
const BASE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PLAYLIST = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const COMPOSITION = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OTHER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const principal: AgentOperationPrincipal = { orgId: ORG, userId: USER, apiKeyId: KEY };
type Lookup = { where: Record<string, unknown>; take?: number };
function json<T>(value: T): T { const parsed: unknown = JSON.parse(JSON.stringify(value)); return parsed as T; }
function matches(row: object, where: Record<string, unknown>): boolean {
  const values = row as Record<string, unknown>;
  return Object.entries(where).every(([key, value]) => values[key] === value);
}
function copyOperation(row: AgentOperation): AgentOperation {
  return Object.assign(new AgentOperation(), row, { result: row.result ? json(row.result) : null,
    createdAt: new Date(row.createdAt.getTime()), expiresAt: new Date(row.expiresAt.getTime()), retainedUntil: new Date(row.retainedUntil.getTime()),
    completedAt: row.completedAt ? new Date(row.completedAt.getTime()) : null, cancelledAt: row.cancelledAt ? new Date(row.cancelledAt.getTime()) : null });
}
function ref(kind: PublicationRevisionRef['kind'], resourceId: string, revision = '1'): PublicationRevisionRef {
  return { kind, resourceId, revision, incarnationId: OTHER };
}

/** Domain seams create owned rows; the real execution service controls their aggregate and rollback. */
function fixture() {
  const makeOperation = (id: string): AgentOperation => Object.assign(new AgentOperation(), {
    id, organizationId: ORG, createdByUserId: USER, apiKeyId: KEY, clientNonce: OTHER,
    action: id === OP ? 'publish' : 'create_design', requestFingerprint: 'a'.repeat(64),
    result: id === OP ? null : { kind: 'design', design: { id: DESIGN, name: 'Owned design' } },
    createdAt: new Date(NOW - 1000), expiresAt: new Date(NOW + 60 * 60_000), retainedUntil: new Date(NOW + 7 * 86_400_000),
    completedAt: id === OP ? null : new Date(NOW - 500), cancelledAt: null,
  });
  const org: Organization = Object.assign(new Organization(), { id: ORG, suspendedAt: null });
  const issuer = Object.assign(new User(), { id: USER, systemRole: SystemRole.USER });
  const canvas: AgentPublicationPlanReview['body']['canvas'] = {
    version: 1, width: 640, height: 360, backgroundColor: 'transparent', canvasJSON: { objects: [] },
    layerConfig: [], animationConfig: {}, metadata: { engineVersion: '1.0.0', lastModified: new Date(NOW).toISOString() },
  };
  const design: Design = Object.assign(new Design(), { id: DESIGN, organizationId: ORG, createdById: USER,
    width: 640, height: 360, disabledAt: null, canvasData: json(canvas) });
  const draft = Object.assign(new AgentDesignDraft(), { organizationId: ORG, operationId: DRAFT, designId: DESIGN });
  const plan: AgentPublicationPlan = Object.assign(new AgentPublicationPlan(), {
    id: OP, organizationId: ORG, createdByUserId: USER, apiKeyId: KEY, draftOperationId: DRAFT, screenId: SCREEN,
    draftSha256: 'b'.repeat(64), contextSha256: 'c'.repeat(64), createdAt: new Date(NOW - 500), expiresAt: new Date(NOW + 30 * 60_000),
    context: { capturedAt: new Date(NOW - 500).toISOString(),
      target: { id: SCREEN, name: 'Owned screen', slug: 'owned-screen', width: 640, height: 360 },
      priorAssignment: { playlistId: BASE, groupId: null, kioskAppId: null },
      effective: { kind: 'playlist', referenceId: BASE, fingerprint: 'd'.repeat(64), nextBoundaryAt: null },
      revisions: [ref('organization', ORG), ref('screen', SCREEN), ref('design', DESIGN), ref('playlist', BASE)] },
  });
  const decision: AgentPublicationDecision = Object.assign(new AgentPublicationDecision(), {
    id: APPROVAL, organizationId: ORG, planId: OP, reviewerUserId: REVIEWER,
    decision: 'approved', sequence: 1, expiresAt: new Date(NOW + 10 * 60_000),
  });
  const review: AgentPublicationPlanReview = {
    id: OP, state: 'prepared', createdAt: plan.createdAt.toISOString(), expiresAt: plan.expiresAt.toISOString(),
    draft: { operationId: DRAFT, sourceDesignId: DESIGN, sha256: plan.draftSha256, expiresAt: plan.expiresAt.toISOString() },
    reviewPath: '/v1/agent/publication-reviews/' + OP,
    reviewUrl: 'https://dashboard.fixture.invalid/agent/publications/' + OP,
    context: { capturedAt: plan.context.capturedAt, target: plan.context.target, priorAssignment: plan.context.priorAssignment, effective: plan.context.effective },
    body: { format: 1, sourceDesignId: DESIGN, spec: { name: 'Owned design', width: 640, height: 360, blocks: [{ type: 'body', text: 'Owned text' }] }, canvas: json(canvas), animation: null },
  };
  let state = {
    operations: [makeOperation(OP), makeOperation(DRAFT)],
    playlists: [{ id: BASE, organizationId: ORG }], compositions: [] as Array<{ id: string; organizationId: string }>,
    items: [] as PlaylistItem[], commits: [] as AgentPublicationCommit[], deliveries: [] as AgentPublicationDelivery[],
    binding: BASE as string | null, revisions: json(plan.context.revisions),
  };
  const controls = { authority: null as Error | null, review: null as Error | null, fence: null as Error | null,
    planPresent: true, commitStoredBytes: undefined as number | undefined, failTransaction: false, active: false };
  const settings: Record<string, number | boolean> = { AGENT_PUBLICATION_EXECUTION_ENABLED: true,
    AGENT_PUBLICATION_MAX_COMMIT_BYTES: 131_072, AGENT_PUBLICATION_MAX_REFERENCES: 16 };
  const trace: string[] = [];
  const orgRepo = { findOne: jest.fn(async ({ where }: Lookup) => {
    trace.push('lock:org');
    return where.id === ORG ? org : where.id === OTHER ? Object.assign(new Organization(), { id: OTHER, suspendedAt: null }) : null;
  }) };
  const opRepo = {
    findOne: jest.fn(async ({ where }: Lookup) => {
      trace.push(where.id === OP ? 'lock:operation' : 'lock:draft-operation');
      const row = state.operations.find(value => matches(value, where)); return row ? copyOperation(row) : null;
    }),
    save: jest.fn(async (row: AgentOperation) => {
      trace.push('save:operation'); const index = state.operations.findIndex(value => value.id === row.id && value.organizationId === row.organizationId);
      if (index < 0) throw new Error('Unexpected operation creation'); state.operations[index] = copyOperation(row); return copyOperation(row);
    }),
  };
  const planRepo = { findOne: jest.fn(async ({ where }: Lookup) => { trace.push('lock:plan'); return controls.planPresent && matches(plan, where) ? plan : null; }) };
  const decisionRepo = { findOne: jest.fn(async ({ where }: Lookup) => { trace.push('lock:decision'); return matches(decision, where) ? decision : null; }) };
  const draftRepo = { findOne: jest.fn(async ({ where }: Lookup) => { trace.push('lock:draft'); return matches(draft, where) ? draft : null; }) };
  const designRepo = { findOne: jest.fn(async ({ where }: Lookup) => { trace.push('lock:design'); return matches(design, where) ? design : null; }) };
  const userRepo = { findOne: jest.fn(async ({ where }: Lookup) => { trace.push('lock:issuer'); return matches(issuer, where) ? issuer : null; }) };
  const itemRepo = { find: jest.fn(async ({ where }: Lookup) => {
    trace.push('read:programme');
    const parent = where.playlist;
    if (!parent || typeof parent !== 'object' || !('organizationId' in parent) || parent.organizationId !== ORG) return [];
    return state.items.filter(row => row.playlistId === where.playlistId);
  }) };
  const revisionRepo = { find: jest.fn(async ({ where, take }: Lookup) => {
    trace.push('read:post-revisions');
    return where.organizationId === ORG ? state.revisions.slice(0, take).map(row => ({ resourceKind: row.kind, resourceId: row.resourceId })) : [];
  }) };
  const commitRepo = {
    create: jest.fn((value: Partial<AgentPublicationCommit>) => Object.assign(new AgentPublicationCommit(), value)),
    save: jest.fn(async (row: AgentPublicationCommit) => {
      trace.push('save:commit'); const copy = Object.assign(new AgentPublicationCommit(), row, {
        record: json(row.record), createdAt: new Date(row.createdAt.getTime()), storedBytes: controls.commitStoredBytes ?? Buffer.byteLength(JSON.stringify(row.record)),
      }); state.commits.push(copy); return copy;
    }),
  };
  const deliveryRepo = {
    create: jest.fn((value: Partial<AgentPublicationDelivery>) => Object.assign(new AgentPublicationDelivery(), value)),
    save: jest.fn(async (row: AgentPublicationDelivery) => { trace.push('save:delivery'); state.deliveries.push(row); return row; }),
  };
  const repositories = new Map<unknown, unknown>([
    [Organization, orgRepo], [AgentOperation, opRepo], [AgentPublicationPlan, planRepo], [AgentPublicationDecision, decisionRepo],
    [AgentDesignDraft, draftRepo], [Design, designRepo], [User, userRepo], [PlaylistItem, itemRepo],
    [PublicationResourceRevision, revisionRepo], [AgentPublicationCommit, commitRepo], [AgentPublicationDelivery, deliveryRepo],
  ]);
  const manager = { queryRunner: { isTransactionActive: true }, getRepository: (target: unknown): unknown => {
    if (!repositories.has(target)) throw new Error('Unexpected executor repository'); return repositories.get(target);
  } } as unknown as EntityManager;
  const transaction = jest.fn(async <T>(isolation: string, run: (value: EntityManager) => Promise<T>): Promise<T> => {
    expect(isolation).toBe('REPEATABLE READ');
    const before = { ...state, operations: state.operations.map(copyOperation), playlists: json(state.playlists), compositions: json(state.compositions),
      items: state.items.map(row => Object.assign(new PlaylistItem(), row)), revisions: json(state.revisions),
      commits: state.commits.map(row => Object.assign(new AgentPublicationCommit(), row, { record: json(row.record), createdAt: new Date(row.createdAt.getTime()) })),
      deliveries: state.deliveries.map(row => Object.assign(new AgentPublicationDelivery(), row, { nextAttemptAt: new Date(row.nextAttemptAt.getTime()), createdAt: new Date(row.createdAt.getTime()), notifiedAt: row.notifiedAt ? new Date(row.notifiedAt.getTime()) : null })) };
    controls.active = true; trace.push('begin');
    try { const result = await run(manager); if (controls.failTransaction) throw new Error('PRIVATE_EXECUTION_COMMIT_MARKER'); trace.push('commit'); return result; }
    catch (error: unknown) { state = before; trace.push('rollback'); throw error; }
    finally { controls.active = false; }
  });
  const assertAuthority = jest.fn(async (_manager: EntityManager, _principal: AgentOperationPrincipal, _action: string): Promise<void> => {
    trace.push('authority'); if (controls.authority) throw controls.authority;
  });
  const snapshotWithProgress = jest.fn(async (_manager: EntityManager, operation: AgentOperation): Promise<AgentOperationSnapshot> => {
    trace.push('snapshot');
    if (operation.result?.kind !== 'publication' || !operation.completedAt) throw new Error('Snapshot requires committed aggregate');
    const delivery = state.deliveries.find(row => row.operationId === operation.id && row.organizationId === operation.organizationId);
    if (!delivery) throw new Error('Snapshot requires durable delivery ownership');
    return { id: operation.id, clientNonce: operation.clientNonce, action: 'publish', requestFingerprint: operation.requestFingerprint,
      createdAt: operation.createdAt.toISOString(), expiresAt: operation.expiresAt.toISOString(), retainedUntil: operation.retainedUntil.toISOString(),
      state: 'completed', completedAt: operation.completedAt.toISOString(), result: json(operation.result),
      delivery: { state: delivery.state, attempts: delivery.attempts, lastReason: delivery.lastReason, nextAttemptAt: delivery.nextAttemptAt.toISOString(), notifiedAt: null } };
  });
  const readReview = jest.fn(async (_orgId: string, _reviewer: string, _id: string, _manager: EntityManager, _fence: string) => {
    trace.push('review:deferred'); if (controls.review) throw controls.review; return review;
  });
  const storage = jest.fn(async (_manager: EntityManager, _org: Organization): Promise<void> => { trace.push('storage'); });
  const lockExpected = jest.fn(async (_orgId: string, _refs: readonly PublicationRevisionRef[], _manager: EntityManager): Promise<void> => {
    trace.push('fence'); if (controls.fence) throw controls.fence;
  });
  const readMany = jest.fn(async (_orgId: string, references: readonly PublicationResourceRef[], _manager: EntityManager) => references.map(reference => {
    const row = state.revisions.find(value => value.kind === reference.kind && value.resourceId === reference.resourceId);
    if (!row) throw new Error('Missing fixture generation'); return json(row);
  }));
  const wrapping: AgentPublicationAutoWrapAdmission = { expectedCompositionId: null };
  const prepareWrap = jest.fn(async (_design: Design, _manager: EntityManager) => { trace.push('lock:wrapper'); return wrapping; });
  const findScreen = jest.fn(async (_orgId: string, _screenId: string, _ownership: unknown, _manager: EntityManager) => {
    trace.push('lock:screen'); return Object.assign(new Screen(), { id: SCREEN, organizationId: ORG, currentPlaylistId: state.binding });
  });
  const publish = jest.fn(async (_orgId: string, _screenId: string, _content: { designId?: string | null }, _user: string,
    _ownership: unknown, _manager: EntityManager, _wrapping: AgentPublicationAutoWrapAdmission) => {
    trace.push('binding-write');
    expect(controls.active).toBe(true);
    state.playlists.push({ id: PLAYLIST, organizationId: ORG }); state.compositions.push({ id: COMPOSITION, organizationId: ORG });
    state.items.push(Object.assign(new PlaylistItem(), { id: OTHER, playlistId: PLAYLIST, compositionId: COMPOSITION }));
    state.binding = PLAYLIST;
    state.revisions = state.revisions.map(row => row.kind === 'screen' ? { ...row, revision: '2' } : row);
    state.revisions.push(ref('playlist', PLAYLIST, '2'), ref('composition', COMPOSITION));
    return Object.assign(new Screen(), { id: SCREEN, organizationId: ORG, currentPlaylistId: PLAYLIST });
  });
  const notify = jest.fn(async (): Promise<void> => { throw new Error('Execution must not perform notification I/O'); });
  const service = new AgentPublicationExecutionsService(
    { transaction } as unknown as DataSource,
    { get: (key: string) => settings[key] } as unknown as ConfigService<EnvConfig, true>,
    { assertAuthority, snapshotWithProgress } as unknown as AgentOperationsService,
    { review: readReview, assertStorageBudget: storage } as unknown as AgentPublicationPlansService,
    { lockExpected, readMany } as unknown as PublicationRevisionsService,
    { findOne: findScreen, publishContentToScreen: publish, notifyCommittedPublication: notify } as unknown as ScreensService,
    { prepareAutoDesignPublication: prepareWrap } as unknown as CompositionsService,
  );
  return { service, state: () => state, get operation() { return state.operations[0]; }, org, plan, decision, design, review, controls, settings, trace,
    transaction, manager, opRepo, planRepo, decisionRepo, draftRepo, designRepo, userRepo, itemRepo, revisionRepo, commitRepo, deliveryRepo,
    assertAuthority, snapshotWithProgress, readReview, storage, lockExpected, readMany, wrapping, prepareWrap, findScreen, publish, notify };
}

function expectUnchanged(f: ReturnType<typeof fixture>): void {
  expect(f.state().binding).toBe(BASE);
  expect(f.state().playlists.map(row => row.id)).toEqual([BASE]);
  expect(f.state().compositions).toEqual([]); expect(f.state().items).toEqual([]);
  expect(f.state().commits).toEqual([]); expect(f.state().deliveries).toEqual([]);
  expect(f.operation.result).toBeNull(); expect(f.operation.completedAt).toBeNull();
  expect(f.state().revisions).toEqual(f.plan.context.revisions);
  expect(f.notify).not.toHaveBeenCalled();
}

describe('Agent publication executions (owned aggregate boundary fixture)', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

  it('locks business resources before the final fence and commits assignment, receipt and durable delivery together', async () => {
    const f = fixture();
    const snapshot = await f.service.execute(principal, OP, { approvedDecisionId: APPROVAL });
    expect(snapshot).toMatchObject({ state: 'completed', action: 'publish', result: { kind: 'publication', publication: {
      state: 'committed', screenId: SCREEN, playlistId: PLAYLIST, compositionId: COMPOSITION, deliveryIntentId: OP, approvedDecisionId: APPROVAL,
    } }, delivery: { state: 'pending', attempts: 0 } });
    expect(f.trace).toEqual(['begin', 'lock:org', 'lock:operation', 'authority', 'lock:plan', 'lock:decision', 'lock:draft-operation',
      'lock:draft', 'lock:design', 'lock:issuer', 'lock:screen', 'lock:wrapper', 'review:deferred', 'fence', 'binding-write',
      'read:programme', 'read:post-revisions', 'save:operation', 'save:commit', 'save:delivery', 'storage', 'snapshot', 'commit']);
    expect(f.readReview).toHaveBeenCalledWith(ORG, REVIEWER, OP, f.manager, 'deferred');
    expect(f.lockExpected).toHaveBeenCalledWith(ORG, f.plan.context.revisions, f.manager);
    expect(f.publish).toHaveBeenCalledWith(ORG, SCREEN, { designId: DESIGN }, USER, { userId: USER, isSuperAdmin: false }, f.manager, f.wrapping);
    expect(f.state().commits[0].record).toMatchObject({ approvedDecisionId: APPROVAL, priorAssignment: { playlistId: BASE },
      afterRevisions: expect.arrayContaining([ref('screen', SCREEN, '2'), ref('playlist', PLAYLIST, '2'), ref('composition', COMPOSITION)]) });
    expect(f.state().deliveries).toHaveLength(1); expect(f.state().binding).toBe(PLAYLIST);
    expect(f.notify).not.toHaveBeenCalled();
    expect(snapshot).not.toHaveProperty('afterRevisions');
    expect(JSON.stringify(snapshot)).not.toContain('incarnationId');
  });

  it.each(['withdrawn', 'different-approval', 'cancelled', 'authority', 'reviewer-authority', 'stale-context', 'stale-fence', 'disabled'] as const)('refuses %s before assignment', async reason => {
    const f = fixture(); let approvedDecisionId = APPROVAL;
    if (reason === 'withdrawn') f.decision.decision = 'rejected';
    if (reason === 'different-approval') approvedDecisionId = OTHER;
    if (reason === 'cancelled') f.operation.cancelledAt = new Date(NOW);
    if (reason === 'authority') f.controls.authority = new ForbiddenException('Current authority refused');
    if (reason === 'reviewer-authority') f.controls.review = new ForbiddenException('Reviewer authority refused');
    if (reason === 'stale-context') f.controls.review = new ConflictException('Context changed');
    if (reason === 'stale-fence') f.controls.fence = new ConflictException('Generation changed');
    if (reason === 'disabled') f.settings.AGENT_PUBLICATION_EXECUTION_ENABLED = false;
    await expect(f.service.execute(principal, OP, { approvedDecisionId })).rejects.toMatchObject({ status: reason === 'authority' || reason === 'reviewer-authority' ? 403 : reason === 'disabled' ? 503 : 409 });
    expect(f.publish).not.toHaveBeenCalled(); expectUnchanged(f);
  });

  it.each(['operation', 'plan', 'approval', 'retention'] as const)('refuses expired %s without programme writes', async source => {
    const f = fixture();
    if (source === 'operation') f.operation.expiresAt = new Date(NOW);
    if (source === 'retention') f.operation.retainedUntil = new Date(NOW);
    if (source === 'plan') f.plan.expiresAt = new Date(NOW);
    if (source === 'approval') f.decision.expiresAt = new Date(NOW);
    await expect(f.service.execute(principal, OP, { approvedDecisionId: APPROVAL })).rejects.toBeInstanceOf(GoneException);
    expectUnchanged(f);
  });

  it('rolls back all owned rows, the completed operation and original binding when storage fails after assignment', async () => {
    const f = fixture(); const error = new ForbiddenException('Storage admission refused'); f.storage.mockRejectedValueOnce(error);
    await expect(f.service.execute(principal, OP, { approvedDecisionId: APPROVAL })).rejects.toBe(error);
    expect(f.publish).toHaveBeenCalledTimes(1); expect(f.opRepo.save).toHaveBeenCalledTimes(1);
    expect(f.commitRepo.save).toHaveBeenCalledTimes(1); expect(f.deliveryRepo.save).toHaveBeenCalledTimes(1);
    expect(f.trace.at(-1)).toBe('rollback'); expectUnchanged(f);
  });

  it.each(['references', 'stored-bytes'] as const)('rolls back assignment on post-write recovery %s overflow', async cap => {
    const f = fixture();
    if (cap === 'references') f.settings.AGENT_PUBLICATION_MAX_REFERENCES = 4;
    else { f.settings.AGENT_PUBLICATION_MAX_COMMIT_BYTES = 4096; f.controls.commitStoredBytes = 4097; }
    await expect(f.service.execute(principal, OP, { approvedDecisionId: APPROVAL })).rejects.toMatchObject({ status: 400 });
    expect(f.publish).toHaveBeenCalledTimes(1); expectUnchanged(f);
    if (cap === 'references') expect(f.readMany).not.toHaveBeenCalled();
  });

  it.each(['fence', 'storage', 'snapshot'] as const)('rechecks approval expiry after awaiting %s and rolls back any assignment', async phase => {
    const f = fixture();
    if (phase === 'fence') f.lockExpected.mockImplementationOnce(async () => { jest.setSystemTime(f.decision.expiresAt); });
    if (phase === 'storage') f.storage.mockImplementationOnce(async () => { jest.setSystemTime(f.decision.expiresAt); });
    if (phase === 'snapshot') {
      const original = f.snapshotWithProgress.getMockImplementation();
      f.snapshotWithProgress.mockImplementationOnce(async (manager, operation) => {
        if (!original) throw new Error('Missing snapshot fixture');
        const snapshot = await original(manager, operation); jest.setSystemTime(f.decision.expiresAt); return snapshot;
      });
    }
    await expect(f.service.execute(principal, OP, { approvedDecisionId: APPROVAL })).rejects.toBeInstanceOf(GoneException);
    expectUnchanged(f);
    expect(f.publish).toHaveBeenCalledTimes(phase === 'fence' ? 0 : 1);
  });

  it('recovers the exact completed receipt before old plan/approval expiry and the disabled execution flag', async () => {
    const f = fixture();
    const first = await f.service.execute(principal, OP, { approvedDecisionId: APPROVAL });
    jest.setSystemTime(NOW + 2 * 86_400_000);
    f.controls.planPresent = false; f.controls.review = new GoneException('Old plan expired');
    f.settings.AGENT_PUBLICATION_EXECUTION_ENABLED = false;
    f.planRepo.findOne.mockClear(); f.readReview.mockClear(); f.prepareWrap.mockClear(); f.lockExpected.mockClear();
    const replay = await f.service.execute(principal, OP.toUpperCase(), { approvedDecisionId: APPROVAL.toUpperCase() });
    expect(replay).toEqual(first);
    expect(f.planRepo.findOne).not.toHaveBeenCalled(); expect(f.readReview).not.toHaveBeenCalled();
    expect(f.prepareWrap).not.toHaveBeenCalled(); expect(f.lockExpected).not.toHaveBeenCalled();
    expect(f.publish).toHaveBeenCalledTimes(1); expect(f.state().commits).toHaveLength(1); expect(f.state().deliveries).toHaveLength(1);
    expect(f.assertAuthority).toHaveBeenCalledTimes(2); expect(f.notify).not.toHaveBeenCalled();
  });

  it('refuses a mismatched approval on completed replay and still checks fresh original authority', async () => {
    const f = fixture(); await f.service.execute(principal, OP, { approvedDecisionId: APPROVAL });
    await expect(f.service.execute(principal, OP, { approvedDecisionId: OTHER })).rejects.toBeInstanceOf(ConflictException);
    f.controls.authority = new ForbiddenException('Original key revoked');
    await expect(f.service.execute(principal, OP, { approvedDecisionId: APPROVAL })).rejects.toBe(f.controls.authority);
    expect(f.publish).toHaveBeenCalledTimes(1); expect(f.state().commits).toHaveLength(1);
  });

  it.each(['orgId', 'userId', 'apiKeyId'] as const)('conceals the operation from a different original %s', async field => {
    const f = fixture();
    await expect(f.service.execute({ ...principal, [field]: OTHER }, OP, { approvedDecisionId: APPROVAL })).rejects.toBeInstanceOf(NotFoundException);
    expect(f.publish).not.toHaveBeenCalled(); expectUnchanged(f);
  });

  it('sanitizes an uncertain database commit failure, retains no aggregate and reveals no raw diagnostics', async () => {
    const f = fixture(); f.controls.failTransaction = true;
    await expect(f.service.execute(principal, OP, { approvedDecisionId: APPROVAL })).rejects.toBeInstanceOf(InternalServerErrorException);
    expectUnchanged(f);
    const logged = jest.mocked(Logger.prototype.error).mock.calls.flatMap(call => call.map(value =>
      value instanceof Error ? value.stack ?? value.message : typeof value === 'string' ? value : JSON.stringify(value))).join('\n');
    expect(logged).toContain('Sanitized publication execution failure'); expect(logged).not.toContain('PRIVATE_EXECUTION_COMMIT_MARKER');
  });
});
