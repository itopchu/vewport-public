import { afterEach, describe, expect, it, vi } from 'vitest';
import { VewportAgentClient } from './client';

const BASE = 'https://api.example.test/v1';
const SCREEN = { id: 'screen-1', name: 'Lobby', slug: 'lobby', status: 'offline', currentPlaylistId: null };
const MEDIA = { id: 'media-1', name: 'Menu', mediaType: 'image', width: 1920, height: 1080 };

afterEach(() => vi.useRealTimers());

describe('bounded agent discovery', () => {
  it('does not retain or echo malformed API URL contents through native error input fields', () => {
    const sensitive = 'synthetic-sensitive-config';
    try {
      new VewportAgentClient({ baseUrl: 'not a URL ' + sensitive, apiKey: 'synthetic-only' });
      throw new Error('Expected invalid configuration');
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain('valid absolute URL');
      expect((error as Error).stack).not.toContain(sensitive);
      expect(JSON.stringify(error)).not.toContain(sensitive);
      expect(error).not.toHaveProperty('input');
    }
  });

  it('can discover screens past the first page', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({
        success: true, data: [SCREEN], meta: { page: 1, pageSize: 1, total: 2, totalPages: 2 },
      }))
      .mockResolvedValueOnce(Response.json({
        success: true, data: [{ ...SCREEN, id: 'screen-2' }],
        meta: { page: 2, pageSize: 1, total: 2, totalPages: 2 },
      }));
    const client = new VewportAgentClient({ baseUrl: BASE, apiKey: 'test-key', fetchImpl });

    const first = await client.listScreens({ pageSize: 1 });
    const last = await client.listScreens({ page: first.meta.page + 1, pageSize: 1 });

    expect(last.data[0].id).toBe('screen-2');
    expect(last.meta.page).toBe(last.meta.totalPages);
    expect(fetchImpl.mock.calls[1][0]).toBe(BASE + '/agent/screens?page=2&pageSize=1');
  });

  it('passes opaque media cursors and filters without changing their meaning', async () => {
    const cursor = 'opaque/+&=cursor';
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({
        success: true, data: [MEDIA], meta: { nextCursor: cursor, hasMore: true, pageSize: 1 },
      }))
      .mockResolvedValueOnce(Response.json({
        success: true, data: [], meta: { nextCursor: null, hasMore: false, pageSize: 1 },
      }));
    const client = new VewportAgentClient({ baseUrl: BASE, apiKey: 'test-key', fetchImpl });
    const first = await client.listMedia({ q: 'Tea & coffee', pageSize: 1 });
    const last = await client.listMedia({ cursor: first.meta.nextCursor ?? undefined, q: 'Tea & coffee', pageSize: 1 });

    const url = new URL(String(fetchImpl.mock.calls[1][0]));
    expect(url.searchParams.get('cursor')).toBe(cursor);
    expect(url.searchParams.get('q')).toBe('Tea & coffee');
    expect(last).toEqual({ data: [], meta: { nextCursor: null, hasMore: false, pageSize: 1 } });
  });

  it.each([
    { success: true, data: [SCREEN] },
    { success: false, data: [SCREEN], meta: { page: 1, pageSize: 20, total: 1, totalPages: 1 } },
    { success: true, data: [{ id: 'incomplete' }], meta: { page: 1, pageSize: 20, total: 1, totalPages: 1 } },
  ])('rejects incomplete or unsuccessful discovery envelopes', async (body) => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json(body));
    const client = new VewportAgentClient({ baseUrl: BASE, apiKey: 'test-key', fetchImpl });
    await expect(client.listScreens()).rejects.toThrow(/Invalid Vewport API response/);
  });

  it('rejects a continuation flag without a usable cursor', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      success: true, data: [MEDIA], meta: { nextCursor: null, hasMore: true, pageSize: 24 },
    }));
    const client = new VewportAgentClient({ baseUrl: BASE, apiKey: 'test-key', fetchImpl });
    await expect(client.listMedia()).rejects.toThrow(/Invalid Vewport API response/);
  });

  it('rejects an excessive requested page size before contacting the API', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const client = new VewportAgentClient({ baseUrl: BASE, apiKey: 'test-key', fetchImpl });
    await expect(client.listScreens({ pageSize: 101 })).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('cancels an oversized streamed body even without a Content-Length', async () => {
    const cancelled = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(65)); },
      cancel: cancelled,
    });
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(body));
    const client = new VewportAgentClient({
      baseUrl: BASE, apiKey: 'test-key', fetchImpl, maxResponseBytes: 64,
    });
    await expect(client.listScreens()).rejects.toThrow(/response exceeds/i);
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it('bounds error bodies as well as successful responses', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('x'.repeat(65), { status: 503 }));
    const client = new VewportAgentClient({
      baseUrl: BASE, apiKey: 'test-key', fetchImpl, maxResponseBytes: 64,
    });
    await expect(client.listScreens()).rejects.toThrow(/response exceeds/i);
  });

  it('times out a stalled request without retrying a mutation', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }));
    const client = new VewportAgentClient({
      baseUrl: BASE, apiKey: 'test-key', fetchImpl, requestTimeoutMs: 20,
    });
    const result = expect(client.createDesign({ name: 'Menu', blocks: [{ type: 'body', text: 'Menu' }] })).rejects.toThrow(/timed out/i);
    await vi.advanceTimersByTimeAsync(20);
    await result;
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('times out and cancels a response that stalls after its headers', async () => {
    vi.useFakeTimers();
    const cancelled = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel: cancelled });
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(body));
    const client = new VewportAgentClient({
      baseUrl: BASE, apiKey: 'test-key', fetchImpl, requestTimeoutMs: 20,
    });
    const result = expect(client.listMedia()).rejects.toThrow(/timed out/i);
    await vi.advanceTimersByTimeAsync(20);
    await result;
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it('does not send an already cancelled request', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = vi.fn<typeof fetch>();
    const client = new VewportAgentClient({ baseUrl: BASE, apiKey: 'test-key', fetchImpl });
    await expect(client.listScreens({}, controller.signal)).rejects.toMatchObject({ status: 499 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('cancels an active streamed response on caller cancellation', async () => {
    const controller = new AbortController();
    const cancelled = vi.fn();
    let markReading: (() => void) | undefined;
    const reading = new Promise<void>((resolve) => { markReading = resolve; });
    const body = new ReadableStream<Uint8Array>({
      pull() { markReading?.(); }, cancel: cancelled,
    }, { highWaterMark: 0 });
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(body));
    const client = new VewportAgentClient({ baseUrl: BASE, apiKey: 'test-key', fetchImpl });
    const result = expect(client.listScreens({}, controller.signal)).rejects.toMatchObject({ status: 499 });
    await reading;
    controller.abort();
    await result;
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it.each([true, false])('preserves Retry-After on JSON and non-JSON rate errors (%s)', async (json) => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      json ? JSON.stringify({ success: false, error: { message: 'Rate limited' } }) : 'Rate limited',
      { status: 429, headers: { 'Retry-After': '12' } },
    ));
    const client = new VewportAgentClient({ baseUrl: BASE, apiKey: 'test-key', fetchImpl });
    await expect(client.listScreens()).rejects.toMatchObject({ status: 429, retryAfterSeconds: 12 });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('rejects HTML returned with a successful status', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Proxy login</html>'));
    const client = new VewportAgentClient({ baseUrl: BASE, apiKey: 'test-key', fetchImpl });
    await expect(client.listScreens()).rejects.toThrow(/Invalid Vewport API response/);
  });

  it('accepts a response exactly at its decoded byte budget', async () => {
    const text = JSON.stringify({ success: true, data: [], meta: { nextCursor: null, hasMore: false, pageSize: 24 } });
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(text));
    const client = new VewportAgentClient({
      baseUrl: BASE, apiKey: 'test-key', fetchImpl, maxResponseBytes: Buffer.byteLength(text),
    });
    await expect(client.listMedia()).resolves.toMatchObject({ data: [], meta: { hasMore: false } });
  });

  it('compares decoded stream bytes rather than compressed Content-Length', async () => {
    const text = JSON.stringify({ success: true, data: { id: 'd', name: 'Menu' } });
    // A native fetch response retains wire headers after decompression.
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(text, {
      headers: { 'Content-Encoding': 'gzip', 'Content-Length': String(Buffer.byteLength(text) + 20) },
    }));
    const client = new VewportAgentClient({
      baseUrl: BASE, apiKey: 'test-key', fetchImpl, maxResponseBytes: Buffer.byteLength(text),
    });
    await expect(client.createDesign({ name: 'Menu', blocks: [{ type: 'body', text: 'Menu' }] })).resolves.toEqual({ id: 'd', name: 'Menu' });
  });

  it('does not forward API keys across an HTTP redirect', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('', {
      status: 302, headers: { location: 'https://other.example.test' },
    }));
    const client = new VewportAgentClient({ baseUrl: BASE, apiKey: 'test-key', fetchImpl });
    await expect(client.listScreens()).rejects.toMatchObject({ status: 302 });
    expect(fetchImpl.mock.calls[0][1]?.redirect).toBe('manual');
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it.each(['http://public.example.test/v1', 'https://user:password@api.example.test/v1', 'https://api.example.test/v1?key=secret'])('rejects unsafe API URL configuration (%s)', (baseUrl) => {
    expect(() => new VewportAgentClient({ baseUrl, apiKey: 'test-key' })).toThrow(/API URL/);
  });
});
