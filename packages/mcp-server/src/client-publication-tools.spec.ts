import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { serializeAgentPublicationRequest, serializeAgentRestoreRequest } from '@vewport/shared-types';
import type { AgentOperationReservation, AgentOperationSnapshot, AgentPublicationDecisionState, AgentPublicationPlanSnapshot,
  AgentRestorePlanSnapshot, ScreenNowPlaying } from '@vewport/shared-types';
import { VewportAgentClient } from './client.js';

const BASE = 'https://api.example.invalid/v1';
const ID = 'abcdefab-1111-4111-8111-111111111111', NONCE = '22222222-2222-4222-8222-222222222222';
const DRAFT = '33333333-3333-4333-8333-333333333333', SCREEN = '44444444-4444-4444-8444-444444444444';
const SOURCE = '55555555-5555-4555-8555-555555555555', PLAYLIST = '66666666-6666-4666-8666-666666666666';
const COMPOSITION = '77777777-7777-4777-8777-777777777777', APPROVAL = '88888888-8888-4888-8888-888888888888';
const DESIGN = '99999999-9999-4999-8999-999999999999', OTHER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CREATED = '2030-01-01T11:59:00.000Z', PLAN_CREATED = '2030-01-01T12:00:00.000Z', EXPIRES = '2030-01-01T12:30:00.000Z';
type Action = 'publish' | 'restore';
interface HttpCall { url: string; init: RequestInit }
const body = (data: unknown) => ({ success: true, data });
function reservation(action: Action, id = ID): AgentOperationReservation {
  const serialized = action === 'publish' ? serializeAgentPublicationRequest({ draftOperationId: DRAFT, screenId: SCREEN })
    : serializeAgentRestoreRequest({ publicationOperationId: SOURCE });
  return { id, clientNonce: NONCE, action, state: 'reserved', requestFingerprint: createHash('sha256').update(serialized).digest('hex'),
    createdAt: CREATED, expiresAt: EXPIRES, retainedUntil: '2030-01-02T12:00:00.000Z' };
}
function publication(id = ID): AgentPublicationPlanSnapshot {
  return { id, state: 'prepared', draft: { operationId: DRAFT, sourceDesignId: DESIGN, sha256: 'a'.repeat(64), expiresAt: EXPIRES },
    context: { capturedAt: PLAN_CREATED, target: { id: SCREEN, name: 'Owned screen', slug: 'owned-screen', width: 640, height: 360 },
      priorAssignment: { playlistId: null, groupId: null, kioskAppId: null },
      effective: { kind: null, referenceId: null, fingerprint: 'b'.repeat(64), nextBoundaryAt: null } },
    createdAt: PLAN_CREATED, expiresAt: '2030-01-01T12:10:00.000Z', reviewPath: '/v1/agent/publication-reviews/' + id,
    reviewUrl: 'https://dashboard.example.invalid/agent/publications/' + id };
}
function restore(id = ID): AgentRestorePlanSnapshot {
  const { draft, ...base } = publication(id); void draft;
  return { ...base, kind: 'restore', publicationOperationId: SOURCE, sourceCommittedAt: '2030-01-01T11:00:00.000Z', expiresAt: EXPIRES,
    restoreTo: { playlistId: null, playlistName: null, mode: 'inherit' }, reviewPath: '/v1/agent/restore-reviews/' + id,
    reviewUrl: 'https://dashboard.example.invalid/agent/restores/' + id };
}
function completed(action: Action, id = ID, approval = APPROVAL): AgentOperationSnapshot {
  const identity = { ...reservation(action, id), state: 'completed' as const, completedAt: PLAN_CREATED };
  if (action === 'publish') return { ...identity, action: 'publish', result: { kind: 'publication', publication: {
    state: 'committed', planId: id, approvedDecisionId: approval, screenId: SCREEN, playlistId: PLAYLIST,
    compositionId: COMPOSITION, designId: DESIGN, deliveryIntentId: id, committedAt: PLAN_CREATED } } };
  return { ...identity, action: 'restore', result: { kind: 'restore', restore: { state: 'committed', planId: id,
    approvedDecisionId: approval, publicationOperationId: SOURCE, screenId: SCREEN, playlistId: null, deliveryIntentId: id, committedAt: PLAN_CREATED } } };
}
function decision(planId = ID): AgentPublicationDecisionState {
  return { planId, current: { id: APPROVAL, planId, decision: 'approved', sequence: 1, reviewerUserId: SCREEN,
    createdAt: PLAN_CREATED, expiresAt: EXPIRES } };
}
function nowPlaying(reported: boolean): ScreenNowPlaying {
  return { source: 'playlist', playlistId: PLAYLIST, playlistName: 'Owned playlist', totalItems: 1, currentItemIndex: 0,
    currentCompositionId: COMPOSITION, currentCompositionName: 'Owned page', advanceAt: null,
    emergencyOverrideUrl: 'https://private.example.invalid/watch?token=PRIVATE_CAPABILITY', activeScheduleId: null, activeScheduleName: null,
    playhead: reported ? { itemIndex: 0, positionSec: 3, durationSec: 10, reportedAt: '2020-01-01T12:00:00.000Z' } : null };
}
function http(respond: (call: HttpCall, index: number) => Promise<Response>, timeout = 1_000) {
  const calls: HttpCall[] = [];
  const fetchImpl: typeof fetch = async (url, init) => { const call = { url: String(url), init: init ?? {} };
    calls.push(call); return respond(call, calls.length - 1); };
  const client = new VewportAgentClient({ baseUrl: BASE, apiKey: 'synthetic-key', orgId: 'synthetic-org', fetchImpl, requestTimeoutMs: timeout });
  return { client, calls };
}
function reply(data: unknown, status = 200) { return http(async () => Response.json(data, { status })); }
function prepare(client: VewportAgentClient, action: Action, operation: AgentOperationSnapshot) {
  return action === 'publish' ? client.preparePublication(operation, { draftOperationId: DRAFT, screenId: SCREEN })
    : client.prepareRestore(operation, { publicationOperationId: SOURCE });
}
function execute(client: VewportAgentClient, action: Action, operationId = ID, approval = APPROVAL) {
  return action === 'publish' ? client.executePublication(operationId, approval) : client.executeRestore(operationId, approval);
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('Staged publication client identity boundaries', () => {
  it.each(['publish', 'restore'] as const)('prepares %s using exactly the original path, normalized body and auth headers', async action => {
    const value = action === 'publish' ? publication() : restore(), f = reply(body(value));
    expect(await prepare(f.client, action, { ...reservation(action), id: ID.toUpperCase() })).toEqual(value);
    expect(f.calls).toHaveLength(1); expect(f.calls[0].url).toBe(BASE + '/agent/' + (action === 'publish' ? 'publication-plans/' : 'restore-plans/') + ID);
    expect(f.calls[0].init).toMatchObject({ method: 'POST', redirect: 'manual', headers: { 'X-API-Key': 'synthetic-key', 'X-Org-Id': 'synthetic-org' } });
    expect(JSON.parse(String(f.calls[0].init.body))).toEqual(action === 'publish' ? { draftOperationId: DRAFT, screenId: SCREEN } : { publicationOperationId: SOURCE });
  });

  it.each(['publish', 'restore'] as const)('refuses %s local action/fingerprint/terminal-state changes before any HTTP', async action => {
    const f = reply(body(action === 'publish' ? publication() : restore())), operation = reservation(action);
    const invalid: AgentOperationSnapshot[] = [{ ...operation, action: 'create_design' }, { ...operation, requestFingerprint: '0'.repeat(64) },
      { ...operation, state: 'cancelled', cancelledAt: PLAN_CREATED, stagingHeld: false, retryAfterSeconds: 0 }, completed(action)];
    for (const value of invalid) await expect(prepare(f.client, action, value)).rejects.toMatchObject({ status: 409, recovery: { operationId: ID, clientNonce: NONCE } });
    expect(f.calls).toEqual([]);
  });

  it('rejects publication plans that change the operation, draft, target or reserved time window', async () => {
    const value = publication(), late = '2030-01-01T13:00:00.000Z', early = '2030-01-01T11:58:00.000Z';
    const invalid = [publication(OTHER), { ...value, draft: { ...value.draft, operationId: SOURCE } },
      { ...value, context: { ...value.context, target: { ...value.context.target, id: OTHER } } },
      { ...value, expiresAt: late, draft: { ...value.draft, expiresAt: late } },
      { ...value, createdAt: early, context: { ...value.context, capturedAt: early } }];
    for (const plan of invalid) { const f = reply(body(plan));
      await expect(prepare(f.client, 'publish', reservation('publish'))).rejects.toMatchObject({ status: 502, recovery: { operationId: ID, clientNonce: NONCE } });
      expect(f.calls).toHaveLength(1); }
  });

  it('rejects restore plans that change the operation, source publication or reserved time window', async () => {
    const value = restore(), early = '2030-01-01T11:58:00.000Z';
    for (const plan of [restore(OTHER), { ...value, publicationOperationId: OTHER }, { ...value, expiresAt: '2030-01-01T13:00:00.000Z' },
      { ...value, createdAt: early, context: { ...value.context, capturedAt: early } }]) {
      const f = reply(body(plan)); await expect(prepare(f.client, 'restore', reservation('restore'))).rejects.toMatchObject({ status: 502, recovery: { operationId: ID, clientNonce: NONCE } });
      expect(f.calls).toHaveLength(1);
    }
  });

  it('turns malformed/private preparation data into a safe502 carrying only the original recovery identity', async () => {
    for (const action of ['publish', 'restore'] as const) {
      const value = action === 'publish' ? publication() : restore();
      const f = reply(body({ ...value, context: { ...value.context, revisions: [{ secret: 'PRIVATE_VECTOR_MARKER' }] } }));
      const failure: unknown = await prepare(f.client, action, reservation(action)).catch((error: unknown) => error);
      expect(failure).toMatchObject({ status: 502, recovery: { operationId: ID, clientNonce: NONCE } });
      expect(String(failure)).not.toContain('PRIVATE_VECTOR_MARKER'); expect(f.calls).toHaveLength(1);
    }
  });

  it.each(['publish', 'restore'] as const)('executes %s with one POST of the exact original tuple and no latest-approval GET', async action => {
    const value = completed(action), f = reply(body(value), 201);
    expect(await execute(f.client, action, ID.toUpperCase())).toEqual(value);
    expect(f.calls).toHaveLength(1); expect(f.calls[0].url).toBe(BASE + '/agent/' + (action === 'publish' ? 'publication-plans/' : 'restore-plans/') + ID + '/execute');
    expect(f.calls[0].init.method).toBe('POST'); expect(JSON.parse(String(f.calls[0].init.body))).toEqual({ approvedDecisionId: APPROVAL });
  });

  it('does not retry or prefetch after lost execution results, HTTP408 or private5xx errors', async () => {
    for (const action of ['publish', 'restore'] as const) for (const status of [0, 408, 503]) {
      const f = http(async () => { if (status === 0) throw new Error('PRIVATE_LOST_REPLY_MARKER');
        return Response.json({ success: false, error: { message: status === 503 ? 'PRIVATE_5XX_MARKER' : 'Request timed out' } }, { status, headers: { 'retry-after': '2' } }); });
      const failure: unknown = await execute(f.client, action).catch((error: unknown) => error);
      expect(failure).toMatchObject({ status, recovery: { operationId: ID } });
      if (status !== 0) expect(failure).toHaveProperty('retryAfterSeconds', 2);
      expect(String(failure)).not.toContain('PRIVATE_'); expect(f.calls).toHaveLength(1); expect(f.calls[0].init.method).toBe('POST');
    }
  });

  it('aborts a bounded execution deadline without automatically repeating its mutation', async () => {
    vi.useFakeTimers(); let aborted = false;
    const f = http(async call => new Promise<Response>((_resolve, reject) => {
      if (!call.init.signal) throw new Error('Expected bounded request signal');
      call.init.signal.addEventListener('abort', () => { aborted = true; reject(new Error('Synthetic fetch abort')); }, { once: true });
    }), 10);
    const outcome = f.client.executeRestore(ID, APPROVAL).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(10);
    expect(await outcome).toMatchObject({ status: 408, recovery: { operationId: ID } }); expect(aborted).toBe(true); expect(f.calls).toHaveLength(1);
  });

  it('rejects execution receipts for another operation, mode or approval while preserving recovery identity', async () => {
    for (const action of ['publish', 'restore'] as const) for (const receipt of [completed(action, OTHER), completed(action, ID, OTHER), completed(action === 'publish' ? 'restore' : 'publish')]) {
      const f = reply(body(receipt), 201); await expect(execute(f.client, action)).rejects.toMatchObject({ status: 502, recovery: { operationId: ID } }); expect(f.calls).toHaveLength(1);
    }
  });

  it.each(['publish', 'restore'] as const)('checks %s operation state before its key-authenticated decision GET', async action => {
    const f = http(async (_call, index) => Response.json(body(index === 0 ? reservation(action) : decision())));
    expect(await f.client.getReviewDecision(ID, action)).toEqual(decision());
    expect(f.calls.map(call => [call.url, call.init.method])).toEqual([[BASE + '/agent/operations/' + ID, 'GET'],
      [BASE + '/agent/' + (action === 'publish' ? 'publication-plans/' : 'restore-plans/') + ID + '/decision', 'GET']]);
  });

  it('stops a wrong-mode or completed review after its initial operation read', async () => {
    for (const value of [reservation('restore'), completed('publish')]) {
      const f = reply(body(value)); await expect(f.client.getReviewDecision(ID, 'publish')).rejects.toMatchObject({ status: 409, recovery: { operationId: ID } });
      expect(f.calls).toHaveLength(1); expect(f.calls[0].url).toBe(BASE + '/agent/operations/' + ID);
    }
  });

  it('rejects wrong outer or nested decision plan IDs after GETs without a mutation', async () => {
    const value = decision();
    for (const data of [decision(OTHER), { ...value, current: value.current ? { ...value.current, planId: OTHER } : null }]) {
      const f = http(async (_call, index) => Response.json(body(index === 0 ? reservation('restore') : data)));
      await expect(f.client.getReviewDecision(ID, 'restore')).rejects.toMatchObject({ status: 502 });
      expect(f.calls).toHaveLength(2); expect(f.calls.every(call => call.init.method === 'GET')).toBe(true);
    }
  });

  it('projects safe Now Playing and derives evidence from correlated telemetry rather than IDs or the client clock', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2100-01-01T00:00:00.000Z'));
    const f = http(async (_call, index) => Response.json(body(nowPlaying(index === 0))));
    const reported = await f.client.getScreenNowPlaying(SCREEN), selected = await f.client.getScreenNowPlaying(SCREEN);
    expect(reported).toMatchObject({ screenId: SCREEN, evidence: 'player-report', playhead: { reportedAt: '2020-01-01T12:00:00.000Z' } });
    expect(selected).toMatchObject({ screenId: SCREEN, evidence: 'server-selection', currentCompositionId: COMPOSITION, playhead: null });
    expect(reported).not.toHaveProperty('emergencyOverrideUrl'); expect(JSON.stringify([reported, selected])).not.toContain('PRIVATE_CAPABILITY');
    expect(f.calls).toHaveLength(2); expect(f.calls.every(call => call.init.method === 'GET' && call.url === BASE + '/screens/' + SCREEN + '/now-playing')).toBe(true);
  });
});
