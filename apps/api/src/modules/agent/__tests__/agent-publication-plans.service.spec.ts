import { ConflictException, ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import type { DataSource, EntityManager } from 'typeorm';
import {
  OrgPlan, OrgRole, SystemRole, parseRenderableDesignSpec,
  serializeAgentDesignDraft, serializeAgentPublicationRequest,
} from '@vewport/shared-types';
import type { AgentDesignDraftSnapshot, AgentPublicationContext, PrepareAgentPublicationRequest } from '@vewport/shared-types';
import type { EnvConfig } from '../../../config/app.config';
import type { StorageUsageService } from '../../../common/storage-usage/storage-usage.service';
import { buildDesignFromSpec } from '../../designs/design-builder';
import { Design } from '../../designs/entities/design.entity';
import { Membership } from '../../organizations/entities/membership.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import type { ScreensService } from '../../screens/screens.service';
import { User } from '../../users/entities/user.entity';
import type { AgentOperationsService } from '../agent-operations.service';
import { AgentPublicationPlansService } from '../agent-publication-plans.service';
import { AgentOperation } from '../entities/agent-operation.entity';
import { AgentPublicationPlan } from '../entities/agent-publication-plan.entity';
import type { PublicationPlanContextService } from '../publication-plan-context.service';
import type { PublicationRevisionsService } from '../publication-revisions.service';

const NOW = Date.parse('2030-01-01T12:00:00.000Z');
const ORG = '11111111-1111-4111-8111-111111111111';
const CREATOR = '22222222-2222-4222-8222-222222222222';
const KEY = '33333333-3333-4333-8333-333333333333';
const PUBLISH = 'c4444444-4444-4444-8444-444444444444';
const DRAFT = 'a5555555-5555-4555-8555-555555555555';
const SCREEN = 'b6666666-6666-4666-8666-666666666666';
const DESIGN = '77777777-7777-4777-8777-777777777777';
const REVIEWER = '88888888-8888-4888-8888-888888888888';
const OTHER = '99999999-9999-4999-8999-999999999999';
const principal = { orgId: ORG, userId: CREATOR, apiKeyId: KEY };
const input: PrepareAgentPublicationRequest = { draftOperationId: DRAFT, screenId: SCREEN };
const sha = (value: string): string => createHash('sha256').update(value).digest('hex');
type Lookup = { where: Record<string, unknown> };

function matches(row: object, where: Record<string, unknown>): boolean {
  const fields = row as Record<string, unknown>;
  return Object.entries(where).every(([key, value]) => fields[key] === value);
}

/** Transaction snapshot simulates rollback only; it does not claim SQL locking/JSONB proof. */
function fixture() {
  // Keep JSON in the Jest realm, matching pg's JSON decoder and the canonical
  // draft parser's plain-object boundary (structuredClone uses the host realm).
  const cloneBody = (value: AgentDesignDraftSnapshot['body']): AgentDesignDraftSnapshot['body'] => {
    const parsed: unknown = JSON.parse(JSON.stringify(value));
    return parsed as AgentDesignDraftSnapshot['body'];
  };
  const plans: AgentPublicationPlan[] = [];
  const settings: Record<string, number | string> = { AGENT_PUBLICATION_MAX_PLAN_BYTES: 16_384, APP_URL: 'https://dashboard.fixture.invalid' };
  const authority = { revoked: false };
  const storage = { storedBytesOverride: undefined as number | undefined };
  const operation: AgentOperation = Object.assign(new AgentOperation(), {
    id: PUBLISH, organizationId: ORG, createdByUserId: CREATOR, apiKeyId: KEY,
    action: 'publish', requestFingerprint: sha(serializeAgentPublicationRequest(input)),
    createdAt: new Date(NOW - 1000), expiresAt: new Date(NOW + 60 * 60_000),
    retainedUntil: new Date(NOW + 7 * 86_400_000), result: null, completedAt: null, cancelledAt: null,
  });
  const spec = parseRenderableDesignSpec({ name: 'Owned notice', blocks: [{ type: 'body', text: 'Temporary opening hours' }] });
  const canvas = buildDesignFromSpec(spec);
  const body = { format: 1 as const, sourceDesignId: DESIGN, spec, canvas, animation: null };
  const draft: AgentDesignDraftSnapshot = {
    operationId: DRAFT, sourceDesignId: DESIGN, sha256: sha(serializeAgentDesignDraft(body)),
    storedBytes: Buffer.byteLength(serializeAgentDesignDraft(body)), expiresAt: new Date(NOW + 30 * 60_000).toISOString(), body,
  };
  const design: Design = Object.assign(new Design(), {
    id: DESIGN, organizationId: ORG, createdById: CREATOR, disabledAt: null,
    name: spec.name, canvasData: cloneBody(body).canvas, animationData: null,
  });
  const creator = Object.assign(new User(), { id: CREATOR, systemRole: SystemRole.USER });
  const reviewer: User = Object.assign(new User(), {
    id: REVIEWER, systemRole: SystemRole.USER, deletedAt: null, disabledAt: null,
    mustSetPassword: false, emailVerified: true,
  });
  const member = Object.assign(new Membership(), { organizationId: ORG, userId: REVIEWER, isActive: true, role: OrgRole.OWNER });
  const context: AgentPublicationContext = {
    capturedAt: new Date(NOW).toISOString(),
    target: { id: SCREEN, name: 'Owned screen', slug: 'owned-screen', width: 1920, height: 1080 },
    priorAssignment: { playlistId: null, groupId: null, kioskAppId: null },
    effective: { kind: null, referenceId: null, fingerprint: 'a'.repeat(64), nextBoundaryAt: null },
    revisions: [
      { kind: 'organization', resourceId: ORG, incarnationId: OTHER, revision: '1' },
      { kind: 'screen', resourceId: SCREEN, incarnationId: OTHER, revision: '1' },
      { kind: 'design', resourceId: DESIGN, incarnationId: OTHER, revision: '1' },
    ],
  };
  const operationRepo = {
    findOne: jest.fn(async ({ where }: Lookup) => matches(operation, where) ? operation : null),
    save: jest.fn(async (): Promise<never> => { throw new Error('Preparation must not complete or rewrite the operation'); }),
  };
  const planRepo = {
    findOne: jest.fn(async ({ where }: Lookup) => plans.find(row => matches(row, where)) ?? null),
    create: jest.fn((value: Partial<AgentPublicationPlan>) => Object.assign(new AgentPublicationPlan(), value)),
    save: jest.fn(async (row: AgentPublicationPlan) => {
      row.storedBytes = storage.storedBytesOverride ?? Buffer.byteLength(JSON.stringify(row.context));
      plans.push(row);
      return row;
    }),
  };
  const orgRepo = { findOne: jest.fn(async ({ where }: Lookup) => Object.assign(new Organization(), {
    id: where.id, plan: OrgPlan.FREE, suspendedAt: null,
  })) };
  const userRepo = { findOne: jest.fn(async ({ where }: Lookup) => [creator, reviewer].find(row => matches(row, where)) ?? null) };
  const memberRepo = { findOne: jest.fn(async ({ where }: Lookup) => matches(member, where) ? member : null) };
  const designRepo = { findOne: jest.fn(async ({ where }: Lookup) => matches(design, where) ? design : null) };
  const repositories = new Map<unknown, unknown>([
    [AgentOperation, operationRepo], [AgentPublicationPlan, planRepo], [Organization, orgRepo],
    [User, userRepo], [Membership, memberRepo], [Design, designRepo],
  ]);
  const accessed: unknown[] = [];
  const manager = { queryRunner: { isTransactionActive: true }, getRepository: (entity: unknown): unknown => {
    accessed.push(entity);
    if (!repositories.has(entity)) throw new Error('Unexpected publication/programme repository access');
    return repositories.get(entity);
  } } as unknown as EntityManager;
  const transaction = jest.fn(async <T>(isolation: string, run: (value: EntityManager) => Promise<T>): Promise<T> => {
    expect(isolation).toBe('REPEATABLE READ');
    const before = structuredClone(plans);
    try { return await run(manager); }
    catch (error: unknown) { plans.splice(0, plans.length, ...before); throw error; }
  });
  const assertAuthority = jest.fn(async (_manager: EntityManager, _principal: typeof principal, _action: string): Promise<void> => {
    if (authority.revoked) throw new UnauthorizedException('Creator key revoked');
  });
  const readDesignDraft = jest.fn(async (_principal: typeof principal, draftId: string, _manager: EntityManager) => {
    if (draftId !== DRAFT) throw new NotFoundException('Private draft unavailable');
    return { ...draft, body: cloneBody(draft.body) };
  });
  const capture = jest.fn(async (_orgId: string, _screenId: string, _designId: string, _manager: EntityManager, at: Date) => ({
    ...structuredClone(context), capturedAt: at.toISOString(),
  }));
  const lockExpected = jest.fn(async (): Promise<void> => undefined);
  const findScreen = jest.fn(async (orgId: string, screenId: string) => {
    if (orgId !== ORG || screenId !== SCREEN) throw new NotFoundException('Screen unavailable');
    return { id: SCREEN };
  });
  const usedBytes = jest.fn(async (): Promise<number> => 0);
  const service = new AgentPublicationPlansService(
    { transaction } as unknown as DataSource,
    { get: (key: string) => settings[key] } as unknown as ConfigService<EnvConfig, true>,
    { assertAuthority, readDesignDraft } as unknown as AgentOperationsService,
    { capture } as unknown as PublicationPlanContextService,
    { lockExpected } as unknown as PublicationRevisionsService,
    { findOne: findScreen } as unknown as ScreensService,
    { usedBytes } as unknown as StorageUsageService,
  );
  return { service, plans, settings, authority, storage, operation, draft, design, creator, reviewer, member,
    context, operationRepo, planRepo, orgRepo, userRepo, memberRepo, designRepo, accessed, manager,
    transaction, assertAuthority, readDesignDraft, capture, lockExpected, findScreen, usedBytes };
}

describe('Agent publication plans (repository/transaction boundary fixture)', () => {
  beforeEach(() => { jest.useFakeTimers({ now: NOW }); });
  afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

  it('exact prepare retry keeps one plan and original dates, hides revisions, and leaves the operation reserved', async () => {
    const f = fixture();
    const first = await f.service.prepare(principal, PUBLISH, input);
    jest.setSystemTime(NOW + 5000);
    const replay = await f.service.prepare(principal, PUBLISH, input);
    expect(replay).toEqual(first);
    expect(first.expiresAt).toBe(f.draft.expiresAt);
    expect(f.plans).toHaveLength(1);
    expect(f.planRepo.save).toHaveBeenCalledTimes(1);
    expect(first.context).not.toHaveProperty('revisions');
    expect(JSON.stringify(first)).not.toContain('incarnationId');
    expect(first.reviewPath).toBe('/v1/agent/publication-reviews/' + PUBLISH);
    expect(first.reviewUrl).toBe('https://dashboard.fixture.invalid/agent/publications/' + PUBLISH);
    expect(f.operation).toMatchObject({ action: 'publish', result: null, completedAt: null, cancelledAt: null });
    expect(f.operationRepo.save).not.toHaveBeenCalled();
    expect(f.assertAuthority).toHaveBeenCalledTimes(2);
    expect(f.assertAuthority).toHaveBeenCalledWith(f.manager, principal, 'publish');
    expect(f.findScreen).toHaveBeenCalledWith(ORG, SCREEN, { userId: CREATOR, isSuperAdmin: false }, f.manager);
    expect(f.usedBytes).toHaveBeenCalledWith(ORG, f.manager);
    expect(new Set(f.accessed)).toEqual(new Set([Organization, AgentOperation, AgentPublicationPlan, User, Design]));
  });

  it.each(['fingerprint', 'cancelled', 'expired', 'wrong-action', 'authority'] as const)('refuses %s before creating a plan', async reason => {
    const f = fixture();
    if (reason === 'fingerprint') f.operation.requestFingerprint = 'b'.repeat(64);
    if (reason === 'cancelled') f.operation.cancelledAt = new Date(NOW);
    if (reason === 'expired') f.operation.expiresAt = new Date(NOW);
    if (reason === 'wrong-action') f.operation.action = 'create_design';
    if (reason === 'authority') f.authority.revoked = true;
    await expect(f.service.prepare(principal, PUBLISH, input)).rejects.toMatchObject({ status: reason === 'expired' ? 410 : reason === 'authority' ? 401 : 409 });
    expect(f.plans).toHaveLength(0);
    expect(f.planRepo.save).not.toHaveBeenCalled();
    expect(f.capture).not.toHaveBeenCalled();
  });

  it('normalizes uppercase UUID inputs before lookup and exact retry comparison', async () => {
    const f = fixture();
    const prepared = await f.service.prepare(principal, PUBLISH.toUpperCase(), {
      draftOperationId: DRAFT.toUpperCase(), screenId: SCREEN.toUpperCase(),
    });
    expect(await f.service.prepare(principal, PUBLISH, input)).toEqual(prepared);
    expect(f.plans).toHaveLength(1);
    expect(f.planRepo.save).toHaveBeenCalledTimes(1);
    expect(f.readDesignDraft).toHaveBeenCalledWith(principal, DRAFT, f.manager);
    expect(f.plans[0]).toMatchObject({ id: PUBLISH, draftOperationId: DRAFT, screenId: SCREEN });
  });

  it.each(['orgId', 'userId', 'apiKeyId'] as const)('refuses operation access through a foreign %s', async field => {
    const f = fixture();
    await expect(f.service.prepare({ ...principal, [field]: OTHER }, PUBLISH, input)).rejects.toBeInstanceOf(NotFoundException);
    expect(f.planRepo.save).not.toHaveBeenCalled();
    expect(f.readDesignDraft).not.toHaveBeenCalled();
  });

  it.each(['canvas', 'animation', 'name'] as const)('refuses a live library %s change while retaining the private draft', async changed => {
    const f = fixture();
    const immutable = structuredClone(f.draft);
    if (changed === 'canvas') f.design.canvasData = { ...f.draft.body.canvas, width: f.draft.body.canvas.width + 1 };
    if (changed === 'animation') f.design.animationData = { fixture: 'changed' };
    if (changed === 'name') f.design.name = 'Independent edit';
    await expect(f.service.prepare(principal, PUBLISH, input)).rejects.toBeInstanceOf(ConflictException);
    expect(f.draft).toEqual(immutable);
    expect(f.planRepo.save).not.toHaveBeenCalled();
  });

  it.each(['revision', 'added-resource'] as const)('invalidates an existing plan after a %s change', async changed => {
    const f = fixture();
    await f.service.prepare(principal, PUBLISH, input);
    const before = structuredClone(f.plans[0]);
    if (changed === 'revision') f.context.revisions = f.context.revisions.map(row => row.kind === 'screen' ? { ...row, revision: '2' } : row);
    else f.context.revisions.push({ kind: 'playlist', resourceId: OTHER, incarnationId: OTHER, revision: '1' });
    await expect(f.service.read(principal, PUBLISH)).rejects.toBeInstanceOf(ConflictException);
    expect(f.plans).toEqual([before]);
    expect(f.planRepo.save).toHaveBeenCalledTimes(1);
  });

  it('ignores only capture time on read and returns the original context timestamp', async () => {
    const f = fixture();
    const prepared = await f.service.prepare(principal, PUBLISH, input);
    jest.setSystemTime(NOW + 15_000);
    expect(await f.service.read(principal, PUBLISH)).toEqual(prepared);
    expect(f.capture.mock.calls[1]?.[4].toISOString()).toBe(new Date(NOW + 15_000).toISOString());
  });

  it.each(['stored-budget', 'storage-overage'] as const)('rolls back a newly saved plan on %s refusal', async reason => {
    const f = fixture();
    f.settings.AGENT_PUBLICATION_MAX_PLAN_BYTES = 4096;
    if (reason === 'stored-budget') f.storage.storedBytesOverride = 4097;
    else f.usedBytes.mockResolvedValue(Number.MAX_SAFE_INTEGER);
    await expect(f.service.prepare(principal, PUBLISH, input)).rejects.toMatchObject({ status: reason === 'stored-budget' ? 400 : 403 });
    expect(f.planRepo.save).toHaveBeenCalledTimes(1);
    expect(f.plans).toHaveLength(0);
    expect(f.operationRepo.save).not.toHaveBeenCalled();
    expect(f.operation.result).toBeNull();
  });

  it('rejects oversized serialized context before saving and invalid configured budgets', async () => {
    const f = fixture();
    f.settings.AGENT_PUBLICATION_MAX_PLAN_BYTES = 4096;
    f.context.target.name = 'x'.repeat(4097);
    await expect(f.service.prepare(principal, PUBLISH, input)).rejects.toMatchObject({ status: 400 });
    expect(f.planRepo.save).not.toHaveBeenCalled();
    f.settings.AGENT_PUBLICATION_MAX_PLAN_BYTES = 4095;
    await expect(f.service.prepare(principal, PUBLISH, input)).rejects.toMatchObject({ status: 500 });
    expect(f.plans).toHaveLength(0);
  });

  it.each([OrgRole.OWNER, OrgRole.ADMIN])('allows a fresh %s to review another creator without granting publication authority', async role => {
    const f = fixture();
    await f.service.prepare(principal, PUBLISH, input);
    f.member.role = role;
    const review = await f.service.review(ORG, REVIEWER, PUBLISH);
    expect(review.body).toEqual(f.draft.body);
    expect(review.context).not.toHaveProperty('revisions');
    expect(f.memberRepo.findOne).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: ORG, userId: REVIEWER, isActive: true } }));
    expect(f.assertAuthority).toHaveBeenLastCalledWith(f.manager, principal, 'publish');
    expect(f.operationRepo.save).not.toHaveBeenCalled();
  });

  it('conceals another creator plan from an EDITOR and rechecks reviewer membership/account state', async () => {
    const f = fixture();
    await f.service.prepare(principal, PUBLISH, input);
    f.member.role = OrgRole.EDITOR;
    await expect(f.service.review(ORG, REVIEWER, PUBLISH)).rejects.toBeInstanceOf(NotFoundException);
    f.member.role = OrgRole.OWNER;
    f.member.isActive = false;
    await expect(f.service.review(ORG, REVIEWER, PUBLISH)).rejects.toBeInstanceOf(ForbiddenException);
    f.member.isActive = true;
    f.reviewer.disabledAt = new Date(NOW);
    await expect(f.service.review(ORG, REVIEWER, PUBLISH)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses creator revocation even when a current OWNER reviews, and refuses expired plans without renewal', async () => {
    const f = fixture();
    await f.service.prepare(principal, PUBLISH, input);
    f.authority.revoked = true;
    await expect(f.service.review(ORG, REVIEWER, PUBLISH)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(f.service.read(principal, PUBLISH)).rejects.toBeInstanceOf(UnauthorizedException);
    f.authority.revoked = false;
    jest.setSystemTime(Date.parse(f.draft.expiresAt));
    await expect(f.service.read(principal, PUBLISH)).rejects.toMatchObject({ status: 410 });
    expect(f.planRepo.save).toHaveBeenCalledTimes(1);
    expect(f.plans[0]?.createdAt.toISOString()).toBe(new Date(NOW).toISOString());
  });
});
