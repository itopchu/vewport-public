import { describe, expect, it, vi } from 'vitest';
import { VewportAgentClient, VewportApiError } from './client';

function fetchReturning(status: number, json: unknown): typeof fetch {
  return vi.fn(async () => Response.json(json, { status }));
}

const BASE = 'https://api.example.com/v1';

describe('VewportAgentClient', () => {
  it('sends X-API-Key (+ X-Org-Id) and unwraps the data envelope', async () => {
    const screen = { id: 's1', name: 'Lobby', slug: 'lobby', status: 'offline', currentPlaylistId: null };
    const meta = { page: 1, pageSize: 20, total: 1, totalPages: 1 };
    const fetchImpl = fetchReturning(200, { success: true, data: [screen], meta });
    const client = new VewportAgentClient({ baseUrl: BASE, apiKey: 'sc_live_x', orgId: 'org-1', fetchImpl });

    const screens = await client.listScreens();

    expect(screens).toEqual({ data: [screen], meta });
    const call = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call[0]).toBe(BASE + '/agent/screens');
    expect(call[1].method).toBe('GET');
    expect(call[1].headers['X-API-Key']).toBe('sc_live_x');
    expect(call[1].headers['X-Org-Id']).toBe('org-1');
  });

  it('strips a trailing slash from baseUrl and omits X-Org-Id when unset', async () => {
    const fetchImpl = fetchReturning(200, { success: true, data: [], meta: { nextCursor: null, hasMore: false, pageSize: 24 } });
    const client = new VewportAgentClient({ baseUrl: BASE + '/', apiKey: 'k', fetchImpl });
    await client.listMedia();
    const call = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call[0]).toBe(BASE + '/agent/media');
    expect(call[1].headers['X-Org-Id']).toBeUndefined();
  });

  it('POSTs a design spec as JSON and returns the ref', async () => {
    const fetchImpl = fetchReturning(201, { success: true, data: { id: 'd1', name: 'Board' } });
    const client = new VewportAgentClient({ baseUrl: BASE, apiKey: 'k', fetchImpl });

    const ref = await client.createDesign({
      name: 'Board',
      blocks: [{ type: 'heading', text: 'Hi' }],
    });

    expect(ref).toEqual({ id: 'd1', name: 'Board' });
    const call = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call[0]).toBe(BASE + '/agent/designs');
    expect(call[1].method).toBe('POST');
    expect(JSON.parse(call[1].body)).toEqual({ name: 'Board', blocks: [{ type: 'heading', text: 'Hi' }] });
  });

  it('refuses legacy publication locally even if the configured server would accept it', async () => {
    const fetchImpl = fetchReturning(200, { success: true, data: { id: 's1', name: 'Lobby', slug: 'lobby', status: 'offline', currentPlaylistId: null } });
    const client = new VewportAgentClient({ baseUrl: BASE, apiKey: 'k', fetchImpl });
    const screenId = '00000000-0000-4000-8000-000000000001';
    const designId = '00000000-0000-4000-8000-000000000002';
    await expect(client.publishToScreen(screenId, { designId })).rejects.toMatchObject({ status: 409 });
    await expect(client.publishToScreen(screenId, { designId })).rejects.toThrow(/AGENT_PUBLICATION_REVIEW_REQUIRED/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('preserves useful scoped permission guidance on a 4xx', async () => {
    const fetchImpl = fetchReturning(403, {
      success: false,
      error: { message: 'API key is missing required scope(s): designs:write' },
    });
    const client = new VewportAgentClient({ baseUrl: BASE, apiKey: 'k', fetchImpl });
    await expect(client.createDesign({ name: 'x', blocks: [{ type: 'body', text: 'x' }] })).rejects.toBeInstanceOf(
      VewportApiError,
    );
    await expect(
      client.createDesign({ name: 'x', blocks: [{ type: 'body', text: 'x' }] }),
    ).rejects.toThrow(/designs:write/);
  });

  it.each([500, 502, 503])('keeps upstream %s private detail out of errors while retaining retry metadata', async status => {
    const marker = 'synthetic_private_backend_content';
    const fetchImpl = vi.fn(async () => Response.json({
      success: false,
      error: { message: marker, code: marker, details: { content: marker } },
    }, { status, headers: { 'retry-after': '3' } }));
    const client = new VewportAgentClient({ baseUrl: BASE, apiKey: 'synthetic', fetchImpl });
    const error: unknown = await client.listScreens().catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(VewportApiError);
    expect(error).toMatchObject({ status, retryAfterSeconds: 3 });
    expect((error as Error).message).toMatch(/write may already have completed/);
    expect((error as Error).message).not.toContain(marker);
    expect((error as Error).stack).not.toContain(marker);
    expect(error).not.toHaveProperty('cause');
    expect(JSON.stringify(error)).not.toContain(marker);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([
    [500, '<html>synthetic_private_proxy_body</html>'],
    [502, '{synthetic_private_invalid_json'],
    [503, ''],
  ] as const)('uses the same private-safe guidance for non-JSON %s', async (status, body) => {
    const fetchImpl = vi.fn(async () => new Response(body, { status, headers: { 'retry-after': '3' } }));
    const client = new VewportAgentClient({ baseUrl: BASE, apiKey: 'synthetic', fetchImpl });
    const failure: unknown = await client.listScreens().catch((error: unknown) => error);
    expect(failure).toMatchObject({ status, retryAfterSeconds: 3 });
    expect((failure as Error).message).toMatch(/write may already have completed/);
    expect((failure as Error).message).not.toContain('synthetic_private');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('retains original operation identities after a private materialization 5xx without another write', async () => {
    const marker = 'synthetic_private_reservation_detail';
    const fetchImpl = fetchReturning(503, { success: false, error: { message: marker } });
    const client = new VewportAgentClient({ baseUrl: BASE, apiKey: 'synthetic', fetchImpl });
    const nonce = '00000000-0000-4000-8000-000000000099';
    const operationId = '00000000-0000-4000-8000-000000000098';
    const now = Date.now();
    const failure: unknown = await client.materializeDesign({
      id: operationId, clientNonce: nonce, action: 'create_design', state: 'reserved',
      requestFingerprint: 'a'.repeat(64), createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60000).toISOString(), retainedUntil: new Date(now + 3600000).toISOString(),
    }, { name: 'Synthetic', blocks: [{ type: 'body', text: 'Synthetic' }] }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ status: 503, recovery: { operationId, clientNonce: nonce } });
    expect(JSON.stringify(failure)).not.toContain(marker);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('refuses the legacy shared-media upsert locally even against an older server', async () => {
    const fetchImpl = fetchReturning(201, { success: true, data: { id: 'm1', name: 'Poster', mediaType: 'image' } });
    const client = new VewportAgentClient({ baseUrl: BASE, apiKey: 'k', fetchImpl });
    await expect(client.createMediaFromUrl('https://example.invalid/poster.png', 'Poster')).rejects.toMatchObject({ status: 409 });
    await expect(client.createMediaFromUrl('https://example.invalid/poster.png')).rejects.toThrow(/AGENT_OPERATION_REQUIRED/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
