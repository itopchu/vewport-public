import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import { describe, expect, it } from 'vitest';
import type { AgentOperationSnapshot, AgentPublicationDeliverySnapshot } from '@vewport/shared-types';
import { VewportAgentClient } from './client.js';

const OP = 'abcdefab-1111-4111-8111-111111111111';
const NONCE = 'abcdefab-2222-4222-8222-222222222222';
const APPROVAL = '33333333-3333-4333-8333-333333333333';
const SCREEN = '44444444-4444-4444-8444-444444444444';
const PLAYLIST = '55555555-5555-4555-8555-555555555555';
const COMPOSITION = '66666666-6666-4666-8666-666666666666';
const DESIGN = '77777777-7777-4777-8777-777777777777';
type PublicationSnapshot = Extract<AgentOperationSnapshot, { action: 'publish'; state: 'completed' }>;
interface RequestRecord { method: string; path: string }

function receipt(state: AgentPublicationDeliverySnapshot['state'] = 'pending', expired = false): PublicationSnapshot {
  const year = expired ? '2020' : '2030';
  const completedAt = year + '-01-01T12:01:00.000Z';
  return {
    id: OP, clientNonce: NONCE, action: 'publish', state: 'completed', requestFingerprint: 'a'.repeat(64),
    createdAt: year + '-01-01T12:00:00.000Z', expiresAt: year + '-01-01T12:10:00.000Z',
    retainedUntil: year + '-01-02T12:00:00.000Z', completedAt,
    result: { kind: 'publication', publication: { state: 'committed', planId: OP, approvedDecisionId: APPROVAL,
      screenId: SCREEN, playlistId: PLAYLIST, compositionId: COMPOSITION, designId: DESIGN,
      deliveryIntentId: OP, committedAt: completedAt } },
    delivery: { state, attempts: state === 'pending' ? 0 : state === 'notified' ? 1 : 8,
      nextAttemptAt: year + '-01-01T12:02:00.000Z',
      notifiedAt: state === 'notified' ? year + '-01-01T12:02:00.000Z' : null,
      lastReason: state === 'blocked' ? 'attempt-limit' : null },
    retentionHeld: state !== 'notified',
  };
}

/** Actual HTTP, fixed owned loopback server, no external API or credentials. */
async function overLoopback(data: unknown, run: (client: VewportAgentClient, requests: RequestRecord[]) => Promise<void>, status = 200): Promise<void> {
  const requests: RequestRecord[] = [], sockets = new Set<Socket>();
  const server = createServer((request, response) => {
    const path = request.url ?? '', method = request.method ?? '';
    requests.push({ method, path }); request.resume();
    const expected = method === 'GET' && [
      '/v1/agent/operations/' + OP, '/v1/agent/operations/by-nonce/' + NONCE,
    ].includes(path);
    response.writeHead(expected ? status : 405, { 'content-type': 'application/json', connection: 'close' });
    response.end(JSON.stringify(expected ? status >= 400 ? { success: false, error: { message: 'Synthetic identity unavailable' } }
      : { success: true, data } : { success: false, error: { message: 'Unexpected fixture request' } }));
  });
  server.requestTimeout = 1_000; server.headersTimeout = 1_000; server.maxHeadersCount = 24;
  server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  try {
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('Owned loopback listener unavailable');
    const client = new VewportAgentClient({ baseUrl: 'http://127.0.0.1:' + address.port + '/v1',
      apiKey: 'synthetic-publication-readback', requestTimeoutMs: 1_000 });
    await run(client, requests);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

describe('MCP existing operation reads accept bounded publication receipts', () => {
  it.each(['pending', 'notified', 'blocked'] as const)('reads and recovers the original committed receipt with %s delivery through GET only', async state => {
    const data = receipt(state);
    await overLoopback(data, async (client, requests) => {
      expect(await client.readOperation(OP.toUpperCase())).toEqual(data);
      expect(await client.recoverOperation(NONCE.toUpperCase())).toEqual(data);
      expect(requests).toEqual([{ method: 'GET', path: '/v1/agent/operations/' + OP },
        { method: 'GET', path: '/v1/agent/operations/by-nonce/' + NONCE }]);
    });
  });

  it.each(['pending', 'blocked'] as const)('preserves expired-but-held %s readback without recreating an identity', async state => {
    const data = receipt(state, true); expect(Date.parse(data.retainedUntil)).toBeLessThan(Date.now());
    await overLoopback(data, async (client, requests) => {
      expect(await client.readOperation(OP)).toEqual(data); expect(await client.recoverOperation(NONCE)).toEqual(data);
      expect(requests).toHaveLength(2); expect(requests.every(request => request.method === 'GET')).toBe(true);
    });
  });

  it('accepts the shared optional-metadata form without fabricating delivery observations', async () => {
    const data = receipt(); delete data.delivery; delete data.retentionHeld;
    await overLoopback(data, async (client, requests) => {
      const result = await client.readOperation(OP); expect(result).toEqual(data);
      expect(result).not.toHaveProperty('delivery'); expect(result).not.toHaveProperty('retentionHeld');
      expect(requests).toHaveLength(1);
    });
  });

  const malformed: ReadonlyArray<readonly [string, (value: PublicationSnapshot) => unknown]> = [
    ['malformed UUID', value => ({ ...value, result: { ...value.result, publication: { ...value.result.publication, screenId: 'invalid' } } })],
    ['wrong plan identity', value => ({ ...value, result: { ...value.result, publication: { ...value.result.publication, planId: DESIGN } } })],
    ['wrong intent identity', value => ({ ...value, result: { ...value.result, publication: { ...value.result.publication, deliveryIntentId: DESIGN } } })],
    ['different commit time', value => ({ ...value, result: { ...value.result, publication: { ...value.result.publication, committedAt: '2030-01-01T12:01:01.000Z' } } })],
    ['uncommitted publication', value => ({ ...value, result: { ...value.result, publication: { ...value.result.publication, state: 'pending' } } })],
    ['unknown delivery state', value => ({ ...value, delivery: { ...value.delivery, state: 'rendered' } })],
    ['negative attempts', value => ({ ...value, delivery: { ...value.delivery, attempts: -1 } })],
    ['fractional attempts', value => ({ ...value, delivery: { ...value.delivery, attempts: 0.5 } })],
    ['unbounded attempts', value => ({ ...value, delivery: { ...value.delivery, attempts: 101 } })],
    ['invalid delivery date', value => ({ ...value, delivery: { ...value.delivery, nextAttemptAt: 'tomorrow' } })],
    ['unknown reason', value => ({ ...value, delivery: { ...value.delivery, lastReason: 'private-provider-error' } })],
    ['false notification acknowledgement', value => ({ ...value, delivery: { ...value.delivery, state: 'notified', notifiedAt: null } })],
    ['false retention metadata', value => ({ ...value, retentionHeld: false })],
    ['private revision vector', value => ({ ...value, afterRevisions: [{ resourceId: DESIGN, revision: '1' }] })],
    ['private commit field', value => ({ ...value, result: { ...value.result, publication: { ...value.result.publication, contextSha256: 'a'.repeat(64) } } })],
    ['private delivery token', value => ({ ...value, delivery: { ...value.delivery, attemptToken: DESIGN } })],
  ];

  it.each(malformed)('rejects %s without a recovery POST', async (_name, change) => {
    await overLoopback(change(receipt()), async (client, requests) => {
      await expect(client.readOperation(OP)).rejects.toMatchObject({ status: 502 });
      await expect(client.recoverOperation(NONCE)).rejects.toMatchObject({ status: 502 });
      expect(requests).toHaveLength(2); expect(requests.every(request => request.method === 'GET')).toBe(true);
    });
  });

  it.each([404, 410])('preserves HTTP %s identity refusal without reserving or recreating', async status => {
    await overLoopback(null, async (client, requests) => {
      await expect(client.readOperation(OP)).rejects.toMatchObject({ status });
      await expect(client.recoverOperation(NONCE)).rejects.toMatchObject({ status });
      expect(requests).toHaveLength(2); expect(requests.every(request => request.method === 'GET')).toBe(true);
    }, status);
  });

  it('continues to refuse legacy publication locally without any HTTP request', async () => {
    await overLoopback(receipt(), async (client, requests) => {
      await expect(client.publishToScreen(SCREEN, { designId: DESIGN })).rejects.toMatchObject({ status: 409 });
      expect(requests).toEqual([]);
    });
  });
});
