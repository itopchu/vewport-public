import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentOperationReservation, AgentOperationSnapshot, ReserveAgentOperationRequest } from '@vewport/shared-types';
import { VewportAgentClient, VewportApiError } from './client';
import { OperationJournal, OperationJournalError } from './operation-journal';

const namespace = 'b'.repeat(64);
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const request = (): ReserveAgentOperationRequest => ({ clientNonce: randomUUID(), action: 'create_design', requestFingerprint: 'a'.repeat(64) });
function reservation(input: ReserveAgentOperationRequest): AgentOperationReservation {
  return { ...input, id: randomUUID(), state: 'reserved', createdAt: '2026-11-01T00:00:00.000Z', expiresAt: '2026-11-02T00:00:00.000Z', retainedUntil: '2026-11-08T00:00:00.000Z' };
}
async function fixture(maxEntries?: number) {
  const directory = await mkdtemp(join(tmpdir(), 'vewport-journal-')); roots.push(directory);
  const input = request(), row = reservation(input);
  const transport = { reserveOperation: vi.fn(async (): Promise<AgentOperationSnapshot> => row), recoverOperation: vi.fn(async (): Promise<AgentOperationSnapshot> => row) };
  return { directory, input, row, transport, journal: new OperationJournal({ directory, namespace, maxEntries }), root: join(directory, namespace) };
}

describe('Durable local operation identity, actual bounded files', () => {
  it.each([404, 410])('resume with missing local records and %i server state cannot reserve a replacement', async status => {
    const f = await fixture(); f.transport.recoverOperation.mockRejectedValueOnce(new VewportApiError(status, 'Synthetic unknown/expired'));
    await expect(f.journal.reserve(f.input, f.transport, undefined, { resumeOnly: true })).rejects.toMatchObject({ status, recovery: { clientNonce: f.input.clientNonce } });
    expect(f.transport.reserveOperation).not.toHaveBeenCalled(); expect(f.transport.recoverOperation).toHaveBeenCalledOnce();
    expect(await readdir(f.root)).toEqual([f.input.clientNonce + '.request.json']);
  });

  it('can recover an existing identity with a new local journal without reserving again', async () => {
    const f = await fixture();
    expect(await f.journal.reserve(f.input, f.transport, undefined, { resumeOnly: true })).toEqual(f.row);
    expect(f.transport.reserveOperation).not.toHaveBeenCalled(); expect(f.transport.recoverOperation).toHaveBeenCalledOnce();
  });
  it('returns completed readback without writing its content/name into immutable identity files', async () => {
    const f = await fixture(); await f.journal.reserve(f.input, f.transport);
    const completed: AgentOperationSnapshot = { ...f.row, action: 'create_design', state: 'completed', completedAt: '2026-11-01T01:00:00.000Z', result: { kind: 'design', design: { id: randomUUID(), name: 'PRIVATE DRAFT TITLE' } } };
    f.transport.recoverOperation.mockResolvedValueOnce(completed);
    expect(await f.journal.reserve(f.input, f.transport)).toEqual(completed);
    for (const file of await readdir(f.root)) expect(await readFile(join(f.root, file), 'utf8')).not.toContain('PRIVATE DRAFT TITLE');
    expect(f.transport.reserveOperation).toHaveBeenCalledTimes(1);
  });
  it('writes and syncs a metadata claim before POST, then records the server identity without content/credentials', async () => {
    const f = await fixture();
    f.transport.reserveOperation.mockImplementationOnce(async () => {
      const recorded = JSON.parse(await readFile(join(f.root, f.input.clientNonce + '.request.json'), 'utf8')) as unknown;
      expect(recorded).toEqual({ ...f.input, format: 1, state: 'reservation-pending' }); return f.row;
    });
    expect(await f.journal.reserve(f.input, f.transport)).toEqual(f.row);
    const ack = JSON.parse(await readFile(join(f.root, f.input.clientNonce + '.reserved.json'), 'utf8')) as unknown;
    expect(ack).toEqual(f.row); expect(await readdir(f.root)).toHaveLength(2);
  });

  it('recovers a lost POST response after helper restart using GET and never another POST', async () => {
    const f = await fixture(); f.transport.reserveOperation.mockRejectedValueOnce(new VewportApiError(408, 'Synthetic lost acknowledgement'));
    await expect(f.journal.reserve(f.input, f.transport)).rejects.toMatchObject({ status: 408 });
    const restarted = new OperationJournal({ directory: f.directory, namespace });
    expect(await restarted.reserve(f.input, f.transport)).toEqual(f.row);
    expect(f.transport.reserveOperation).toHaveBeenCalledTimes(1); expect(f.transport.recoverOperation).toHaveBeenCalledOnce();
  });

  it.each([404, 410])('unknown/expired recovery (%i) cannot implicitly reserve a replacement', async status => {
    const f = await fixture(); await f.journal.reserve(f.input, f.transport);
    f.transport.recoverOperation.mockRejectedValueOnce(new VewportApiError(status, 'Synthetic unknown/expired'));
    await expect(f.journal.reserve(f.input, f.transport)).rejects.toMatchObject({ status });
    expect(f.transport.reserveOperation).toHaveBeenCalledTimes(1);
  });

  it('refuses changed requests and changed server identity for an already recorded nonce', async () => {
    const f = await fixture(); await f.journal.reserve(f.input, f.transport);
    await expect(f.journal.reserve({ ...f.input, requestFingerprint: 'c'.repeat(64) }, f.transport)).rejects.toMatchObject({ code: 'JOURNAL_CONFLICT' });
    expect(f.transport.recoverOperation).not.toHaveBeenCalled();
    f.transport.recoverOperation.mockResolvedValueOnce({ ...f.row, id: randomUUID() });
    await expect(f.journal.reserve(f.input, f.transport)).rejects.toMatchObject({ code: 'JOURNAL_CONFLICT' });
    expect(f.transport.reserveOperation).toHaveBeenCalledTimes(1);
  });

  it.each(['partial', 'oversized'])('refuses a %s request record before any HTTP and does not expose file content/path', async kind => {
    const f = await fixture(); await f.journal.reserve(f.input, f.transport);
    await writeFile(join(f.root, f.input.clientNonce + '.request.json'), kind === 'partial' ? 'private synthetic corrupted text' : 'private'.repeat(2000));
    f.transport.reserveOperation.mockClear(); f.transport.recoverOperation.mockClear();
    try { await f.journal.reserve(f.input, f.transport); throw new Error('Expected refusal'); }
    catch (error: unknown) {
      expect(error).toBeInstanceOf(OperationJournalError); expect((error as Error).message).not.toContain(f.directory);
      expect((error as Error).message).not.toContain('private');
    }
    expect(f.transport.reserveOperation).not.toHaveBeenCalled(); expect(f.transport.recoverOperation).not.toHaveBeenCalled();
  });

  it('enforces its observed entry threshold while allowing recovery of an existing request', async () => {
    const f = await fixture(1); await f.journal.reserve(f.input, f.transport);
    await expect(f.journal.reserve(request(), f.transport)).rejects.toMatchObject({ code: 'JOURNAL_CAPACITY' });
    expect(await f.journal.reserve(f.input, f.transport)).toEqual(f.row); expect(f.transport.reserveOperation).toHaveBeenCalledTimes(1);
  });

  it('refuses filesystem failure without dispatch or filesystem path disclosure', async () => {
    const f = await fixture(), blocked = join(f.directory, 'private-path'); await writeFile(blocked, 'synthetic');
    const journal = new OperationJournal({ directory: blocked, namespace });
    try { await journal.reserve(f.input, f.transport); throw new Error('Expected refusal'); }
    catch (error: unknown) { expect(error).toBeInstanceOf(OperationJournalError); expect((error as Error).message).not.toContain(blocked); }
    expect(f.transport.reserveOperation).not.toHaveBeenCalled();
  });

  it('uses exclusive creation to dispatch at most one POST across simultaneous helper instances', async () => {
    const f = await fixture();
    const other = new OperationJournal({ directory: f.directory, namespace });
    const outcomes = await Promise.allSettled([f.journal.reserve(f.input, f.transport), other.reserve(f.input, f.transport)]);
    expect(outcomes.some(result => result.status === 'fulfilled')).toBe(true);
    expect(f.transport.reserveOperation).toHaveBeenCalledTimes(1);
    expect(await other.reserve(f.input, f.transport)).toEqual(f.row);
  });

  it('never stores raw URL credentials/key material in a local namespace', () => {
    const key = 'synthetic-only-private-key';
    const client = new VewportAgentClient({ baseUrl: 'https://example.test/v1/', apiKey: key, orgId: 'org' });
    expect(client.operationJournalNamespace()).toMatch(/^[a-f0-9]{64}$/);
    expect(client.operationJournalNamespace()).not.toContain(key);
    expect(new VewportAgentClient({ baseUrl: 'https://example.test/v1', apiKey: key, orgId: 'org' }).operationJournalNamespace()).toBe(client.operationJournalNamespace());
    expect(new VewportAgentClient({ baseUrl: 'https://example.test/v1', apiKey: key + '-other', orgId: 'org' }).operationJournalNamespace()).not.toBe(client.operationJournalNamespace());
  });
});

describe('Operation HTTP identity validation', () => {
  it('sends a design to the existing operation and returns the matching completed receipt', async () => {
    const input = request(), row = reservation(input), completed: AgentOperationSnapshot = { ...row, action: 'create_design', state: 'completed', completedAt: '2026-11-01T01:00:00.000Z', result: { kind: 'design', design: { id: randomUUID(), name: 'Menu' } } };
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => Response.json({ success: true, data: completed }));
    const client = new VewportAgentClient({ baseUrl: 'https://example.test/v1', apiKey: 'synthetic', fetchImpl });
    expect(await client.materializeDesign(row, { name: '  Menu  ', blocks: [{ type: 'body', text: 'Soup' }] })).toEqual(completed);
    expect(fetchImpl).toHaveBeenCalledWith('https://example.test/v1/agent/operations/' + row.id + '/design', expect.objectContaining({ method: 'POST', body: JSON.stringify({ name: 'Menu', blocks: [{ type: 'body', text: 'Soup' }] }) }));
  });

  it('reports both operation id and nonce on an uncertain content write without automatic retry', async () => {
    const row = reservation(request()), fetchImpl = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit): Promise<Response> => { throw new Error('Synthetic connection lost'); });
    const client = new VewportAgentClient({ baseUrl: 'https://example.test/v1', apiKey: 'synthetic', fetchImpl });
    await expect(client.materializeDesign(row, { name: 'Menu', blocks: [{ type: 'body', text: 'Soup' }] })).rejects.toMatchObject({ status: 0, recovery: { operationId: row.id, clientNonce: row.clientNonce } });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('refuses a content result for another operation', async () => {
    const row = reservation(request()), completed: AgentOperationSnapshot = { ...row, id: randomUUID(), action: 'create_design', state: 'completed', completedAt: '2026-11-01T01:00:00.000Z', result: { kind: 'design', design: { id: randomUUID(), name: 'Menu' } } };
    const client = new VewportAgentClient({ baseUrl: 'https://example.test/v1', apiKey: 'synthetic', fetchImpl: async () => Response.json({ success: true, data: completed }) });
    await expect(client.materializeDesign(row, { name: 'Menu', blocks: [{ type: 'body', text: 'Soup' }] })).rejects.toMatchObject({ status: 502, recovery: { operationId: row.id } });
  });
  it('preserves headers and input identity without a second request', async () => {
    const input = request(), row = reservation(input), fetchImpl = vi.fn(async () => Response.json({ success: true, data: row }));
    const client = new VewportAgentClient({ baseUrl: 'https://example.test/v1', apiKey: 'synthetic', fetchImpl });
    expect(await client.reserveOperation(input)).toEqual(row);
    expect(fetchImpl).toHaveBeenCalledWith('https://example.test/v1/agent/operations', expect.objectContaining({ method: 'POST', body: JSON.stringify(input), redirect: 'manual' }));
  });
  it('refuses wrong response nonce and unknown recovery never falls back to POST', async () => {
    const input = request(), row = reservation({ ...input, clientNonce: randomUUID() });
    const fetchImpl = vi.fn(async () => Response.json({ success: true, data: row }));
    const client = new VewportAgentClient({ baseUrl: 'https://example.test/v1', apiKey: 'synthetic', fetchImpl });
    await expect(client.reserveOperation(input)).rejects.toMatchObject({ status: 502 });
    fetchImpl.mockImplementationOnce(async () => Response.json({ error: { message: 'Unknown' } }, { status: 404 }));
    await expect(client.recoverOperation(input.clientNonce)).rejects.toMatchObject({ status: 404 });
    expect(fetchImpl).toHaveBeenCalledTimes(2); expect(fetchImpl.mock.calls[1]?.[1]).toMatchObject({ method: 'GET' });
  });
});
