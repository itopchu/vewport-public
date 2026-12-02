import { ConflictException, ForbiddenException, GoneException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { AgentPublicationDecisionSnapshot, DecideAgentPublicationRequest } from '@vewport/shared-types';
import type { DataSource, EntityManager } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import { Organization } from '../../organizations/entities/organization.entity';
import type { AgentOperationPrincipal } from '../agent-operations.service';
import { AgentPublicationDecisionsService } from '../agent-publication-decisions.service';
import type { AgentPublicationPlansService } from '../agent-publication-plans.service';
import type { AgentPublicationRestoresService } from '../agent-publication-restores.service';
import { AgentPublicationDecision } from '../entities/agent-publication-decision.entity';
import { AgentPublicationPlan } from '../entities/agent-publication-plan.entity';

const NOW = Date.parse('2030-01-01T12:00:00.000Z');
const ORG = '11111111-1111-4111-8111-111111111111';
const PLAN = 'a2222222-2222-4222-8222-222222222222';
const REVIEWER = '33333333-3333-4333-8333-333333333333';
const OTHER = '44444444-4444-4444-8444-444444444444';
const NONCE_A = 'b5555555-5555-4555-8555-555555555555';
const NONCE_B = 'c6666666-6666-4666-8666-666666666666';
const NONCE_C = 'd7777777-7777-4777-8777-777777777777';
const principal: AgentOperationPrincipal = { orgId: ORG, userId: REVIEWER, apiKeyId: OTHER };
const approve = (): DecideAgentPublicationRequest => ({ clientNonce: NONCE_A, decision: 'approved', expectedDecisionId: null });
type Lookup = { where: Record<string, unknown>; order?: { sequence: 'DESC' } };

function matches(row: object, where: Record<string, unknown>): boolean {
  const values = row as Record<string, unknown>;
  return Object.entries(where).every(([key, value]) => values[key] === value);
}

/** Keep JSON in Jest's realm, as with pg JSON decoding; copy Date columns explicitly. */
function copyDecision(row: AgentPublicationDecision): AgentPublicationDecision {
  const record: unknown = JSON.parse(JSON.stringify(row.record));
  return Object.assign(new AgentPublicationDecision(), row, {
    record: record as AgentPublicationDecisionSnapshot,
    createdAt: new Date(row.createdAt.getTime()), expiresAt: new Date(row.expiresAt.getTime()),
  });
}

/** Snapshot rollback exercises service boundaries, not PostgreSQL constraints/locking. */
function fixture() {
  const events: AgentPublicationDecision[] = [];
  const settings: Record<string, number> = { AGENT_PUBLICATION_MAX_DECISIONS: 8, AGENT_PUBLICATION_APPROVAL_TTL_SECONDS: 600 };
  const validation = { failure: null as Error | null };
  const org = Object.assign(new Organization(), { id: ORG, suspendedAt: null });
  const plan = Object.assign(new AgentPublicationPlan(), {
    id: PLAN, organizationId: ORG, createdByUserId: REVIEWER, apiKeyId: OTHER,
    contextSha256: 'a'.repeat(64), draftSha256: 'b'.repeat(64),
    createdAt: new Date(NOW - 1000), expiresAt: new Date(NOW + 30 * 60_000),
  });
  const trace: string[] = [];
  const orgRepo = { findOne: jest.fn(async ({ where }: Lookup) => {
    trace.push('organization');
    return matches(org, where) ? org : null;
  }) };
  const planRepo = {
    findOne: jest.fn(async ({ where }: Lookup) => {
      trace.push('plan');
      return matches(plan, where) ? plan : null;
    }),
    save: jest.fn(async (): Promise<never> => { throw new Error('Consent must not modify the prepared plan'); }),
  };
  const decisionRepo = {
    findOne: jest.fn(async ({ where, order }: Lookup) => {
      trace.push('decision-read');
      const found = events.filter(row => matches(row, where));
      if (order?.sequence === 'DESC') found.sort((left, right) => right.sequence - left.sequence);
      return found[0] ? copyDecision(found[0]) : null;
    }),
    count: jest.fn(async ({ where }: Lookup) => events.filter(row => matches(row, where)).length),
    create: jest.fn((value: Partial<AgentPublicationDecision>) => Object.assign(new AgentPublicationDecision(), value)),
    save: jest.fn(async (value: AgentPublicationDecision) => {
      if (events.some(row => row.organizationId === value.organizationId && row.planId === value.planId
        && (row.clientNonce === value.clientNonce || row.sequence === value.sequence))) {
        throw new Error('Duplicate synthetic decision identity');
      }
      const stored = copyDecision(value);
      stored.storedBytes = Buffer.byteLength(JSON.stringify(stored.record));
      events.push(stored);
      return copyDecision(stored);
    }),
  };
  const repositories = new Map<unknown, unknown>([
    [Organization, orgRepo], [AgentPublicationPlan, planRepo], [AgentPublicationDecision, decisionRepo],
  ]);
  const accessed: unknown[] = [];
  const manager = { queryRunner: { isTransactionActive: true }, getRepository: (entity: unknown): unknown => {
    accessed.push(entity);
    if (!repositories.has(entity)) throw new Error('Unexpected programme or operation repository access');
    return repositories.get(entity);
  } } as unknown as EntityManager;
  const transaction = jest.fn(async <T>(isolation: string, run: (value: EntityManager) => Promise<T>): Promise<T> => {
    expect(isolation).toBe('REPEATABLE READ');
    const before = events.map(copyDecision);
    try { return await run(manager); }
    catch (error: unknown) { events.splice(0, events.length, ...before); throw error; }
  });
  const review = jest.fn(async (_orgId: string, _reviewerId: string, _id: string, _manager: EntityManager): Promise<void> => {
    trace.push('review-validation');
    if (validation.failure) throw validation.failure;
  });
  const read = jest.fn(async (_principal: AgentOperationPrincipal, _id: string, _manager: EntityManager): Promise<void> => {
    trace.push('key-validation');
    if (validation.failure) throw validation.failure;
  });
  const assertStorageBudget = jest.fn(async (_manager: EntityManager, _org: Organization): Promise<void> => undefined);
  const service = new AgentPublicationDecisionsService(
    { transaction } as unknown as DataSource,
    { get: (key: string) => settings[key] } as unknown as ConfigService<EnvConfig, true>,
    { review, read, assertStorageBudget } as unknown as AgentPublicationPlansService,
    { review, read } as unknown as AgentPublicationRestoresService,
  );
  return { service, events, settings, validation, org, plan, trace, orgRepo, planRepo, decisionRepo,
    accessed, manager, transaction, review, read, assertStorageBudget };
}

describe('Agent publication decisions (synthetic transaction boundary)', () => {
  beforeEach(() => { jest.useFakeTimers({ now: NOW }); });
  afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

  it('records the first approval with immutable plan hashes, an original receipt, and no programme writes', async () => {
    const f = fixture();
    const result = await f.service.decide(ORG, REVIEWER, PLAN, approve());
    expect(result).toMatchObject({ planId: PLAN, currentRequest: true,
      receipt: { planId: PLAN, reviewerUserId: REVIEWER, decision: 'approved', sequence: 1, createdAt: new Date(NOW).toISOString() } });
    expect(result.current).toEqual(result.receipt);
    expect(result.receipt.expiresAt).toBe(new Date(NOW + 600_000).toISOString());
    expect(f.events).toHaveLength(1);
    expect(f.events[0]).toMatchObject({ organizationId: ORG, planId: PLAN, clientNonce: NONCE_A,
      expectedDecisionId: null, contextSha256: f.plan.contextSha256, draftSha256: f.plan.draftSha256 });
    expect(result.receipt).not.toHaveProperty('clientNonce');
    expect(result.receipt).not.toHaveProperty('contextSha256');
    expect(f.review).toHaveBeenCalledWith(ORG, REVIEWER, PLAN, f.manager);
    expect(f.assertStorageBudget).toHaveBeenCalledWith(f.manager, f.org);
    expect(f.planRepo.save).not.toHaveBeenCalled();
    expect(new Set(f.accessed)).toEqual(new Set([Organization, AgentPublicationPlan, AgentPublicationDecision]));
  });

  it('withdraws approval and returns the historical approval on old-nonce retry without reviving it', async () => {
    const f = fixture();
    const first = await f.service.decide(ORG, REVIEWER, PLAN, approve());
    jest.setSystemTime(NOW + 1000);
    const withdrawn = await f.service.decide(ORG, REVIEWER, PLAN, {
      clientNonce: NONCE_B, decision: 'rejected', expectedDecisionId: first.receipt.id,
    });
    jest.setSystemTime(NOW + 2000);
    const replay = await f.service.decide(ORG, REVIEWER, PLAN, approve());
    expect(withdrawn.current).toMatchObject({ decision: 'rejected', sequence: 2 });
    expect(withdrawn.receipt.expiresAt).toBe(f.plan.expiresAt.toISOString());
    expect(replay).toEqual({ planId: PLAN, receipt: first.receipt, current: withdrawn.receipt, currentRequest: false });
    expect(f.events.map(row => row.decision)).toEqual(['approved', 'rejected']);
    expect(f.decisionRepo.save).toHaveBeenCalledTimes(2);
    expect(f.review).toHaveBeenCalledTimes(3);
  });

  it('replays an expired approval with its original dates and requires a fresh nonce/CAS to renew it', async () => {
    const f = fixture();
    const first = await f.service.decide(ORG, REVIEWER, PLAN, approve());
    jest.setSystemTime(NOW + 11 * 60_000);
    const oldReplay = await f.service.decide(ORG, REVIEWER, PLAN, approve());
    expect(oldReplay.receipt).toEqual(first.receipt);
    expect(Date.parse(oldReplay.receipt.expiresAt)).toBeLessThan(Date.now());
    expect(f.decisionRepo.save).toHaveBeenCalledTimes(1);
    const renewed = await f.service.decide(ORG, REVIEWER, PLAN, {
      clientNonce: NONCE_B, decision: 'approved', expectedDecisionId: first.receipt.id,
    });
    expect(renewed.receipt).toMatchObject({ sequence: 2, decision: 'approved',
      createdAt: new Date(NOW + 11 * 60_000).toISOString(), expiresAt: new Date(NOW + 21 * 60_000).toISOString() });
    expect(await f.service.decide(ORG, REVIEWER, PLAN, approve())).toEqual({
      planId: PLAN, receipt: first.receipt, current: renewed.receipt, currentRequest: false,
    });
    expect(f.events).toHaveLength(2);
  });

  it('caps approval validity at an earlier plan expiry', async () => {
    const f = fixture(); f.plan.expiresAt = new Date(NOW + 2 * 60_000);
    const result = await f.service.decide(ORG, REVIEWER, PLAN, approve());
    expect(result.receipt.expiresAt).toBe(f.plan.expiresAt.toISOString());
  });

  it.each(['actor', 'decision', 'expectedDecisionId'] as const)('rejects the same nonce with a changed %s', async changed => {
    const f = fixture();
    const first = await f.service.decide(ORG, REVIEWER, PLAN, approve());
    const request = approve();
    if (changed === 'decision') request.decision = 'rejected';
    if (changed === 'expectedDecisionId') request.expectedDecisionId = first.receipt.id;
    await expect(f.service.decide(ORG, changed === 'actor' ? OTHER : REVIEWER, PLAN, request)).rejects.toBeInstanceOf(ConflictException);
    expect(f.events).toHaveLength(1);
    expect(f.decisionRepo.save).toHaveBeenCalledTimes(1);
  });

  it('rejects a stale compare-and-set after another decision, including an obsolete null baseline', async () => {
    const f = fixture();
    const first = await f.service.decide(ORG, REVIEWER, PLAN, approve());
    const second = await f.service.decide(ORG, REVIEWER, PLAN, { clientNonce: NONCE_B, decision: 'rejected', expectedDecisionId: first.receipt.id });
    for (const expectedDecisionId of [null, first.receipt.id]) {
      await expect(f.service.decide(ORG, REVIEWER, PLAN, { clientNonce: NONCE_C, decision: 'approved', expectedDecisionId })).rejects.toBeInstanceOf(ConflictException);
    }
    expect((await f.service.readForReviewer(ORG, REVIEWER, PLAN)).current).toEqual(second.receipt);
    expect(f.events).toHaveLength(2);
  });

  it('permits exact replay at capacity but refuses a new decision identity', async () => {
    const f = fixture(); f.settings.AGENT_PUBLICATION_MAX_DECISIONS = 2;
    const first = await f.service.decide(ORG, REVIEWER, PLAN, approve());
    const second = await f.service.decide(ORG, REVIEWER, PLAN, { clientNonce: NONCE_B, decision: 'rejected', expectedDecisionId: first.receipt.id });
    await expect(f.service.decide(ORG, REVIEWER, PLAN, approve())).resolves.toMatchObject({ receipt: first.receipt, current: second.receipt, currentRequest: false });
    await expect(f.service.decide(ORG, REVIEWER, PLAN, { clientNonce: NONCE_C, decision: 'approved', expectedDecisionId: second.receipt.id }))
      .rejects.toMatchObject({ status: 429, response: { code: 'AGENT_REVIEW_DECISION_CAPACITY' } });
    expect(f.events).toHaveLength(2);
    expect(f.decisionRepo.save).toHaveBeenCalledTimes(2);
  });

  it.each(['authority', 'stale', 'expired'] as const)('revalidates %s even for an already recorded nonce', async reason => {
    const f = fixture();
    await f.service.decide(ORG, REVIEWER, PLAN, approve());
    f.validation.failure = reason === 'authority' ? new ForbiddenException('Reviewer lost authority')
      : reason === 'stale' ? new ConflictException('Resources changed') : new GoneException('Plan expired');
    await expect(f.service.decide(ORG, REVIEWER, PLAN, approve())).rejects.toBe(f.validation.failure);
    expect(f.events).toHaveLength(1);
    expect(f.decisionRepo.save).toHaveBeenCalledTimes(1);
  });

  it('rolls back an approval on storage failure and retries its same identity safely', async () => {
    const f = fixture();
    f.assertStorageBudget.mockRejectedValueOnce(new ForbiddenException('Storage budget exceeded'));
    await expect(f.service.decide(ORG, REVIEWER, PLAN, approve())).rejects.toBeInstanceOf(ForbiddenException);
    expect(f.events).toHaveLength(0);
    const retry = await f.service.decide(ORG, REVIEWER, PLAN, approve());
    expect(retry.current).toMatchObject({ decision: 'approved', sequence: 1 });
    expect(f.decisionRepo.save).toHaveBeenCalledTimes(2);
  });

  it('reserves the final history slot for withdrawal instead of another approval', async () => {
    const f = fixture(); f.settings.AGENT_PUBLICATION_MAX_DECISIONS = 2;
    const first = await f.service.decide(ORG, REVIEWER, PLAN, approve());
    await expect(f.service.decide(ORG, REVIEWER, PLAN, { clientNonce: NONCE_B, decision: 'approved', expectedDecisionId: first.receipt.id }))
      .rejects.toMatchObject({ status: 429 });
    const last = await f.service.decide(ORG, REVIEWER, PLAN, { clientNonce: NONCE_C, decision: 'rejected', expectedDecisionId: first.receipt.id });
    expect(last.current).toMatchObject({ decision: 'rejected', sequence: 2 });
    expect(f.events).toHaveLength(2);
  });

  it('permits one charged withdrawal when the operator lowered the cap or storage is full', async () => {
    const f = fixture();
    const first = await f.service.decide(ORG, REVIEWER, PLAN, approve());
    const second = await f.service.decide(ORG, REVIEWER, PLAN, { clientNonce: NONCE_B, decision: 'approved', expectedDecisionId: first.receipt.id });
    f.settings.AGENT_PUBLICATION_MAX_DECISIONS = 2;
    f.assertStorageBudget.mockRejectedValue(new ForbiddenException('Storage budget exceeded'));
    const last = await f.service.decide(ORG, REVIEWER, PLAN, { clientNonce: NONCE_C, decision: 'rejected', expectedDecisionId: second.receipt.id });
    expect(last.current).toMatchObject({ decision: 'rejected', sequence: 3 });
    expect(f.events).toHaveLength(3);
    expect(f.assertStorageBudget).toHaveBeenCalledTimes(2);
  });

  it('reserves hard-bound event256 for rejection and preserves its exact retry', async () => {
    const f = fixture(); f.settings.AGENT_PUBLICATION_MAX_DECISIONS = 256;
    await f.service.decide(ORG, REVIEWER, PLAN, approve());
    for (let sequence = 2; sequence <= 255; sequence++) {
      const row = copyDecision(f.events[0]!);
      row.id = 'f0000000-0000-4000-8000-' + sequence.toString(16).padStart(12, '0');
      row.clientNonce = row.id;
      row.expectedDecisionId = f.events.at(-1)!.id;
      row.sequence = sequence;
      row.record = { ...row.record, id: row.id, sequence };
      f.events.push(row);
    }
    const previous = f.events.at(-1)!.id;
    await expect(f.service.decide(ORG, REVIEWER, PLAN, { clientNonce: NONCE_B, decision: 'approved', expectedDecisionId: previous }))
      .rejects.toMatchObject({ status: 429 });
    const withdrawal = { clientNonce: NONCE_C, decision: 'rejected' as const, expectedDecisionId: previous };
    const last = await f.service.decide(ORG, REVIEWER, PLAN, withdrawal);
    expect(last.current).toMatchObject({ decision: 'rejected', sequence: 256 });
    expect(await f.service.decide(ORG, REVIEWER, PLAN, withdrawal)).toEqual(last);
    expect(f.events).toHaveLength(256);
  });

  it.each(['before-save', 'after-save'] as const)('refuses expiry %s without leaving an event', async phase => {
    const f = fixture();
    if (phase === 'before-save') f.plan.expiresAt = new Date(NOW);
    else f.assertStorageBudget.mockImplementationOnce(async () => { jest.setSystemTime(f.plan.expiresAt); });
    await expect(f.service.decide(ORG, REVIEWER, PLAN, approve())).rejects.toBeInstanceOf(GoneException);
    expect(f.events).toHaveLength(0);
    expect(f.decisionRepo.save).toHaveBeenCalledTimes(phase === 'after-save' ? 1 : 0);
  });

  it('normalizes uppercase plan and nonce identities before exact replay', async () => {
    const f = fixture();
    const first = await f.service.decide(ORG, REVIEWER, PLAN.toUpperCase(), { ...approve(), clientNonce: NONCE_A.toUpperCase() });
    expect(await f.service.decide(ORG, REVIEWER, PLAN, approve())).toEqual(first);
    expect(f.events[0]).toMatchObject({ planId: PLAN, clientNonce: NONCE_A });
    expect(f.events).toHaveLength(1);
  });

  it('refuses foreign workspace or missing plan access without creating a decision', async () => {
    const f = fixture();
    await expect(f.service.decide(OTHER, REVIEWER, PLAN, approve())).rejects.toBeInstanceOf(NotFoundException);
    await expect(f.service.decide(ORG, REVIEWER, OTHER, approve())).rejects.toBeInstanceOf(NotFoundException);
    expect(f.events).toHaveLength(0);
    expect(f.review).not.toHaveBeenCalled();
  });

  it.each(['reviewer', 'key'] as const)('validates the full plan before %s readback and returns the current withdrawal', async reader => {
    const f = fixture();
    const first = await f.service.decide(ORG, REVIEWER, PLAN, approve());
    const last = await f.service.decide(ORG, REVIEWER, PLAN, { clientNonce: NONCE_B, decision: 'rejected', expectedDecisionId: first.receipt.id });
    f.trace.splice(0); f.review.mockClear(); f.read.mockClear();
    const state = reader === 'reviewer' ? await f.service.readForReviewer(ORG, REVIEWER, PLAN) : await f.service.readForKey(principal, PLAN);
    expect(state).toEqual({ planId: PLAN, current: last.receipt });
    expect(f.trace).toEqual(['organization', 'plan', reader === 'reviewer' ? 'review-validation' : 'key-validation', 'decision-read']);
    if (reader === 'reviewer') expect(f.review).toHaveBeenCalledWith(ORG, REVIEWER, PLAN, f.manager);
    else expect(f.read).toHaveBeenCalledWith(principal, PLAN, f.manager);
    expect(f.decisionRepo.save).toHaveBeenCalledTimes(2);
    expect(f.planRepo.save).not.toHaveBeenCalled();
  });

  it.each(['reviewer', 'key'] as const)('denies %s readback before decision lookup when full plan validation fails', async reader => {
    const f = fixture();
    f.validation.failure = new ForbiddenException('Current authority refused');
    const readback = reader === 'reviewer' ? f.service.readForReviewer(ORG, REVIEWER, PLAN) : f.service.readForKey(principal, PLAN);
    await expect(readback).rejects.toBe(f.validation.failure);
    expect(f.decisionRepo.findOne).not.toHaveBeenCalled();
    expect(f.decisionRepo.save).not.toHaveBeenCalled();
  });

  it('returns an empty current state only after successful validation of a plan with no decisions', async () => {
    const f = fixture();
    expect(await f.service.readForReviewer(ORG, REVIEWER, PLAN)).toEqual({ planId: PLAN, current: null });
    expect(await f.service.readForKey(principal, PLAN)).toEqual({ planId: PLAN, current: null });
    expect(f.review).toHaveBeenCalledTimes(1);
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(f.events).toHaveLength(0);
  });
});
