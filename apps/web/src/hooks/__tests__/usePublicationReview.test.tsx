import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import type {
  AgentPublicationDecisionKind, AgentPublicationDecisionReceipt, AgentPublicationDecisionSnapshot,
  AgentPublicationDecisionState, AgentPublicationPlanReview, DecideAgentPublicationRequest,
} from '@vewport/shared-types';
import type { ApiAuthContext } from '@/lib/api-client';
import { withClient } from './withClient';

interface AuthSnapshot { activeOrgId: string | null; user: { id: string } | null }
const mocks = vi.hoisted(() => ({
  auth: { activeOrgId: null, user: null } as AuthSnapshot,
  getReview: vi.fn<(id: string, auth: ApiAuthContext) => Promise<AgentPublicationPlanReview>>(),
  getDecision: vi.fn<(id: string, auth: ApiAuthContext) => Promise<AgentPublicationDecisionState>>(),
  decide: vi.fn<(id: string, input: DecideAgentPublicationRequest, auth: ApiAuthContext) => Promise<AgentPublicationDecisionReceipt>>(),
}));
vi.mock('@/lib/agent-publication-api', () => ({
  getPublicationReview: mocks.getReview, getPublicationDecision: mocks.getDecision, decidePublication: mocks.decide,
}));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: Object.assign(<T,>(selector: (state: AuthSnapshot) => T): T => selector(mocks.auth), {
    getState: (): AuthSnapshot => mocks.auth,
  }),
}));

import { ApiError } from '@/lib/api-client';
import { usePublicationReview } from '../usePublicationReview';

const NOW = Date.parse('2030-01-01T12:00:00.000Z');
const EXPIRES = new Date(NOW + 600_000).toISOString();
const PLAN = 'a1111111-1111-4111-8111-111111111111';
const PLAN_B = 'a2222222-2222-4222-8222-222222222222';
const ORG = 'b1111111-1111-4111-8111-111111111111';
const ORG_B = 'b2222222-2222-4222-8222-222222222222';
const USER = 'c1111111-1111-4111-8111-111111111111';
const USER_B = 'c2222222-2222-4222-8222-222222222222';
const NONCE_A = 'd1111111-1111-4111-8111-111111111111';
const NONCE_B = 'd2222222-2222-4222-8222-222222222222';
const NONCE_C = 'd3333333-3333-4333-8333-333333333333';
const PRIOR = 'e1111111-1111-4111-8111-111111111111';
const APPROVAL = 'e2222222-2222-4222-8222-222222222222';
const WITHDRAWAL = 'e3333333-3333-4333-8333-333333333333';
const AUTH: ApiAuthContext = { organizationId: ORG, userId: USER };
interface Journal extends DecideAgentPublicationRequest { expiresAt: string }

function storageKey(auth: ApiAuthContext = AUTH, id = PLAN): string {
  return `vewport:publication-decision:${auth.organizationId}:${auth.userId}:${id}`;
}
function journal(key: string): Journal | null {
  const raw = sessionStorage.getItem(key);
  if (!raw) return null;
  const value: unknown = JSON.parse(raw);
  return value as Journal;
}
function snapshot(id: string, decision: AgentPublicationDecisionKind, sequence = 1, planId = PLAN): AgentPublicationDecisionSnapshot {
  return { id, planId, decision, sequence, reviewerUserId: USER, createdAt: new Date(NOW).toISOString(), expiresAt: EXPIRES };
}
function receipt(record: AgentPublicationDecisionSnapshot, current = record): AgentPublicationDecisionReceipt {
  return { planId: record.planId, receipt: record, current, currentRequest: record.id === current.id };
}
function review(id: string): AgentPublicationPlanReview {
  return {
    id, state: 'prepared', createdAt: new Date(NOW).toISOString(), expiresAt: EXPIRES,
    draft: { operationId: PRIOR, sourceDesignId: APPROVAL, sha256: 'a'.repeat(64), expiresAt: EXPIRES },
    reviewPath: '/v1/agent/publication-reviews/' + id,
    reviewUrl: 'https://dashboard.fixture.invalid/agent/publications/' + id,
    context: {
      capturedAt: new Date(NOW).toISOString(),
      target: { id: WITHDRAWAL, name: 'Synthetic screen', slug: 'synthetic-screen', width: 640, height: 360 },
      priorAssignment: { playlistId: null, groupId: null, kioskAppId: null },
      effective: { kind: null, referenceId: null, fingerprint: 'b'.repeat(64), nextBoundaryAt: null },
    },
    body: {
      format: 1, sourceDesignId: APPROVAL,
      spec: { name: 'Synthetic review', width: 640, height: 360, blocks: [{ type: 'body', text: 'Owned hook fixture' }] },
      canvas: { version: 1, width: 640, height: 360, backgroundColor: 'transparent', canvasJSON: { objects: [] },
        layerConfig: [], animationConfig: {}, metadata: { lastModified: new Date(NOW).toISOString(), engineVersion: '1.0.0' } },
      animation: null,
    },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}
const clients: QueryClient[] = [];
function mount(id = PLAN) {
  const client = new QueryClient({ defaultOptions: {
    queries: { retry: false, gcTime: Infinity, refetchOnWindowFocus: false }, mutations: { retry: false, gcTime: Infinity },
  } });
  clients.push(client);
  return { client, ...renderHook(({ planId }) => usePublicationReview(planId), {
    initialProps: { planId: id }, wrapper: withClient(client),
  }) };
}
async function ready(result: { current: ReturnType<typeof usePublicationReview> }): Promise<void> {
  await waitFor(() => {
    expect(result.current.reviewQuery.isSuccess).toBe(true);
    expect(result.current.decisionQuery.isSuccess).toBe(true);
    expect(result.current.reviewQuery.isFetching || result.current.decisionQuery.isFetching).toBe(false);
  });
}
let current: AgentPublicationDecisionSnapshot | null = null;

beforeEach(() => {
  sessionStorage.clear();
  mocks.auth = { activeOrgId: ORG, user: { id: USER } };
  current = null;
  mocks.getReview.mockReset().mockImplementation(async id => review(id));
  mocks.getDecision.mockReset().mockImplementation(async id => ({ planId: id, current }));
  mocks.decide.mockReset();
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  vi.stubGlobal('crypto', { randomUUID: vi.fn().mockReturnValue(NONCE_A) });
});
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe('usePublicationReview with a real QueryClient', () => {
  it('surfaces server validation errors for malformed review links instead of loading forever', async () => {
    mocks.getReview.mockRejectedValue(new ApiError(400, 'SYNTHETIC_INVALID', 'Invalid request', null));
    mocks.getDecision.mockRejectedValue(new ApiError(400, 'SYNTHETIC_INVALID', 'Invalid request', null));
    const hook = mount('invalid-link');
    await waitFor(() => expect(hook.result.current.reviewQuery.isError).toBe(true));
    expect(mocks.getReview.mock.calls[0]?.[0]).toBe('invalid-link');
    expect(mocks.decide).not.toHaveBeenCalled();
  });
  it('journals the exact nonce and CAS before invoking the decision API', async () => {
    current = snapshot(PRIOR, 'rejected');
    let atSend: Journal | null = null;
    mocks.decide.mockImplementationOnce(async () => {
      atSend = journal(storageKey());
      current = snapshot(APPROVAL, 'approved', 2);
      return receipt(current);
    });
    const hook = mount(); await ready(hook.result);
    act(() => hook.result.current.submitDecision('approved'));
    await waitFor(() => expect(mocks.decide).toHaveBeenCalledTimes(1));
    expect(atSend).toEqual({ clientNonce: NONCE_A, decision: 'approved', expectedDecisionId: PRIOR, expiresAt: EXPIRES });
    expect(mocks.decide).toHaveBeenCalledWith(PLAN, { clientNonce: NONCE_A, decision: 'approved', expectedDecisionId: PRIOR }, AUTH);
    await waitFor(() => expect(sessionStorage.getItem(storageKey())).toBeNull());
  });

  it('sends zero POSTs when recovery storage cannot retain the nonce', async () => {
    const hook = mount(); await ready(hook.result);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Synthetic quota refusal', 'QuotaExceededError'); });
    act(() => hook.result.current.submitDecision('approved'));
    await waitFor(() => expect(hook.result.current.storageUnavailable).toBe(true));
    expect(hook.result.current.error).toBeInstanceOf(Error);
    expect(hook.result.current.pendingChoice).toBeNull();
    expect(mocks.decide).not.toHaveBeenCalled();
    act(() => { hook.result.current.submitDecision('rejected'); hook.result.current.retryPending(); });
    expect(mocks.decide).not.toHaveBeenCalled();
  });

  it('restores a lost reply without an automatic POST and retries only its original nonce/CAS after remount', async () => {
    current = snapshot(PRIOR, 'rejected');
    const committed = snapshot(APPROVAL, 'approved', 2);
    const withdrawn = snapshot(WITHDRAWAL, 'rejected', 3);
    mocks.decide.mockImplementationOnce(async () => { current = committed; throw new TypeError('Synthetic lost reply'); });
    const first = mount(); await ready(first.result);
    act(() => first.result.current.submitDecision('approved'));
    await waitFor(() => {
      expect(first.result.current.hasUncertainDecision).toBe(true);
      expect(first.result.current.error).toBeInstanceOf(TypeError);
    });
    expect(mocks.decide).toHaveBeenCalledTimes(1);
    const originalJournal = sessionStorage.getItem(storageKey());
    expect(journal(storageKey())).toMatchObject({ clientNonce: NONCE_A, expectedDecisionId: PRIOR });
    first.unmount();
    current = withdrawn; // Another recorded decision occurred before recovery.
    const second = mount(); await ready(second.result);
    await waitFor(() => expect(second.result.current.hasUncertainDecision).toBe(true));
    expect(mocks.decide).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(storageKey())).toBe(originalJournal);
    act(() => second.result.current.submitDecision('rejected'));
    expect(mocks.decide).toHaveBeenCalledTimes(1);
    mocks.decide.mockResolvedValueOnce(receipt(committed, withdrawn));
    act(() => second.result.current.retryPending());
    await waitFor(() => expect(mocks.decide).toHaveBeenCalledTimes(2));
    expect(mocks.decide.mock.calls[1]).toEqual(mocks.decide.mock.calls[0]);
    await waitFor(() => expect(second.result.current.pendingChoice).toBeNull());
    await ready(second.result);
    expect(second.result.current.decisionQuery.data?.current).toEqual(withdrawn);
    expect(sessionStorage.getItem(storageKey())).toBeNull();
  });

  it.each([
    ['account', 'success'], ['account', 'definitive-error'],
    ['organization', 'success'], ['organization', 'definitive-error'],
  ] as const)('does not let a late %s-scope %s clear or update the next scope journal', async (change, outcome) => {
    const old = deferred<AgentPublicationDecisionReceipt>();
    mocks.decide.mockReturnValueOnce(old.promise);
    const hook = mount(); await ready(hook.result);
    const invalidate = vi.spyOn(hook.client, 'invalidateQueries');
    act(() => hook.result.current.submitDecision('approved'));
    await waitFor(() => expect(mocks.decide).toHaveBeenCalledTimes(1));
    const originalMutation = hook.client.getMutationCache().getAll()[0];
    expect(originalMutation).toBeDefined();
    const oldJournal = sessionStorage.getItem(storageKey());
    const nextAuth = { organizationId: change === 'organization' ? ORG_B : ORG, userId: change === 'account' ? USER_B : USER };
    const nextPlan = change === 'organization' ? PLAN_B : PLAN;
    const nextKey = storageKey(nextAuth, nextPlan);
    const nextJournal = JSON.stringify({ clientNonce: NONCE_B, decision: 'rejected', expectedDecisionId: PRIOR, expiresAt: EXPIRES });
    sessionStorage.setItem(nextKey, nextJournal);
    act(() => { mocks.auth = { activeOrgId: nextAuth.organizationId, user: { id: nextAuth.userId } }; hook.rerender({ planId: nextPlan }); });
    await ready(hook.result);
    await waitFor(() => expect(hook.result.current.pendingChoice).toBe('rejected'));
    await act(async () => {
      if (outcome === 'success') old.resolve(receipt(snapshot(APPROVAL, 'approved')));
      else old.reject(new ApiError(409, 'SYNTHETIC_STALE', 'Synthetic old-scope conflict', null));
      await Promise.resolve();
    });
    // reset() detaches the next scope from the old observer. Wait for the old
    // mutation itself to finish its callbacks, rather than its already-reset UI.
    await waitFor(() => expect(originalMutation?.state.status).toBe(outcome === 'success' ? 'success' : 'error'));
    expect(sessionStorage.getItem(nextKey)).toBe(nextJournal);
    expect(sessionStorage.getItem(storageKey())).toBe(oldJournal);
    expect(hook.result.current.pendingChoice).toBe('rejected');
    expect(hook.result.current.hasUncertainDecision).toBe(true);
    expect(hook.result.current.error).toBeNull();
    expect(mocks.decide).toHaveBeenCalledTimes(1);
    expect(mocks.decide.mock.calls[0]?.[2]).toEqual(AUTH);
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('clears the known pending journal for a definitive409 without automatically creating another identity', async () => {
    mocks.decide.mockRejectedValueOnce(new ApiError(409, 'SYNTHETIC_STALE', 'Synthetic decision changed', null));
    const hook = mount(); await ready(hook.result);
    act(() => hook.result.current.submitDecision('approved'));
    await waitFor(() => expect(hook.result.current.error).toBeInstanceOf(ApiError));
    expect(hook.result.current.hasUncertainDecision).toBe(false);
    expect(hook.result.current.pendingChoice).toBeNull();
    expect(sessionStorage.getItem(storageKey())).toBeNull();
    expect(mocks.decide).toHaveBeenCalledTimes(1);
  });

  it('creates fresh nonces after withdrawal and uses the currently recorded decision as CAS', async () => {
    const nextNonce = vi.fn().mockReturnValueOnce(NONCE_A).mockReturnValueOnce(NONCE_B).mockReturnValueOnce(NONCE_C);
    vi.stubGlobal('crypto', { randomUUID: nextNonce });
    mocks.decide.mockImplementation(async (_id, request) => {
      current = snapshot(request.decision === 'rejected' ? WITHDRAWAL : request.clientNonce === NONCE_A ? APPROVAL : PRIOR,
        request.decision, (current?.sequence ?? 0) + 1);
      return receipt(current);
    });
    const hook = mount(); await ready(hook.result);
    for (const [choice, calls] of [['approved', 1], ['rejected', 2], ['approved', 3]] as const) {
      act(() => hook.result.current.submitDecision(choice));
      await waitFor(() => expect(mocks.decide).toHaveBeenCalledTimes(calls));
      await waitFor(() => expect(hook.result.current.pendingChoice).toBeNull());
      await ready(hook.result);
      await waitFor(() => expect(hook.result.current.decisionQuery.data?.current).toMatchObject({ decision: choice, sequence: calls }));
    }
    expect(mocks.decide.mock.calls.map(call => call[1])).toEqual([
      { clientNonce: NONCE_A, decision: 'approved', expectedDecisionId: null },
      { clientNonce: NONCE_B, decision: 'rejected', expectedDecisionId: APPROVAL },
      { clientNonce: NONCE_C, decision: 'approved', expectedDecisionId: WITHDRAWAL },
    ]);
    expect(sessionStorage.getItem(storageKey())).toBeNull();
  });
});
