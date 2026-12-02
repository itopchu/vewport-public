import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import { describe, expect, it } from 'vitest';
import type { AgentOperationSnapshot } from '@vewport/shared-types';
import { VewportAgentClient } from './client.js';
import { operationSnapshotSchema } from './response-schemas.js';

const ID = '11111111-1111-4111-8111-111111111111', SOURCE = '22222222-2222-4222-8222-222222222222';
const APPROVAL = '33333333-3333-4333-8333-333333333333', SCREEN = '44444444-4444-4444-8444-444444444444';
type Receipt = Extract<AgentOperationSnapshot, { action: 'restore'; state: 'completed' }>;
function receipt(playlistId: string | null = null): Receipt {
  return { id: ID, clientNonce: ID, action: 'restore', state: 'completed', requestFingerprint: 'a'.repeat(64),
    createdAt: '2030-01-01T12:00:00.000Z', expiresAt: '2030-01-01T12:10:00.000Z', retainedUntil: '2030-01-02T12:00:00.000Z', completedAt: '2030-01-01T12:01:00.000Z',
    result: { kind: 'restore', restore: { state: 'committed', planId: ID, approvedDecisionId: APPROVAL, publicationOperationId: SOURCE,
      screenId: SCREEN, playlistId, deliveryIntentId: ID, committedAt: '2030-01-01T12:01:00.000Z' } },
    delivery: { state: 'pending', attempts: 0, nextAttemptAt: '2030-01-01T12:01:00.000Z', notifiedAt: null, lastReason: null }, retentionHeld: true };
}

describe('existing MCP operation recovery understands bounded restore receipts', () => {
  it.each([null, SOURCE])('accepts actual HTTP GET read and nonce recovery for destination %s', async playlistId => {
    const methods: string[] = [], sockets = new Set<Socket>(), data = receipt(playlistId);
    const server = createServer((request, response) => {
      methods.push(request.method ?? ''); request.resume();
      response.writeHead(200, { 'content-type': 'application/json', connection: 'close' }); response.end(JSON.stringify({ success: true, data }));
    });
    server.requestTimeout = 1000; server.headersTimeout = 1000; server.maxHeadersCount = 24;
    server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); }); });
    try {
      const address = server.address(); if (address === null || typeof address === 'string') throw new Error('Owned loopback unavailable');
      const client = new VewportAgentClient({ baseUrl: 'http://127.0.0.1:' + address.port + '/v1', apiKey: 'synthetic-restore-read', requestTimeoutMs: 1000 });
      expect(await client.readOperation(ID)).toEqual(data);
      expect(await client.recoverOperation(ID)).toEqual(data);
      expect(methods).toEqual(['GET', 'GET']);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  const corruptions: Array<[string, (value: Receipt) => unknown]> = [
    ['other plan', value => ({ ...value, result: { kind: 'restore', restore: { ...value.result.restore, planId: SOURCE } } })],
    ['other intent', value => ({ ...value, result: { kind: 'restore', restore: { ...value.result.restore, deliveryIntentId: SOURCE } } })],
    ['self source', value => ({ ...value, result: { kind: 'restore', restore: { ...value.result.restore, publicationOperationId: ID } } })],
    ['different commit clock', value => ({ ...value, result: { kind: 'restore', restore: { ...value.result.restore, committedAt: value.createdAt } } })],
    ['invalid destination', value => ({ ...value, result: { kind: 'restore', restore: { ...value.result.restore, playlistId: 'missing' } } })],
    ['undefined destination', value => ({ ...value, result: { kind: 'restore', restore: { ...value.result.restore, playlistId: undefined } } })],
    ['private generations', value => ({ ...value, result: { kind: 'restore', restore: { ...value.result.restore, afterRevisions: [] } } })],
    ['private source data', value => ({ ...value, record: { priorAssignment: {} } })],
    ['mixed result', value => ({ ...value, action: 'publish' })],
    ['false retention', value => ({ ...value, retentionHeld: false })],
    ['unconfirmed notification', value => ({ ...value, delivery: { ...value.delivery, state: 'notified' } })],
    ['unbounded attempts', value => ({ ...value, delivery: { ...value.delivery, attempts: 101 } })],
  ];
  it.each(corruptions)('rejects %s without treating metadata as an accepted restore', (_name, change) => {
    expect(operationSnapshotSchema.safeParse(change(receipt())).success).toBe(false);
  });
});
