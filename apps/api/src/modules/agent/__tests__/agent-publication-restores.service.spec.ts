import { BadRequestException, ConflictException, ForbiddenException, GoneException, InternalServerErrorException, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { CompositionStatus, SystemRole, serializeAgentRestoreRequest } from '@vewport/shared-types';
import type { AgentOperationSnapshot, AgentPublicationCommitRecord, AgentPublicationContext, PublicationResourceRef, PublicationRevisionRef } from '@vewport/shared-types';
import type { DataSource, EntityManager } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import { Composition } from '../../compositions/entities/composition.entity';
import { Design } from '../../designs/entities/design.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import { Playlist } from '../../playlists/entities/playlist.entity';
import { PlaylistItem } from '../../playlists/entities/playlist-item.entity';
import { Screen } from '../../screens/entities/screen.entity';
import type { ScreensService } from '../../screens/screens.service';
import { User } from '../../users/entities/user.entity';
import type { AgentOperationPrincipal, AgentOperationsService } from '../agent-operations.service';
import type { AgentPublicationPlansService } from '../agent-publication-plans.service';
import { AgentPublicationRestoresService } from '../agent-publication-restores.service';
import type { PublicationPlanContextService } from '../publication-plan-context.service';
import type { PublicationRevisionsService } from '../publication-revisions.service';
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
const PUBLICATION = 'b5555555-5555-4555-8555-555555555555';
const SCREEN = '66666666-6666-4666-8666-666666666666';
const DESIGN = '77777777-7777-4777-8777-777777777777';
const BASE = '88888888-8888-4888-8888-888888888888';
const PUBLISHED = '99999999-9999-4999-8999-999999999999';
const COMPOSITION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PREVIOUS_COMPOSITION = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PREVIOUS_DESIGN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const REVIEWER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const APPROVAL = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const OTHER = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const principal: AgentOperationPrincipal = { orgId: ORG, userId: USER, apiKeyId: KEY };
const request = { publicationOperationId: PUBLICATION };
type Lookup = { where: Record<string, unknown>; take?: number };
function json<T>(value: T): T { const parsed: unknown = JSON.parse(JSON.stringify(value)); return parsed as T; }
function matches(row: object, where: Record<string, unknown>): boolean {
  const values = row as Record<string, unknown>;
  return Object.entries(where).every(([key, value]) => values[key] === value);
}
function ref(kind: PublicationRevisionRef['kind'], resourceId: string, revision = '1'): PublicationRevisionRef {
  return { kind, resourceId, revision, incarnationId: OTHER };
}
function copyOperation(row: AgentOperation): AgentOperation {
  return Object.assign(new AgentOperation(), row, { result: row.result ? json(row.result) : null,
    createdAt: new Date(row.createdAt.getTime()), expiresAt: new Date(row.expiresAt.getTime()), retainedUntil: new Date(row.retainedUntil.getTime()),
    completedAt: row.completedAt ? new Date(row.completedAt.getTime()) : null, cancelledAt: row.cancelledAt ? new Date(row.cancelledAt.getTime()) : null });
}
function copyPlan(row: AgentPublicationPlan): AgentPublicationPlan {
  return Object.assign(new AgentPublicationPlan(), row, { context: json(row.context), restore: row.restore ? json(row.restore) : null,
    createdAt: new Date(row.createdAt.getTime()), expiresAt: new Date(row.expiresAt.getTime()) });
}

/** Actual service orchestration; synthetic transaction boundaries do not prove SQL rollback/durability. */
function fixture(inherit = false) {
  const org = Object.assign(new Organization(), { id: ORG, suspendedAt: null });
  const issuer = Object.assign(new User(), { id: USER, systemRole: SystemRole.USER });
  const vectors = [ref('organization', ORG), ref('screen', SCREEN, '2'), ref('design', DESIGN), ref('playlist', PUBLISHED),
    ref('composition', COMPOSITION), ref('playlist', BASE), ref('composition', PREVIOUS_COMPOSITION), ref('design', PREVIOUS_DESIGN)];
  const sourceRecord: AgentPublicationCommitRecord = { format: 1, planId: PUBLICATION, approvedDecisionId: OTHER,
    reviewerUserId: REVIEWER, screenId: SCREEN, designId: DESIGN, playlistId: PUBLISHED, compositionId: COMPOSITION,
    contextSha256: 'a'.repeat(64), draftSha256: 'b'.repeat(64),
    priorAssignment: { playlistId: inherit ? null : BASE, groupId: null, kioskAppId: null },
    afterRevisions: json(vectors), committedAt: new Date(NOW - 5_000).toISOString() };
  const restoreOperation: AgentOperation = Object.assign(new AgentOperation(), { id: OP, organizationId: ORG, createdByUserId: USER,
    apiKeyId: KEY, clientNonce: OTHER, action: 'restore', requestFingerprint: createHash('sha256').update(serializeAgentRestoreRequest(request)).digest('hex'),
    createdAt: new Date(NOW - 1_000), expiresAt: new Date(NOW + 3_600_000), retainedUntil: new Date(NOW + 7 * 86_400_000),
    result: null, completedAt: null, cancelledAt: null });
  const sourceOperation: AgentOperation = Object.assign(new AgentOperation(), { id: PUBLICATION, organizationId: ORG, createdByUserId: USER,
    apiKeyId: KEY, clientNonce: OTHER, action: 'publish', requestFingerprint: 'c'.repeat(64), createdAt: new Date(NOW - 60_000),
    expiresAt: new Date(NOW - 1_000), retainedUntil: new Date(NOW + 7 * 86_400_000), completedAt: new Date(NOW - 5_000), cancelledAt: null,
    result: { kind: 'publication', publication: { state: 'committed', planId: PUBLICATION, approvedDecisionId: OTHER, screenId: SCREEN,
      playlistId: PUBLISHED, compositionId: COMPOSITION, designId: DESIGN, deliveryIntentId: PUBLICATION, committedAt: sourceRecord.committedAt } } });
  const sourceCommit: AgentPublicationCommit = Object.assign(new AgentPublicationCommit(), { operationId: PUBLICATION, organizationId: ORG,
    record: json(sourceRecord), createdAt: new Date(NOW - 5_000), storedBytes: 2048 });
  const playlist = Object.assign(new Playlist(), { id: BASE, organizationId: ORG, createdByUserId: USER, name: 'Previous owned playlist' });
  const item = Object.assign(new PlaylistItem(), { id: OTHER, playlistId: BASE, compositionId: PREVIOUS_COMPOSITION, position: 0 });
  const composition: Composition = Object.assign(new Composition(), { id: PREVIOUS_COMPOSITION, organizationId: ORG, createdById: USER,
    status: CompositionStatus.PUBLISHED, audioTrack: null, placements: [{ id: OTHER, transform: { x: 0, y: 0, w: 640, h: 360, zIndex: 0 },
      content: { kind: 'design', designId: PREVIOUS_DESIGN }, fitMode: 'contain', opacity: 1 }] });
  const previousDesign: Design = Object.assign(new Design(), { id: PREVIOUS_DESIGN, organizationId: ORG, createdById: USER,
    disabledAt: null, canvasData: { version: 1, width: 640, height: 360, backgroundColor: 'transparent', canvasJSON: { objects: [] },
      layerConfig: [], animationConfig: {}, metadata: { engineVersion: '1.0.0', lastModified: new Date(NOW).toISOString() } } });
  const decision = Object.assign(new AgentPublicationDecision(), { id: APPROVAL, organizationId: ORG, planId: OP,
    reviewerUserId: REVIEWER, decision: 'approved', sequence: 1, expiresAt: new Date(NOW + 600_000) });
  const state = { operations: [restoreOperation, sourceOperation], plan: null as AgentPublicationPlan | null,
    commits: [sourceCommit], deliveries: [] as AgentPublicationDelivery[], binding: PUBLISHED as string | null, revisions: json(vectors) };
  const controls = { authority: null as Error | null, reviewer: null as Error | null, context: null as Error | null,
    fence: null as Error | null, storage: null as Error | null, playlistMissing: false, designMissing: false,
    commitBytes: undefined as number | undefined, planBytes: undefined as number | undefined, active: false };
  const settings: Record<string, number | boolean | string> = { APP_URL: 'https://dashboard.fixture.invalid',
    AGENT_PUBLICATION_EXECUTION_ENABLED: true, AGENT_PUBLICATION_MAX_PLAN_BYTES: 65_536,
    AGENT_PUBLICATION_MAX_COMMIT_BYTES: 65_536, AGENT_PUBLICATION_MAX_REFERENCES: 16 };
  const trace: string[] = [];
  const orgRepo = { findOne: jest.fn(async ({ where }: Lookup) => { trace.push('org'); return matches(org, where) ? org : null; }) };
  const opRepo = {
    findOne: jest.fn(async ({ where }: Lookup) => { trace.push(where.id === OP ? 'restore-operation' : 'source-operation');
      const row = state.operations.find(value => matches(value, where)); return row ? copyOperation(row) : null; }),
    save: jest.fn(async (row: AgentOperation) => { trace.push('save:operation');
      const index = state.operations.findIndex(value => value.id === row.id && value.organizationId === row.organizationId);
      if (index < 0) throw new Error('Unexpected operation creation'); state.operations[index] = copyOperation(row); return copyOperation(row); }),
  };
  const planRepo = {
    findOne: jest.fn(async ({ where }: Lookup) => { trace.push('plan'); return state.plan && matches(state.plan, where) ? copyPlan(state.plan) : null; }),
    create: jest.fn((row: Partial<AgentPublicationPlan>) => Object.assign(new AgentPublicationPlan(), row)),
    save: jest.fn(async (row: AgentPublicationPlan) => { trace.push('save:plan'); state.plan = copyPlan(row);
      state.plan.storedBytes = controls.planBytes ?? Buffer.byteLength(JSON.stringify(row.context)) + Buffer.byteLength(JSON.stringify(row.restore));
      return copyPlan(state.plan); }),
  };
  const commitRepo = {
    findOne: jest.fn(async ({ where }: Lookup) => { trace.push('source-commit'); const row = state.commits.find(value => matches(value, where));
      return row ? Object.assign(new AgentPublicationCommit(), row, { record: json(row.record) }) : null; }),
    create: jest.fn((row: Partial<AgentPublicationCommit>) => Object.assign(new AgentPublicationCommit(), row)),
    save: jest.fn(async (row: AgentPublicationCommit) => { trace.push('save:commit'); const saved = Object.assign(new AgentPublicationCommit(), row,
      { record: json(row.record), storedBytes: controls.commitBytes ?? Buffer.byteLength(JSON.stringify(row.record)) }); state.commits.push(saved); return saved; }),
  };
  const deliveryRepo = { create: jest.fn((row: Partial<AgentPublicationDelivery>) => Object.assign(new AgentPublicationDelivery(), row)),
    save: jest.fn(async (row: AgentPublicationDelivery) => { trace.push('save:delivery'); state.deliveries.push(row); return row; }) };
  const userRepo = { findOne: jest.fn(async ({ where }: Lookup) => { trace.push('issuer'); return matches(issuer, where) ? issuer : null; }) };
  const playlistRepo = { findOne: jest.fn(async ({ where }: Lookup) => { trace.push('previous-playlist'); return !controls.playlistMissing && matches(playlist, where) ? playlist : null; }) };
  const itemRepo = { find: jest.fn(async ({ where, take }: Lookup) => { trace.push('previous-items'); const parent = where.playlist;
    return where.playlistId === BASE && parent && typeof parent === 'object' && 'organizationId' in parent && parent.organizationId === ORG ? [item].slice(0, take) : []; }) };
  const compositionRepo = { findOne: jest.fn(async ({ where }: Lookup) => { trace.push('previous-composition'); return matches(composition, where) ? composition : null; }) };
  const designRepo = { findOne: jest.fn(async ({ where }: Lookup) => { trace.push('previous-design'); return !controls.designMissing && matches(previousDesign, where) ? previousDesign : null; }) };
  const decisionRepo = { findOne: jest.fn(async ({ where }: Lookup) => { trace.push('decision'); return matches(decision, where) ? decision : null; }) };
  const revisionRepo = { find: jest.fn(async ({ where, take }: Lookup) => { trace.push('after-revisions'); return where.organizationId === ORG
    ? state.revisions.slice(0, take).map(row => ({ resourceKind: row.kind, resourceId: row.resourceId })) : []; }) };
  const repositories = new Map<unknown, unknown>([[Organization, orgRepo], [AgentOperation, opRepo], [AgentPublicationPlan, planRepo],
    [AgentPublicationCommit, commitRepo], [AgentPublicationDelivery, deliveryRepo], [User, userRepo], [Playlist, playlistRepo],
    [PlaylistItem, itemRepo], [Composition, compositionRepo], [Design, designRepo], [AgentPublicationDecision, decisionRepo], [PublicationResourceRevision, revisionRepo]]);
  const manager = { queryRunner: { isTransactionActive: true }, getRepository: (target: unknown): unknown => {
    if (!repositories.has(target)) throw new Error('Unexpected restore repository (including old draft/review dependency)'); return repositories.get(target);
  } } as unknown as EntityManager;
  const transaction = jest.fn(async <T>(isolation: string, work: (value: EntityManager) => Promise<T>): Promise<T> => {
    expect(isolation).toBe('REPEATABLE READ'); controls.active = true; trace.push('begin');
    try { const result = await work(manager); trace.push('commit'); return result; }
    catch (error: unknown) { trace.push('abort'); throw error; } finally { controls.active = false; }
  });
  const authority = jest.fn(async (_manager: EntityManager, _principal: AgentOperationPrincipal, _action: string): Promise<void> => {
    trace.push('authority'); if (controls.authority) throw controls.authority;
  });
  const reviewer = jest.fn(async (_manager: EntityManager, _org: string, _reviewer: string, _creator: string): Promise<void> => {
    trace.push('reviewer'); if (controls.reviewer) throw controls.reviewer;
  });
  const storage = jest.fn(async (_manager: EntityManager, _org: Organization): Promise<void> => { trace.push('storage'); if (controls.storage) throw controls.storage; });
  const capture = jest.fn(async (_org: string, _screen: string, _design: string, _manager: EntityManager, at: Date): Promise<AgentPublicationContext> => {
    trace.push('context'); if (controls.context) throw controls.context;
    return { capturedAt: at.toISOString(), target: { id: SCREEN, name: 'Owned screen', slug: 'owned-screen', width: 640, height: 360 },
      priorAssignment: { playlistId: state.binding, groupId: null, kioskAppId: null },
      effective: { kind: 'playlist', referenceId: state.binding, fingerprint: 'd'.repeat(64), nextBoundaryAt: null }, revisions: json(state.revisions) };
  });
  const fence = jest.fn(async (_org: string, _rows: readonly PublicationRevisionRef[], _manager: EntityManager): Promise<void> => {
    trace.push('fence'); if (controls.fence) throw controls.fence;
  });
  const readMany = jest.fn(async (_org: string, rows: readonly PublicationResourceRef[], _manager: EntityManager): Promise<PublicationRevisionRef[]> => rows.map(row => {
    const value = state.revisions.find(candidate => candidate.kind === row.kind && candidate.resourceId === row.resourceId);
    if (!value) throw new Error('Missing fixture generation'); return json(value);
  }));
  const findScreen = jest.fn(async (_org: string, _screen: string, _ownership: unknown, _manager: EntityManager) => {
    trace.push('screen'); return Object.assign(new Screen(), { id: SCREEN, organizationId: ORG, currentPlaylistId: state.binding });
  });
  const assign = jest.fn(async (_org: string, _screen: string, destination: string | null, _ownership: unknown, supplied: EntityManager) => {
    expect(controls.active).toBe(true); expect(supplied).toBe(manager); trace.push('assignment'); state.binding = destination;
    state.revisions = state.revisions.map(row => row.kind === 'screen' ? { ...row, revision: '3' } : row);
    return Object.assign(new Screen(), { id: SCREEN, organizationId: ORG, currentPlaylistId: destination });
  });
  const notify = jest.fn(async (): Promise<void> => { throw new Error('Restore must not perform relay I/O'); });
  const snapshot = jest.fn(async (_manager: EntityManager, row: AgentOperation): Promise<AgentOperationSnapshot> => {
    trace.push(row.id === PUBLICATION ? 'snapshot:source' : 'snapshot:restore');
    if (row.id === PUBLICATION && row.retainedUntil.getTime() <= Date.now()) throw new GoneException('Original source receipt retention expired');
    const identity = { id: row.id, clientNonce: row.clientNonce, requestFingerprint: row.requestFingerprint,
      createdAt: row.createdAt.toISOString(), expiresAt: row.expiresAt.toISOString(), retainedUntil: row.retainedUntil.toISOString() };
    if (!row.completedAt) throw new Error('Snapshot before completed result');
    if (row.result?.kind === 'publication') return { ...identity, action: 'publish', state: 'completed', completedAt: row.completedAt.toISOString(), result: json(row.result) };
    if (row.result?.kind !== 'restore') throw new Error('Unexpected restore snapshot result');
    const delivery = state.deliveries.find(value => value.operationId === row.id && value.organizationId === row.organizationId);
    if (!delivery) throw new Error('Snapshot before durable intent');
    return { ...identity, action: 'restore', state: 'completed', completedAt: row.completedAt.toISOString(), result: json(row.result),
      retentionHeld: true, delivery: { state: delivery.state, attempts: delivery.attempts, nextAttemptAt: delivery.nextAttemptAt.toISOString(), notifiedAt: null, lastReason: delivery.lastReason } };
  });
  const service = new AgentPublicationRestoresService({ transaction } as unknown as DataSource,
    { get: (key: string) => settings[key] } as unknown as ConfigService<EnvConfig, true>,
    { assertAuthority: authority, snapshotWithProgress: snapshot } as unknown as AgentOperationsService,
    { assertReviewer: reviewer, assertStorageBudget: storage } as unknown as AgentPublicationPlansService,
    { capture } as unknown as PublicationPlanContextService, { lockExpected: fence, readMany } as unknown as PublicationRevisionsService,
    { findOne: findScreen, assignPlaylist: assign, notifyCommittedPublication: notify } as unknown as ScreensService);
  return { service, state, org, issuer, sourceRecord, sourceOperation, restoreOperation, sourceCommit, playlist, previousDesign, composition,
    decision, controls, settings, trace, manager, transaction, opRepo, planRepo, commitRepo, deliveryRepo, playlistRepo, itemRepo, compositionRepo, designRepo,
    capture, fence, storage, authority, reviewer, snapshot, findScreen, assign, notify,
    get operation() { return state.operations[0]; }, get plan() { if (!state.plan) throw new Error('Prepare fixture plan first'); return state.plan; } };
}

async function prepared(inherit = false) {
  const f = fixture(inherit); await f.service.prepare(principal, OP, request); f.trace.length = 0; return f;
}

describe('Guarded restore service boundary (SQL atomicity verified separately)', () => {
  beforeEach(() => { jest.useFakeTimers({ now: NOW }); jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined); jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined); });
  afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

  it('prepares a separate normalized restore identity without reading an old draft or approval', async () => {
    const f = fixture(); const result = await f.service.prepare(principal, OP.toUpperCase(), { publicationOperationId: PUBLICATION.toUpperCase() });
    expect(result).toMatchObject({ id: OP, kind: 'restore', state: 'prepared', publicationOperationId: PUBLICATION,
      restoreTo: { playlistId: BASE, playlistName: 'Previous owned playlist', mode: 'playlist' } });
    expect(f.plan).toMatchObject({ kind: 'restore', draftOperationId: null, sourcePublicationOperationId: PUBLICATION });
    expect(result).not.toHaveProperty('draft'); expect(result.context).not.toHaveProperty('revisions');
    expect(f.opRepo.findOne).toHaveBeenCalledWith(expect.objectContaining({ where: { id: PUBLICATION, organizationId: ORG, createdByUserId: USER, apiKeyId: KEY } }));
    expect(f.snapshot).toHaveBeenCalledWith(f.manager, expect.objectContaining({ id: PUBLICATION }));
    expect(f.authority).toHaveBeenCalledWith(f.manager, principal, 'restore'); expect(f.assign).not.toHaveBeenCalled();
    expect(f.trace).not.toContain('decision'); expect(f.trace.indexOf('previous-design')).toBeLessThan(f.trace.indexOf('fence'));
  });

  it('returns one plan and original dates on exact preparation retry', async () => {
    const f = fixture(); const first = await f.service.prepare(principal, OP, request); jest.setSystemTime(NOW + 1_000);
    expect(await f.service.prepare(principal, OP, request)).toEqual(first); expect(f.planRepo.save).toHaveBeenCalledTimes(1);
  });

  it.each(['key', 'source-org'] as const)('conceals a foreign %s source instead of preparing a restore', async boundary => {
    const f = fixture(); if (boundary === 'key') f.sourceOperation.apiKeyId = OTHER; else f.sourceOperation.organizationId = OTHER;
    await expect(f.service.prepare(principal, OP, request)).rejects.toBeInstanceOf(NotFoundException);
    expect(f.planRepo.save).not.toHaveBeenCalled(); expect(f.assign).not.toHaveBeenCalled();
  });

  it('refuses another operation action or fingerprint before touching the source', async () => {
    for (const mismatch of ['action', 'fingerprint'] as const) {
      const f = fixture(); if (mismatch === 'action') f.restoreOperation.action = 'publish'; else f.restoreOperation.requestFingerprint = '0'.repeat(64);
      await expect(f.service.prepare(principal, OP, request)).rejects.toBeInstanceOf(mismatch === 'action' ? NotFoundException : ConflictException);
      expect(f.commitRepo.findOne).not.toHaveBeenCalled(); expect(f.planRepo.save).not.toHaveBeenCalled();
    }
  });

  it.each(['set', 'revision', 'incarnation'] as const)('refuses changed %s even when the screen ends on the original published playlist', async change => {
    const f = await prepared();
    if (change === 'set') f.state.revisions.push(ref('design', OTHER));
    if (change === 'revision') f.state.revisions = f.state.revisions.map(row => row.kind === 'screen' ? { ...row, revision: '4' } : row);
    if (change === 'incarnation') f.state.revisions = f.state.revisions.map(row => row.kind === 'screen' ? { ...row, incarnationId: OP } : row);
    expect(f.state.binding).toBe(PUBLISHED);
    await expect(f.service.execute(principal, OP, { approvedDecisionId: APPROVAL })).rejects.toBeInstanceOf(ConflictException);
    expect(f.planRepo.save).toHaveBeenCalledTimes(1); expect(f.assign).not.toHaveBeenCalled(); expect(f.commitRepo.save).not.toHaveBeenCalled();
  });

  it.each(['playlist-missing', 'design-moderated'] as const)('refuses %s required previous content without reconstructing it', async missing => {
    const f = await prepared(); if (missing === 'playlist-missing') f.controls.playlistMissing = true; else f.previousDesign.disabledAt = new Date(NOW);
    await expect(f.service.execute(principal, OP, { approvedDecisionId: APPROVAL })).rejects.toBeInstanceOf(NotFoundException);
    expect(f.assign).not.toHaveBeenCalled(); expect(f.commitRepo.save).not.toHaveBeenCalled(); expect(f.deliveryRepo.save).not.toHaveBeenCalled();
  });

  it('requires available source receipt for new preparation but lets an existing plan retain its private commit after source expiry', async () => {
    const fresh = fixture(); fresh.sourceOperation.retainedUntil = new Date(NOW);
    await expect(fresh.service.prepare(principal, OP, request)).rejects.toBeInstanceOf(GoneException);
    const f = await prepared(); f.sourceOperation.retainedUntil = new Date(NOW); f.snapshot.mockClear();
    await expect(f.service.read(principal, OP)).resolves.toMatchObject({ kind: 'restore' });
    await expect(f.service.review(ORG, REVIEWER, OP)).resolves.toMatchObject({ kind: 'restore' });
    expect(f.snapshot).not.toHaveBeenCalled(); expect(f.reviewer).toHaveBeenCalledWith(f.manager, ORG, REVIEWER, USER);
  });

  it.each([false, true])('commits the exact prior binding (inherit=%s) before receipt, private commit and config-only delivery intent', async inherit => {
    const f = await prepared(inherit); const result = await f.service.execute(principal, OP, { approvedDecisionId: APPROVAL });
    expect(result).toMatchObject({ action: 'restore', state: 'completed', result: { kind: 'restore', restore: {
      planId: OP, publicationOperationId: PUBLICATION, approvedDecisionId: APPROVAL, screenId: SCREEN,
      playlistId: inherit ? null : BASE, deliveryIntentId: OP, state: 'committed' } }, delivery: { state: 'pending' } });
    expect(f.assign).toHaveBeenCalledWith(ORG, SCREEN, inherit ? null : BASE, { userId: USER, isSuperAdmin: false }, f.manager);
    const relevant = f.trace.filter(value => ['fence', 'assignment', 'after-revisions', 'save:operation', 'save:commit', 'save:delivery', 'storage', 'snapshot:restore', 'commit'].includes(value));
    expect(relevant).toEqual(['fence', 'assignment', 'after-revisions', 'save:operation', 'save:commit', 'save:delivery', 'storage', 'snapshot:restore', 'commit']);
    expect(f.state.commits[1].record).toMatchObject({ kind: 'restore', priorAssignment: { playlistId: PUBLISHED },
      restoredAssignment: { playlistId: inherit ? null : BASE, groupId: null, kioskAppId: null } });
    expect(f.notify).not.toHaveBeenCalled(); expect(JSON.stringify(result)).not.toContain('incarnationId');
    if (inherit) expect(f.playlistRepo.findOne).not.toHaveBeenCalled();
  });

  it.each(['withdrawn', 'expired', 'disabled', 'reviewer-revoked'] as const)('refuses %s consent/execution before assignment', async refusal => {
    const f = await prepared();
    if (refusal === 'withdrawn') f.decision.decision = 'rejected';
    if (refusal === 'expired') f.decision.expiresAt = new Date(NOW);
    if (refusal === 'disabled') f.settings.AGENT_PUBLICATION_EXECUTION_ENABLED = false;
    if (refusal === 'reviewer-revoked') f.controls.reviewer = new ForbiddenException('Reviewer no longer permitted');
    await expect(f.service.execute(principal, OP, { approvedDecisionId: APPROVAL })).rejects.toBeInstanceOf(
      refusal === 'withdrawn' ? ConflictException : refusal === 'expired' ? GoneException : refusal === 'disabled' ? ServiceUnavailableException : ForbiddenException);
    expect(f.assign).not.toHaveBeenCalled(); expect(f.opRepo.save).not.toHaveBeenCalled(); expect(f.deliveryRepo.save).not.toHaveBeenCalled();
  });

  it('replays the exact completed receipt before stale context/approval/flag checks, but refuses another approval or key', async () => {
    const f = await prepared(); const first = await f.service.execute(principal, OP, { approvedDecisionId: APPROVAL });
    jest.setSystemTime(NOW + 3_600_001); f.settings.AGENT_PUBLICATION_EXECUTION_ENABLED = false;
    f.controls.context = new ConflictException('Changed after restore'); f.state.plan = null; f.capture.mockClear();
    expect(await f.service.execute(principal, OP.toUpperCase(), { approvedDecisionId: APPROVAL.toUpperCase() })).toEqual(first);
    expect(f.capture).not.toHaveBeenCalled(); expect(f.assign).toHaveBeenCalledTimes(1);
    await expect(f.service.execute(principal, OP, { approvedDecisionId: OTHER })).rejects.toBeInstanceOf(ConflictException);
    await expect(f.service.execute({ ...principal, apiKeyId: OTHER }, OP, { approvedDecisionId: APPROVAL })).rejects.toBeInstanceOf(NotFoundException);
    f.controls.authority = new ForbiddenException('Current key authority lost');
    await expect(f.service.execute(principal, OP, { approvedDecisionId: APPROVAL })).rejects.toBeInstanceOf(ForbiddenException);
    expect(f.assign).toHaveBeenCalledTimes(1);
  });

  it.each(['quota', 'commit-bytes'] as const)('does not return success when post-assignment %s admission fails', async failure => {
    const f = await prepared();
    if (failure === 'quota') f.controls.storage = new ForbiddenException('Current storage admission failed'); else f.controls.commitBytes = 65_537;
    await expect(f.service.execute(principal, OP, { approvedDecisionId: APPROVAL })).rejects.toBeInstanceOf(failure === 'quota' ? ForbiddenException : BadRequestException);
    expect(f.assign).toHaveBeenCalledTimes(1); expect(f.trace.at(-1)).toBe('abort'); expect(f.trace).not.toContain('snapshot:restore');
    // The real SQL fixture, not this mutable repository seam, proves all writes roll back.
    expect(f.notify).not.toHaveBeenCalled();
  });

  it('requires an active supplied manager and only permits deferred review inside that transaction', async () => {
    const f = await prepared(), inactive = { queryRunner: { isTransactionActive: false } } as unknown as EntityManager;
    f.transaction.mockClear();
    await expect(f.service.read(principal, OP, inactive)).rejects.toBeInstanceOf(InternalServerErrorException);
    await expect(f.service.review(ORG, REVIEWER, OP, inactive)).rejects.toBeInstanceOf(InternalServerErrorException);
    await expect(f.service.review(ORG, REVIEWER, OP, undefined, 'deferred')).rejects.toBeInstanceOf(InternalServerErrorException);
    expect(f.transaction).not.toHaveBeenCalled(); f.fence.mockClear();
    await expect(f.service.review(ORG, REVIEWER, OP, f.manager, 'deferred')).resolves.toMatchObject({ kind: 'restore' });
    expect(f.transaction).not.toHaveBeenCalled(); expect(f.fence).not.toHaveBeenCalled();
  });

  it('rechecks exact approval expiry after the final awaited result snapshot before returning success', async () => {
    const f = await prepared(); const original = f.snapshot.getMockImplementation();
    f.snapshot.mockImplementationOnce(async (manager, operation) => {
      if (!original) throw new Error('Missing snapshot boundary'); const value = await original(manager, operation);
      jest.setSystemTime(f.decision.expiresAt); return value;
    });
    await expect(f.service.execute(principal, OP, { approvedDecisionId: APPROVAL })).rejects.toBeInstanceOf(GoneException);
    expect(f.trace.at(-1)).toBe('abort'); expect(f.notify).not.toHaveBeenCalled();
  });
});
