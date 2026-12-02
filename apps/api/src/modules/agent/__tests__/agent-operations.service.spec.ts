import { ConflictException, ForbiddenException, GoneException, HttpException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { DataSource, type EntityManager } from 'typeorm';
import { OrgRole, parseRenderableDesignSpec, serializeAgentDesignRequest } from '@vewport/shared-types';
import type { DesignSpec, AgentDesignDraftBody } from '@vewport/shared-types';
import type { EnvConfig } from '../../../config/app.config';
import type { SweepCoordinatorService } from '../../../common/sweeps/sweep-coordinator.service';
import { ApiKey } from '../../api-keys/entities/api-key.entity';
import { Membership } from '../../organizations/entities/membership.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import { User } from '../../users/entities/user.entity';
import { AgentOperationsService } from '../agent-operations.service';
import { AgentOperation } from '../entities/agent-operation.entity';
import { AgentMediaImport } from '../../media/entities/agent-media-import.entity';
import { DesignsService } from '../../designs/designs.service';
import { buildDesignFromSpec } from '../../designs/design-builder';
import { AgentDesignDraft } from '../entities/agent-design-draft.entity';
import { AgentPublicationPlan } from '../entities/agent-publication-plan.entity';
import { AgentPublicationDelivery } from '../entities/agent-publication-delivery.entity';
import type { StorageUsageService } from '../../../common/storage-usage/storage-usage.service';

const principal = { orgId: 'org-a', userId: 'creator-a', apiKeyId: 'key-a' };
const request = () => ({ clientNonce: randomUUID(), action: 'create_design' as const, requestFingerprint: 'a'.repeat(64) });

interface OperationDiscoveryQuery {
  leftJoin(...args: unknown[]): OperationDiscoveryQuery;
  where(...args: unknown[]): OperationDiscoveryQuery;
  andWhere(...args: unknown[]): OperationDiscoveryQuery;
  orderBy(...args: unknown[]): OperationDiscoveryQuery;
  addOrderBy(...args: unknown[]): OperationDiscoveryQuery;
  take(limit: number): OperationDiscoveryQuery;
  getMany(): Promise<AgentOperation[]>;
}

function fixture() {
  const rows: AgentOperation[] = [];
  const draftRows: AgentDesignDraft[] = [];
  const deliveryRows: AgentPublicationDelivery[] = [];
  const key = { revokedAt: null as Date | null, scopes: ['designs:write', 'widgets:write'] };
  const member = { role: OrgRole.EDITOR, isActive: true };
  const user = { disabledAt: null as Date | null, deletedAt: null as Date | null, emailVerified: true, mustSetPassword: false };
  const settings: Record<string, number | boolean> = { AGENT_OPERATION_TTL_SECONDS: 86400, AGENT_OPERATION_RETENTION_SECONDS: 604800,
    AGENT_OPERATION_MAX_ACTIVE: 20, AGENT_OPERATION_MAX_RETAINED: 1000, AGENT_OPERATION_SWEEP_BATCH_SIZE: 100, AGENT_DESIGN_DRAFT_MAX_BYTES: 262144, BACKGROUND_SCHEDULERS_ENABLED: false };
  let discoveryLimit = 100;
  const discovery: OperationDiscoveryQuery = {
    leftJoin: jest.fn(() => discovery), where: jest.fn(() => discovery), andWhere: jest.fn(() => discovery),
    orderBy: jest.fn(() => discovery), addOrderBy: jest.fn(() => discovery), take: jest.fn((limit: number) => { discoveryLimit = limit; return discovery; }),
    getMany: jest.fn(async () => rows.filter(row => row.retainedUntil.getTime() <= Date.now()
      && !deliveryRows.some(pin => pin.organizationId === row.organizationId && pin.operationId === row.id && pin.state !== 'notified'))
      .sort((left, right) => left.retainedUntil.getTime() - right.retainedUntil.getTime()).slice(0, discoveryLimit)),
  };
  const operationRepo = {
    createQueryBuilder: jest.fn((_alias: string) => discovery),
    findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => rows.find(row => Object.entries(where).every(([name, value]) => (row as unknown as Record<string, unknown>)[name] === value)) ?? null),
    create: jest.fn((value: Partial<AgentOperation>) => Object.assign(new AgentOperation(), { id: randomUUID() }, value)),
    save: jest.fn(async (row: AgentOperation) => { const index = rows.findIndex(value => value.id === row.id); if (index < 0) rows.push(row); else rows[index] = row; return row; }),
    count: jest.fn(async ({ where }: { where: { organizationId: string; expiresAt?: unknown; result?: unknown; cancelledAt?: unknown } }) => rows.filter(row => row.organizationId === where.organizationId && (!where.expiresAt || row.expiresAt.getTime() > Date.now()) && (!where.result || !row.result) && (!where.cancelledAt || !row.cancelledAt)).length),
    find: jest.fn(async () => rows.filter(row => row.retainedUntil.getTime() <= Date.now())),
    delete: jest.fn(async () => ({ affected: 1 })),
  };
  const draftRepo = {
    create: jest.fn((value: Partial<AgentDesignDraft>) => Object.assign(new AgentDesignDraft(), value)),
    save: jest.fn(async (value: AgentDesignDraft) => {
      const parsed: unknown = JSON.parse(JSON.stringify(value.snapshot));
      const copy = Object.assign(new AgentDesignDraft(), value, { snapshot: parsed as AgentDesignDraftBody, storedBytes: Buffer.byteLength(JSON.stringify(value.snapshot), 'utf8') });
      draftRows.push(copy); return copy;
    }),
    findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => draftRows.find(row => Object.entries(where).every(([name, value]) => (row as unknown as Record<string, unknown>)[name] === value)) ?? null),
    find: jest.fn(async () => draftRows.filter(row => row.expiresAt.getTime() <= Date.now())),
    delete: jest.fn(async ({ organizationId, operationId }: { organizationId: string; operationId: string; expiresAt?: unknown }) => {
      const index = draftRows.findIndex(row => row.organizationId === organizationId && row.operationId === operationId && row.expiresAt.getTime() <= Date.now());
      if (index < 0) return { affected: 0 }; draftRows.splice(index, 1); return { affected: 1 };
    }),
  };
  const orgRepo = { findOne: jest.fn(async () => ({ id: principal.orgId, plan: 'free', limits: { maxStorage: 200, maxDesigns: 100, maxScreens: 5, maxPreviewRecordings: 5 } })) };
  const keyRepo = { findOne: jest.fn(async () => key) };
  const memberRepo = { findOne: jest.fn(async () => member.isActive ? member : null) };
  const userRepo = { findOne: jest.fn(async () => user) };
  const planRepo = { count: jest.fn(async () => 0) };
  const deliveryRepo = {
    findOne: jest.fn(async ({ where }: { where: Record<string, unknown> }) => deliveryRows.find(row => Object.entries(where).every(([name, value]) => (row as unknown as Record<string, unknown>)[name] === value)) ?? null),
    delete: jest.fn(async ({ organizationId, operationId }: { organizationId: string; operationId: string }) => {
      const index = deliveryRows.findIndex(row => row.organizationId === organizationId && row.operationId === operationId);
      if (index < 0) return { affected: 0 }; deliveryRows.splice(index, 1); return { affected: 1 };
    }),
  };
  const manager = { queryRunner: { isTransactionActive: true }, getRepository: (entity: unknown): unknown => {
    if (entity === AgentOperation) return operationRepo;
    if (entity === AgentDesignDraft) return draftRepo;
    if (entity === AgentPublicationPlan) return planRepo;
    if (entity === AgentPublicationDelivery) return deliveryRepo;
    if (entity === Organization) return orgRepo;
    if (entity === ApiKey) return keyRepo;
    if (entity === Membership) return memberRepo;
    if (entity === User) return userRepo;
    if (entity === AgentMediaImport) return { count: async () => 0 };
    throw new Error('Unexpected fixture entity');
  } } as unknown as EntityManager;
  const source = { transaction: async <T>(run: (manager: EntityManager) => Promise<T>) => run(manager), getRepository: (entity: unknown) => entity === AgentDesignDraft ? draftRepo : operationRepo } as unknown as DataSource;
  const config = { get: (name: string) => settings[name] } as unknown as ConfigService<EnvConfig, true>;
  const designs = { createFromSpec: jest.fn(async (orgId: string, userId: string, spec: DesignSpec, _manager: EntityManager) => {
    const canvas = buildDesignFromSpec(parseRenderableDesignSpec(spec));
    return { id: randomUUID(), name: spec.name, organizationId: orgId, createdById: userId, canvasData: canvas, animationData: null, width: canvas.width, height: canvas.height };
  }) };
  const usage = { usedBytes: jest.fn(async (_orgId: string, _manager: EntityManager) => 0) };
  const service = new AgentOperationsService(source, config, {} as SweepCoordinatorService, designs as unknown as DesignsService, {} as never, {} as never, usage as unknown as StorageUsageService);
  return { service, rows, key, member, user, settings, operationRepo, orgRepo, keyRepo, memberRepo, userRepo, designs, manager, usage, draftRows, draftRepo, planRepo, deliveryRows, deliveryRepo, discovery };
}

describe('Agent operation identity and recovery (synthetic repositories, no PostgreSQL)', () => {
  it.each(['pending', 'blocked'] as const)('retains expired %s publication ownership and original receipt without recreating content', async state => {
    const f = fixture(); f.key.scopes.push('screens:publish');
    const original = await f.service.reserve(principal, { ...request(), action: 'publish' });
    const row = f.rows[0], now = new Date();
    const committedAt = new Date(now.getTime() - 4000);
    row.createdAt = new Date(now.getTime() - 6000); row.expiresAt = new Date(now.getTime() - 2000); row.retainedUntil = new Date(now.getTime() - 1000); row.completedAt = committedAt;
    row.result = { kind: 'publication', publication: { state: 'committed', planId: row.id, approvedDecisionId: randomUUID(),
      screenId: randomUUID(), playlistId: randomUUID(), compositionId: randomUUID(), designId: randomUUID(), deliveryIntentId: row.id, committedAt: committedAt.toISOString() } };
    f.deliveryRows.push(Object.assign(new AgentPublicationDelivery(), { operationId: row.id, organizationId: principal.orgId,
      screenId: row.result.publication.screenId, state, attempts: 2, nextAttemptAt: now, attemptToken: null, lastReason: 'relay-unavailable', notifiedAt: null, createdAt: now }));
    await f.service.pruneReservations();
    expect(f.operationRepo.delete).not.toHaveBeenCalled(); expect(f.deliveryRepo.delete).not.toHaveBeenCalled();
    const receipt = await f.service.read(principal, { id: original.id });
    expect(receipt).toMatchObject({ state: 'completed', action: 'publish', retentionHeld: true, result: row.result, delivery: { state, attempts: 2 } });
    expect(f.designs.createFromSpec).not.toHaveBeenCalled();
  });

  it('retires acknowledged notification metadata before deleting its expired original operation', async () => {
    const f = fixture(); f.key.scopes.push('screens:publish');
    const original = await f.service.reserve(principal, { ...request(), action: 'publish' });
    const row = f.rows[0], now = new Date(), committedAt = new Date(now.getTime() - 4000);
    row.createdAt = new Date(now.getTime() - 6000); row.expiresAt = new Date(now.getTime() - 2000); row.retainedUntil = new Date(now.getTime() - 1000); row.completedAt = committedAt;
    row.result = { kind: 'publication', publication: { state: 'committed', planId: row.id, approvedDecisionId: randomUUID(),
      screenId: randomUUID(), playlistId: randomUUID(), compositionId: randomUUID(), designId: randomUUID(), deliveryIntentId: row.id, committedAt: committedAt.toISOString() } };
    f.deliveryRows.push(Object.assign(new AgentPublicationDelivery(), { operationId: original.id, organizationId: principal.orgId, state: 'notified', notifiedAt: new Date() }));
    await f.service.pruneReservations();
    expect(f.deliveryRepo.delete).toHaveBeenCalledWith({ operationId: original.id, organizationId: principal.orgId });
    expect(f.deliveryRepo.delete.mock.invocationCallOrder[0]).toBeLessThan(f.operationRepo.delete.mock.invocationCallOrder[0]);
  });

  it('rechecks a draft pin acquired after expired-operation discovery', async () => {
    const f = fixture(); await f.service.reserve(principal, request()); f.rows[0].retainedUntil = new Date(Date.now() - 1);
    f.planRepo.count.mockResolvedValueOnce(1);
    await f.service.pruneReservations();
    expect(f.operationRepo.delete).not.toHaveBeenCalled();
  });

  it('prunes a later eligible operation with batch1 despite an older indefinite blocked delivery', async () => {
    const f = fixture(); f.key.scopes.push('screens:publish'); f.settings.AGENT_OPERATION_SWEEP_BATCH_SIZE = 1;
    const blocked = await f.service.reserve(principal, { ...request(), action: 'publish' });
    const later = await f.service.reserve(principal, request());
    f.rows[0].retainedUntil = new Date(Date.now() - 2000); f.rows[1].retainedUntil = new Date(Date.now() - 1000);
    f.deliveryRows.push(Object.assign(new AgentPublicationDelivery(), { operationId: blocked.id, organizationId: principal.orgId, state: 'blocked' }));
    await f.service.pruneReservations();
    expect(f.discovery.take).toHaveBeenCalledWith(1);
    expect(f.discovery.leftJoin).toHaveBeenCalledWith(AgentPublicationDelivery, 'delivery_pin', expect.stringContaining('delivery_pin.organizationId = operation.organizationId'), { notified: 'notified' });
    expect(f.operationRepo.delete).toHaveBeenCalledTimes(1);
    expect(f.operationRepo.delete).toHaveBeenCalledWith(expect.objectContaining({ id: later.id, organizationId: principal.orgId }));
    expect(f.deliveryRepo.delete).not.toHaveBeenCalled();
  });
  const designInput = { name: '  Menu  ', blocks: [{ type: 'body' as const, text: 'Soup\u2028Sandwich' }] };
  const designRequest = () => ({ ...request(), requestFingerprint: createHash('sha256').update(serializeAgentDesignRequest(designInput)).digest('hex') });

  it('cancels an unfinished design identity without creation, preserving replay and releasing its active slot', async () => {
    const f = fixture(); f.settings.AGENT_OPERATION_MAX_ACTIVE = 1;
    const input = designRequest(), reserved = await f.service.reserve(principal, input);
    const cancelled = await f.service.cancel(principal, reserved.id);
    expect(cancelled).toMatchObject({ ...reserved, state: 'cancelled', stagingHeld: false, retryAfterSeconds: 0 });
    expect(await f.service.cancel(principal, reserved.id)).toEqual(cancelled);
    expect(await f.service.reserve(principal, input)).toEqual(cancelled);
    await expect(f.service.materializeDesign(principal, reserved.id, designInput)).rejects.toMatchObject({ status: 409, response: { code: 'AGENT_OPERATION_CANCELLED' } });
    await expect(f.service.reserve(principal, request())).resolves.toHaveProperty('state', 'reserved');
    expect(f.designs.createFromSpec).not.toHaveBeenCalled();
  });

  it('completed design cancellation conflicts and preserves the original library receipt', async () => {
    const f = fixture(), reserved = await f.service.reserve(principal, designRequest());
    const completed = await f.service.materializeDesign(principal, reserved.id, designInput);
    await expect(f.service.cancel(principal, reserved.id)).rejects.toMatchObject({ status: 409, response: { code: 'AGENT_OPERATION_COMPLETED' } });
    expect(await f.service.read(principal, { id: reserved.id })).toEqual(completed);
    expect(f.designs.createFromSpec).toHaveBeenCalledTimes(1);
  });

  it('uses the same manager for design/result and returns the original creation receipt on retry', async () => {
    const f = fixture(), input = designRequest(), reserved = await f.service.reserve(principal, input);
    const first = await f.service.materializeDesign(principal, reserved.id, designInput);
    const replay = await f.service.materializeDesign(principal, reserved.id, { name: 'Menu', blocks: [{ type: 'body', text: 'Soup\nSandwich' }] });
    expect(first.state).toBe('completed'); expect(replay).toEqual(first); expect(f.designs.createFromSpec).toHaveBeenCalledTimes(1);
    expect(f.designs.createFromSpec).toHaveBeenCalledWith(principal.orgId, principal.userId, { name: 'Menu', blocks: [{ type: 'body', text: 'Soup\nSandwich' }] }, f.manager);
    expect(f.rows).toHaveLength(1);
  });

  it('recovers a completed result after the execution deadline without recreating content', async () => {
    const f = fixture(), input = designRequest(), reserved = await f.service.reserve(principal, input);
    const completed = await f.service.materializeDesign(principal, reserved.id, designInput);
    f.rows[0].expiresAt = new Date(Date.now() - 1);
    expect((await f.service.read(principal, { id: reserved.id })).state).toBe('completed');
    expect((await f.service.materializeDesign(principal, reserved.id, designInput)).state).toBe('completed');
    expect(completed.state).toBe('completed'); expect(f.designs.createFromSpec).toHaveBeenCalledTimes(1);
  });

  it('refuses wrong payload, missing/expired identity and another key before creating a design', async () => {
    const f = fixture(), reserved = await f.service.reserve(principal, designRequest());
    await expect(f.service.materializeDesign(principal, reserved.id, { ...designInput, name: 'Changed' })).rejects.toBeInstanceOf(ConflictException);
    await expect(f.service.materializeDesign({ ...principal, apiKeyId: 'other-key' }, reserved.id, designInput)).rejects.toBeInstanceOf(NotFoundException);
    await expect(f.service.materializeDesign(principal, randomUUID(), designInput)).rejects.toBeInstanceOf(NotFoundException);
    f.rows[0].expiresAt = new Date(Date.now() - 1);
    await expect(f.service.materializeDesign(principal, reserved.id, designInput)).rejects.toBeInstanceOf(GoneException);
    expect(f.designs.createFromSpec).not.toHaveBeenCalled();
  });

  it('does not spend an active reservation slot on completed creation', async () => {
    const f = fixture(); f.settings.AGENT_OPERATION_MAX_ACTIVE = 1;
    const reserved = await f.service.reserve(principal, designRequest());
    await f.service.materializeDesign(principal, reserved.id, designInput);
    await expect(f.service.reserve(principal, request())).resolves.toHaveProperty('state', 'reserved');
  });

  it('reserves once and returns the original identity/times on exact replay', async () => {
    const f = fixture(), input = request();
    const first = await f.service.reserve(principal, input), replay = await f.service.reserve(principal, input);
    expect(first).toEqual(replay); expect(f.rows).toHaveLength(1);
    expect(first).not.toHaveProperty('organizationId'); expect(first).not.toHaveProperty('apiKeyId');
    expect(f.orgRepo.findOne).toHaveBeenCalledWith({ where: { id: principal.orgId }, lock: { mode: 'pessimistic_write' } });
    expect(f.keyRepo.findOne).toHaveBeenCalledWith(expect.objectContaining({ where: { id: principal.apiKeyId, organizationId: principal.orgId, createdByUserId: principal.userId }, lock: { mode: 'pessimistic_read' } }));
  });

  it('projects request fields so even an internal extra-field caller cannot assign identity or tenant ownership', async () => {
    const f = fixture(), callerChosenId = randomUUID();
    const input = { ...request(), organizationId: 'org-b', createdByUserId: 'actor-b', apiKeyId: 'key-b', id: callerChosenId };
    const result = await f.service.reserve(principal, input);
    expect(result.id).not.toBe(callerChosenId);
    expect(f.rows[0]).toMatchObject({ organizationId: principal.orgId, createdByUserId: principal.userId, apiKeyId: principal.apiKeyId });
  });

  it('refuses nonce reuse with another fingerprint or action', async () => {
    const f = fixture(), input = request(); await f.service.reserve(principal, input);
    await expect(f.service.reserve(principal, { ...input, requestFingerprint: 'b'.repeat(64) })).rejects.toBeInstanceOf(ConflictException);
    f.key.scopes.push('media:write');
    await expect(f.service.reserve(principal, { ...input, action: 'import_media' })).rejects.toBeInstanceOf(ConflictException);
    expect(f.rows).toHaveLength(1);
  });

  it('scopes read and nonce recovery by org, creator and original key', async () => {
    const f = fixture(), input = request(), result = await f.service.reserve(principal, input);
    expect(await f.service.read(principal, { clientNonce: input.clientNonce })).toEqual(result);
    const failures = [];
    for (const other of [{ ...principal, orgId: 'org-b' }, { ...principal, userId: 'creator-b' }, { ...principal, apiKeyId: 'key-b' }]) {
      try { await f.service.read(other, { id: result.id }); } catch (error: unknown) { failures.push(error); }
    }
    expect(failures).toHaveLength(3); for (const error of failures) expect(error).toBeInstanceOf(NotFoundException);
    expect(failures.map(error => (error as NotFoundException).getResponse())).toEqual(Array(3).fill((failures[0] as NotFoundException).getResponse()));
    expect(f.rows).toHaveLength(1);
  });

  it.each(['revoked', 'removed', 'disabled', 'deleted', 'role', 'scope', 'email', 'password'])('rechecks current authority for %s before replay/read', async kind => {
    const f = fixture(), input = request(), result = await f.service.reserve(principal, input);
    if (kind === 'revoked') f.key.revokedAt = new Date();
    if (kind === 'removed') f.member.isActive = false;
    if (kind === 'disabled') f.user.disabledAt = new Date();
    if (kind === 'deleted') f.user.deletedAt = new Date();
    if (kind === 'role') f.member.role = OrgRole.VIEWER;
    if (kind === 'scope') f.key.scopes = [];
    if (kind === 'email') f.user.emailVerified = false;
    if (kind === 'password') f.user.mustSetPassword = true;
    const expected = ['revoked', 'removed', 'disabled', 'deleted'].includes(kind) ? UnauthorizedException : ForbiddenException;
    await expect(f.service.reserve(principal, input)).rejects.toBeInstanceOf(expected);
    await expect(f.service.read(principal, { id: result.id })).rejects.toBeInstanceOf(expected);
    expect(f.rows).toHaveLength(1);
  });

  it('requires ADMIN+ and an explicit widget scope for code staging metadata', async () => {
    const f = fixture(), input = { ...request(), action: 'stage_widget' as const };
    await expect(f.service.reserve(principal, input)).rejects.toBeInstanceOf(ForbiddenException);
    f.member.role = OrgRole.ADMIN; expect((await f.service.reserve(principal, input)).action).toBe('stage_widget');
  });

  it('never creates a missing/expired identity during recovery or replay', async () => {
    const f = fixture(), input = request(), result = await f.service.reserve(principal, input);
    f.rows[0].expiresAt = new Date(Date.now() - 1);
    await expect(f.service.read(principal, { id: result.id })).rejects.toBeInstanceOf(GoneException);
    await expect(f.service.reserve(principal, input)).rejects.toBeInstanceOf(GoneException);
    await expect(f.service.read(principal, { clientNonce: randomUUID() })).rejects.toBeInstanceOf(NotFoundException);
    expect(f.rows).toHaveLength(1);
  });

  it.each(['AGENT_OPERATION_MAX_ACTIVE', 'AGENT_OPERATION_MAX_RETAINED'])('enforces configured %s under the org lock without blocking exact replay', async setting => {
    const f = fixture(), input = request(); f.settings[setting] = 1;
    await f.service.reserve(principal, input);
    await expect(f.service.reserve(principal, request())).rejects.toMatchObject({ status: 429 });
    await expect(f.service.reserve(principal, input)).resolves.toHaveProperty('clientNonce', input.clientNonce);
    expect(f.rows).toHaveLength(1);
  });

  it('prunes only retained metadata using org/id scope and a bounded system query', async () => {
    const f = fixture(); await f.service.reserve(principal, request()); await f.service.pruneReservations();
    expect(f.operationRepo.delete).not.toHaveBeenCalled();
    f.rows[0].retainedUntil = new Date(Date.now() - 1); await f.service.pruneReservations();
    expect(f.operationRepo.createQueryBuilder).toHaveBeenCalledWith('operation');
    expect(f.discovery.take).toHaveBeenCalledWith(100);
    expect(f.operationRepo.delete).toHaveBeenCalledWith(expect.objectContaining({ id: f.rows[0].id, organizationId: principal.orgId }));
  });

  it('maps database failure to an explicit unavailable error without inventing a result', async () => {
    const f = fixture(); f.operationRepo.save.mockRejectedValueOnce(new Error('Synthetic unavailable database'));
    await expect(f.service.reserve(principal, request())).rejects.toBeInstanceOf(HttpException); expect(f.rows).toHaveLength(0);
  });

  it('stores an immutable private draft with the original operation expiry and same manager', async () => {
    const f = fixture(), op = await f.service.reserve(principal, designRequest());
    await f.service.materializeDesign(principal, op.id, designInput);
    const draft = await f.service.readDesignDraft(principal, op.id, f.manager);
    expect(draft.operationId).toBe(op.id); expect(draft.expiresAt).toBe(op.expiresAt);
    expect(draft.body.spec).toEqual({ name: 'Menu', blocks: [{ type: 'body', text: 'Soup\nSandwich' }] });
    expect(draft.sha256).toMatch(/^[a-f0-9]{64}$/); expect(draft.storedBytes).toBeGreaterThan(0);
    expect(f.usage.usedBytes).toHaveBeenCalledWith(principal.orgId, f.manager);
    const library = await f.designs.createFromSpec.mock.results[0].value;
    library.canvasData.canvasJSON = { edited: true };
    expect((await f.service.readDesignDraft(principal, op.id)).body.canvas.canvasJSON).not.toEqual({ edited: true });
    const publicResult = await f.service.read(principal, { id: op.id });
    expect(publicResult).not.toHaveProperty('body'); expect(publicResult).not.toHaveProperty('snapshot');
  });

  it('exact creation replay never recreates an expired or absent private snapshot', async () => {
    const f = fixture(), op = await f.service.reserve(principal, designRequest());
    const result = await f.service.materializeDesign(principal, op.id, designInput);
    f.draftRows.length = 0;
    expect(await f.service.materializeDesign(principal, op.id, designInput)).toEqual(result);
    await expect(f.service.readDesignDraft(principal, op.id)).rejects.toMatchObject({ status: 409 });
    expect(f.draftRepo.save).toHaveBeenCalledTimes(1); expect(f.designs.createFromSpec).toHaveBeenCalledTimes(1);
  });

  it.each([{ orgId: 'foreign' }, { userId: 'other-creator' }, { apiKeyId: 'other-key' }])('keeps snapshot content bound to its original principal %j', async delta => {
    const f = fixture(), op = await f.service.reserve(principal, designRequest());
    await f.service.materializeDesign(principal, op.id, designInput);
    await expect(f.service.readDesignDraft({ ...principal, ...delta }, op.id)).rejects.toMatchObject({ status: 404 });
  });

  it('rechecks the original key and current actor before returning private content', async () => {
    const f = fixture(), op = await f.service.reserve(principal, designRequest());
    await f.service.materializeDesign(principal, op.id, designInput); f.key.revokedAt = new Date();
    await expect(f.service.readDesignDraft(principal, op.id)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('expires/prunes temporary snapshots while preserving creation receipt and normal library design', async () => {
    const f = fixture(), op = await f.service.reserve(principal, designRequest());
    const result = await f.service.materializeDesign(principal, op.id, designInput);
    await f.service.pruneDesignDrafts(); expect(f.draftRepo.delete).not.toHaveBeenCalled();
    jest.useFakeTimers(); jest.setSystemTime(new Date(new Date(op.expiresAt).getTime() + 1));
    try {
      await expect(f.service.readDesignDraft(principal, op.id)).rejects.toMatchObject({ status: 410 });
      await f.service.pruneDesignDrafts(); expect(f.draftRows).toHaveLength(0); expect(f.rows).toHaveLength(1);
      expect(f.draftRepo.find).toHaveBeenCalledWith(expect.objectContaining({ take: 100, order: { expiresAt: 'ASC' }, select: { organizationId: true, operationId: true, expiresAt: true } }));
      expect(f.draftRepo.findOne).toHaveBeenCalledWith(expect.objectContaining({ select: { organizationId: true, operationId: true, expiresAt: true }, lock: { mode: 'pessimistic_write' } }));
      expect(f.draftRepo.delete).toHaveBeenCalledWith(expect.objectContaining({ organizationId: principal.orgId, operationId: op.id }));
      expect((await f.service.read(principal, { id: op.id })).state).toBe('completed');
      expect(result.state).toBe('completed'); expect(f.designs.createFromSpec).toHaveBeenCalledTimes(1);
    } finally { jest.useRealTimers(); }
  });

  it('skips an expired draft while retained publication plans still pin it', async () => {
    const f = fixture(), op = await f.service.reserve(principal, designRequest());
    await f.service.materializeDesign(principal, op.id, designInput);
    jest.useFakeTimers(); jest.setSystemTime(new Date(Date.parse(op.expiresAt) + 1));
    try {
      f.planRepo.count.mockResolvedValue(1);
      await f.service.pruneDesignDrafts();
      expect(f.planRepo.count).toHaveBeenCalledWith({ where: { organizationId: principal.orgId, draftOperationId: op.id } });
      expect(f.draftRepo.delete).not.toHaveBeenCalled(); expect(f.draftRows).toHaveLength(1);
      f.planRepo.count.mockResolvedValue(0);
      await f.service.pruneDesignDrafts(); expect(f.draftRows).toHaveLength(0);
    } finally { jest.useRealTimers(); }
  });

  it('rejects tampered snapshot integrity and an inactive supplied read manager', async () => {
    const f = fixture(), op = await f.service.reserve(principal, designRequest());
    await f.service.materializeDesign(principal, op.id, designInput);
    f.draftRows[0].snapshot.canvas.backgroundColor = 'tampered';
    await expect(f.service.readDesignDraft(principal, op.id)).rejects.toMatchObject({ status: 500 });
    await expect(f.service.readDesignDraft(principal, op.id, {} as EntityManager)).rejects.toMatchObject({ status: 500 });
  });

  it('rejects excessive compact bytes before snapshot storage', async () => {
    const f = fixture(); f.settings.AGENT_DESIGN_DRAFT_MAX_BYTES = 4096;
    const input = { name: 'Large private draft', blocks: [{ type: 'body' as const, text: 'x'.repeat(3000) }] };
    const op = await f.service.reserve(principal, { ...request(), requestFingerprint: createHash('sha256').update(serializeAgentDesignRequest(input)).digest('hex') });
    await expect(f.service.materializeDesign(principal, op.id, input)).rejects.toMatchObject({ status: 400 });
    expect(f.draftRepo.save).not.toHaveBeenCalled(); expect(f.rows[0].result).toBeUndefined();
  });

  it('refuses database byte counts beyond the configured limit even when compact encoding fits', async () => {
    const f = fixture(); f.settings.AGENT_DESIGN_DRAFT_MAX_BYTES = 4096;
    f.draftRepo.save.mockImplementationOnce(async value => Object.assign(value, { storedBytes: 4097 }));
    const op = await f.service.reserve(principal, designRequest());
    await expect(f.service.materializeDesign(principal, op.id, designInput)).rejects.toMatchObject({ status: 400 });
    expect(f.rows[0].result).toBeUndefined();
  });

  it.each([Number.NaN, Number.MAX_SAFE_INTEGER])('fails closed on unavailable or over-limit combined storage (%s)', async used => {
    const f = fixture(); f.usage.usedBytes.mockResolvedValueOnce(used);
    const op = await f.service.reserve(principal, designRequest());
    await expect(f.service.materializeDesign(principal, op.id, designInput)).rejects.toMatchObject({ status: Number.isNaN(used) ? 500 : 403 });
    expect(f.rows[0].result).toBeUndefined();
  });
});
