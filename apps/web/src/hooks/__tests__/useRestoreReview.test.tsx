import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import type { AgentPublicationDecisionKind, AgentPublicationDecisionReceipt, AgentPublicationDecisionSnapshot,
  AgentPublicationDecisionState, AgentPublicationPlanReview, AgentRestorePlanReview, DecideAgentPublicationRequest } from '@vewport/shared-types';
import type { ApiAuthContext } from '@/lib/api-client';
import { withClient } from './withClient';

interface AuthSnapshot { activeOrgId: string | null; user: { id: string } | null }
const mocks = vi.hoisted(() => ({
  auth: { activeOrgId: null, user: null } as AuthSnapshot,
  restoreReview: vi.fn<(id: string, auth: ApiAuthContext) => Promise<AgentRestorePlanReview>>(),
  restoreDecision: vi.fn<(id: string, auth: ApiAuthContext) => Promise<AgentPublicationDecisionState>>(),
  restoreDecide: vi.fn<(id: string, input: DecideAgentPublicationRequest, auth: ApiAuthContext) => Promise<AgentPublicationDecisionReceipt>>(),
  publicationReview: vi.fn<(id: string, auth: ApiAuthContext) => Promise<AgentPublicationPlanReview>>(),
  publicationDecision: vi.fn<(id: string, auth: ApiAuthContext) => Promise<AgentPublicationDecisionState>>(),
  publicationDecide: vi.fn<(id: string, input: DecideAgentPublicationRequest, auth: ApiAuthContext) => Promise<AgentPublicationDecisionReceipt>>(),
}));
vi.mock('@/lib/api-client', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/api-client')>();
  return { ...actual, getRestoreReview: mocks.restoreReview, getRestoreDecision: mocks.restoreDecision, decideRestore: mocks.restoreDecide };
});
vi.mock('@/lib/agent-publication-api', () => ({ getPublicationReview: mocks.publicationReview,
  getPublicationDecision: mocks.publicationDecision, decidePublication: mocks.publicationDecide }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: Object.assign(<T,>(selector: (state: AuthSnapshot) => T): T => selector(mocks.auth), {
    getState: (): AuthSnapshot => mocks.auth,
  }),
}));

import { ApiError } from '@/lib/api-client';
import { usePublicationReview, useRestoreReview } from '../usePublicationReview';

const NOW = Date.parse('2030-01-01T12:00:00.000Z');
const EXPIRES = new Date(NOW + 600_000).toISOString();
const PLAN = 'a1111111-1111-4111-8111-111111111111';
const SOURCE = 'a2222222-2222-4222-8222-222222222222';
const ORG = 'b1111111-1111-4111-8111-111111111111';
const ORG_B = 'b2222222-2222-4222-8222-222222222222';
const USER = 'c1111111-1111-4111-8111-111111111111';
const USER_B = 'c2222222-2222-4222-8222-222222222222';
const NONCE_A = 'd1111111-1111-4111-8111-111111111111';
const NONCE_B = 'd2222222-2222-4222-8222-222222222222';
const PRIOR = 'e1111111-1111-4111-8111-111111111111';
const APPROVAL = 'e2222222-2222-4222-8222-222222222222';
const WITHDRAWAL = 'e3333333-3333-4333-8333-333333333333';
const AUTH: ApiAuthContext = { organizationId: ORG, userId: USER };
type Mode = 'restore' | 'publication';
interface Journal extends DecideAgentPublicationRequest { expiresAt: string }

function storageKey(mode: Mode = 'restore', auth: ApiAuthContext = AUTH): string {
  return `vewport:${mode}-decision:${auth.organizationId}:${auth.userId}:${PLAN}`;
}
function journal(key = storageKey()): Journal | null {
  const raw = sessionStorage.getItem(key); if (!raw) return null;
  const parsed: unknown = JSON.parse(raw); return parsed as Journal;
}
function decision(id: string, kind: AgentPublicationDecisionKind, sequence = 1): AgentPublicationDecisionSnapshot {
  return { id, planId: PLAN, decision: kind, sequence, reviewerUserId: USER, createdAt: new Date(NOW).toISOString(), expiresAt: EXPIRES };
}
function receipt(record: AgentPublicationDecisionSnapshot, current = record): AgentPublicationDecisionReceipt {
  return { planId: PLAN, receipt: record, current, currentRequest: record.id === current.id };
}
function restoreReview(id: string): AgentRestorePlanReview {
  return { id, kind: 'restore', state: 'prepared', publicationOperationId: SOURCE, sourceCommittedAt: new Date(NOW - 60_000).toISOString(),
    restoreTo: { playlistId: null, playlistName: null, mode: 'inherit' }, createdAt: new Date(NOW).toISOString(), expiresAt: EXPIRES,
    reviewPath: '/v1/agent/restore-reviews/' + id, reviewUrl: 'https://dashboard.fixture.invalid/agent/restores/' + id,
    context: { capturedAt: new Date(NOW).toISOString(), target: { id: SOURCE, name: 'Owned screen', slug: 'owned-screen', width: 640, height: 360 },
      priorAssignment: { playlistId: PRIOR, groupId: null, kioskAppId: null },
      effective: { kind: 'playlist', referenceId: PRIOR, fingerprint: 'a'.repeat(64), nextBoundaryAt: null } } };
}
function publicationReview(id: string): AgentPublicationPlanReview {
  const restore = restoreReview(id);
  return { id, state: 'prepared', createdAt: restore.createdAt, expiresAt: EXPIRES, context: restore.context,
    draft: { operationId: SOURCE, sourceDesignId: PRIOR, sha256: 'a'.repeat(64), expiresAt: EXPIRES },
    reviewPath: '/v1/agent/publication-reviews/' + id, reviewUrl: 'https://dashboard.fixture.invalid/agent/publications/' + id,
    body: { format: 1, sourceDesignId: PRIOR, spec: { name: 'Owned publication', width: 640, height: 360, blocks: [{ type: 'body', text: 'Owned fixture' }] },
      canvas: { version: 1, width: 640, height: 360, backgroundColor: 'transparent', canvasJSON: { objects: [] }, layerConfig: [], animationConfig: {},
        metadata: { engineVersion: '1.0.0', lastModified: new Date(NOW).toISOString() } }, animation: null } };
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}
const clients: QueryClient[] = [];
function mount(mode: Mode = 'restore', id = PLAN) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, refetchOnWindowFocus: false },
    mutations: { retry: false, gcTime: Infinity } } }); clients.push(client);
  return { client, ...renderHook(({ reviewMode, planId }: { reviewMode: Mode; planId: string }) => {
    const useSelectedReview = reviewMode === 'restore' ? useRestoreReview : usePublicationReview;
    return useSelectedReview(planId);
  }, { initialProps: { reviewMode: mode, planId: id }, wrapper: withClient(client) }) };
}
async function ready(result: { current: { reviewQuery: { isSuccess: boolean; isFetching: boolean }; decisionQuery: { isSuccess: boolean; isFetching: boolean } } }): Promise<void> {
  await waitFor(() => { expect(result.current.reviewQuery.isSuccess).toBe(true); expect(result.current.decisionQuery.isSuccess).toBe(true);
    expect(result.current.reviewQuery.isFetching || result.current.decisionQuery.isFetching).toBe(false); });
}
let current: AgentPublicationDecisionSnapshot | null = null;
beforeEach(() => {
  sessionStorage.clear(); mocks.auth = { activeOrgId: ORG, user: { id: USER } }; current = null;
  mocks.restoreReview.mockReset().mockImplementation(async id => restoreReview(id));
  mocks.publicationReview.mockReset().mockImplementation(async id => publicationReview(id));
  mocks.restoreDecision.mockReset().mockImplementation(async id => ({ planId: id, current }));
  mocks.publicationDecision.mockReset().mockImplementation(async id => ({ planId: id, current }));
  mocks.restoreDecide.mockReset(); mocks.publicationDecide.mockReset();
  vi.spyOn(Date, 'now').mockReturnValue(NOW); vi.stubGlobal('crypto', { randomUUID: vi.fn().mockReturnValue(NONCE_A) });
});
afterEach(() => { cleanup(); for (const client of clients.splice(0)) client.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); sessionStorage.clear(); });

describe('useRestoreReview isolated consent recovery', () => {
  it('uses restore transports/query keys and journals the nonce/CAS before sending without touching publication consent', async () => {
    current = decision(PRIOR, 'rejected');
    const publicationJournal = JSON.stringify({ clientNonce: NONCE_B, decision: 'approved', expectedDecisionId: null, expiresAt: EXPIRES });
    sessionStorage.setItem(storageKey('publication'), publicationJournal);
    let atSend: Journal | null = null;
    mocks.restoreDecide.mockImplementationOnce(async () => { atSend = journal(); current = decision(APPROVAL, 'approved', 2); return receipt(current); });
    const hook = mount(); await ready(hook.result);
    expect(mocks.restoreReview).toHaveBeenCalledWith(PLAN, AUTH); expect(mocks.restoreDecision).toHaveBeenCalledWith(PLAN, AUTH);
    expect(hook.client.getQueryData(['restore-review', ORG, USER, PLAN])).toEqual(restoreReview(PLAN));
    expect(hook.client.getQueryData(['publication-review', ORG, USER, PLAN])).toBeUndefined();
    act(() => hook.result.current.submitDecision('approved'));
    await waitFor(() => expect(mocks.restoreDecide).toHaveBeenCalledTimes(1));
    expect(atSend).toEqual({ clientNonce: NONCE_A, decision: 'approved', expectedDecisionId: PRIOR, expiresAt: EXPIRES });
    expect(mocks.restoreDecide.mock.calls[0]).toEqual([PLAN, { clientNonce: NONCE_A, decision: 'approved', expectedDecisionId: PRIOR }, AUTH]);
    await waitFor(() => expect(hook.result.current.pendingChoice).toBeNull());
    expect(sessionStorage.getItem(storageKey('publication'))).toBe(publicationJournal);
    expect(mocks.publicationReview).not.toHaveBeenCalled(); expect(mocks.publicationDecide).not.toHaveBeenCalled();
  });

  it('restores a lost-response journal on remount without POST and retries exactly its original nonce and CAS', async () => {
    current = decision(PRIOR, 'rejected'); const approved = decision(APPROVAL, 'approved', 2), withdrawn = decision(WITHDRAWAL, 'rejected', 3);
    mocks.restoreDecide.mockImplementationOnce(async () => { current = approved; throw new TypeError('Synthetic dropped reply'); });
    const first = mount(); await ready(first.result); act(() => first.result.current.submitDecision('approved'));
    await waitFor(() => expect(first.result.current.hasUncertainDecision).toBe(true));
    const stored = sessionStorage.getItem(storageKey()); expect(journal()).toMatchObject({ clientNonce: NONCE_A, expectedDecisionId: PRIOR }); first.unmount();
    current = withdrawn; const second = mount(); await ready(second.result);
    await waitFor(() => expect(second.result.current.hasUncertainDecision).toBe(true));
    expect(mocks.restoreDecide).toHaveBeenCalledTimes(1); expect(sessionStorage.getItem(storageKey())).toBe(stored);
    act(() => second.result.current.submitDecision('rejected')); expect(mocks.restoreDecide).toHaveBeenCalledTimes(1);
    mocks.restoreDecide.mockResolvedValueOnce(receipt(approved, withdrawn)); act(() => second.result.current.retryPending());
    await waitFor(() => expect(mocks.restoreDecide).toHaveBeenCalledTimes(2));
    expect(mocks.restoreDecide.mock.calls[1]).toEqual(mocks.restoreDecide.mock.calls[0]);
    await waitFor(() => expect(second.result.current.pendingChoice).toBeNull()); await ready(second.result);
    expect(second.result.current.decisionQuery.data?.current).toEqual(withdrawn); expect(sessionStorage.getItem(storageKey())).toBeNull();
    expect(mocks.publicationDecide).not.toHaveBeenCalled();
  });

  it('fails closed with zero decision POSTs when browser recovery storage is unavailable', async () => {
    const hook = mount(); await ready(hook.result);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Synthetic storage refusal', 'QuotaExceededError'); });
    act(() => hook.result.current.submitDecision('approved'));
    await waitFor(() => expect(hook.result.current.storageUnavailable).toBe(true));
    act(() => { hook.result.current.submitDecision('rejected'); hook.result.current.retryPending(); });
    expect(hook.result.current.pendingChoice).toBeNull(); expect(mocks.restoreDecide).not.toHaveBeenCalled(); expect(mocks.publicationDecide).not.toHaveBeenCalled();
  });

  it.each(['organization', 'user', 'mode'] as const)('fences a late restore callback after a %s switch and retries the next journal only through its own transport/auth', async boundary => {
    const old = deferred<AgentPublicationDecisionReceipt>(); mocks.restoreDecide.mockReturnValueOnce(old.promise);
    const hook = mount(); await ready(hook.result); const invalidate = vi.spyOn(hook.client, 'invalidateQueries');
    act(() => hook.result.current.submitDecision('approved')); await waitFor(() => expect(mocks.restoreDecide).toHaveBeenCalledTimes(1));
    const oldMutation = hook.client.getMutationCache().getAll()[0], oldStored = sessionStorage.getItem(storageKey());
    const nextAuth = { organizationId: boundary === 'organization' ? ORG_B : ORG, userId: boundary === 'user' ? USER_B : USER };
    const nextMode: Mode = boundary === 'mode' ? 'publication' : 'restore';
    const nextKey = storageKey(nextMode, nextAuth), nextStored = JSON.stringify({ clientNonce: NONCE_B, decision: 'rejected', expectedDecisionId: PRIOR, expiresAt: EXPIRES });
    sessionStorage.setItem(nextKey, nextStored);
    act(() => { mocks.auth = { activeOrgId: nextAuth.organizationId, user: { id: nextAuth.userId } }; hook.rerender({ reviewMode: nextMode, planId: PLAN }); });
    await ready(hook.result); await waitFor(() => expect(hook.result.current.pendingChoice).toBe('rejected'));
    expect(mocks.restoreDecide).toHaveBeenCalledTimes(1); expect(mocks.publicationDecide).not.toHaveBeenCalled();
    await act(async () => { if (boundary === 'user') old.reject(new ApiError(409, 'SYNTHETIC_STALE', 'Old request conflict', null));
      else old.resolve(receipt(decision(APPROVAL, 'approved'))); await Promise.resolve(); });
    await waitFor(() => expect(oldMutation?.state.status).toBe(boundary === 'user' ? 'error' : 'success'));
    expect(sessionStorage.getItem(nextKey)).toBe(nextStored); expect(sessionStorage.getItem(storageKey())).toBe(oldStored);
    expect(hook.result.current.hasUncertainDecision).toBe(true); expect(hook.result.current.error).toBeNull(); expect(invalidate).not.toHaveBeenCalled();
    const nextTransport = nextMode === 'restore' ? mocks.restoreDecide : mocks.publicationDecide;
    nextTransport.mockResolvedValueOnce(receipt(decision(WITHDRAWAL, 'rejected', 2))); act(() => hook.result.current.retryPending());
    await waitFor(() => expect(nextTransport).toHaveBeenCalledTimes(nextMode === 'restore' ? 2 : 1));
    expect(nextTransport.mock.calls.at(-1)).toEqual([PLAN, { clientNonce: NONCE_B, decision: 'rejected', expectedDecisionId: PRIOR }, nextAuth]);
    expect(mocks.restoreDecide.mock.calls[0]?.[2]).toEqual(AUTH);
    await waitFor(() => expect(hook.result.current.pendingChoice).toBeNull());
    expect(sessionStorage.getItem(storageKey())).toBe(oldStored);
  });

  it('does not send review, decision or mutation requests for a malformed restore identity', async () => {
    const hook = mount('restore', 'invalid-link');
    await waitFor(() => expect(hook.result.current.reviewQuery.fetchStatus).toBe('idle'));
    act(() => { hook.result.current.submitDecision('approved'); hook.result.current.retryPending(); });
    expect(mocks.restoreReview).not.toHaveBeenCalled(); expect(mocks.restoreDecision).not.toHaveBeenCalled(); expect(mocks.restoreDecide).not.toHaveBeenCalled();
    expect(mocks.publicationReview).not.toHaveBeenCalled(); expect(mocks.publicationDecide).not.toHaveBeenCalled();
  });
});
