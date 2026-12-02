import { describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import { VewportAgentClient, VewportApiError, type DesignSpecInput } from './client';
import { designSpecSchema } from './response-schemas';

function fixture(maxRequestBytes?: number) {
  const fetchImpl = vi.fn(async (_input: Parameters<typeof fetch>[0], _init?: Parameters<typeof fetch>[1]) => Response.json({ success: true, data: { id: 'draft', name: 'Menu' } }, { status: 201 }));
  const client = new VewportAgentClient({ baseUrl: 'https://api.fixture.invalid/v1', apiKey: 'synthetic-only', fetchImpl, maxRequestBytes });
  return { client, fetchImpl };
}

describe('Local MCP input and request boundaries', () => {
  it.each([
    ['not-a-url', undefined],
    { name: 'Menu', blocks: [] }, { name: 'Menu', width: 8000, blocks: [{ type: 'body', text: 'Soup' }] },
    { name: 'Menu', blocks: [null] }, { name: 'Menu', blocks: [{ type: 'body', text: 'x'.repeat(4001) }] },
    { name: 'Menu', blocks: [{ type: 'rect', color: '#fff', height: -1 }] },
    { name: 'Menu', blocks: [{ type: 'rect', color: '#fff ' }] },
  ])('rejects bad design input locally before HTTP', async value => {
    const f = fixture();
    expect(designSpecSchema.safeParse(value).success).toBe(false);
    await expect(f.client.createDesign(value as DesignSpecInput)).rejects.toMatchObject({ status: 400 });
    expect(f.fetchImpl).not.toHaveBeenCalled();
  });
  it('counts UTF-8 request bytes and refuses before sending', async () => {
    const f = fixture(100);
    await expect(f.client.createDesign({ name: 'Menu', blocks: [{ type: 'body', text: '€'.repeat(30) }] })).rejects.toMatchObject({ status: 413 });
    expect(f.fetchImpl).not.toHaveBeenCalled();
  });
  it.each([0, 1.5, Infinity])('rejects invalid maxRequestBytes %s', value => expect(() => fixture(value)).toThrow(/maxRequestBytes/));
  it.each([
    ['ftp://synthetic.invalid/poster.png', undefined],
    ['https://user:secret@synthetic.invalid/poster.png', undefined],
    ['https://synthetic.invalid/' + 'x'.repeat(2049), undefined],
    ['https://synthetic.invalid/poster.png', 'x'.repeat(201)],
  ] as const)('refuses unsupported import input before HTTP', async (url, name) => {
    const f = fixture(); await expect(f.client.createMediaFromUrl(url, name)).rejects.toBeInstanceOf(ZodError);
    expect(f.fetchImpl).not.toHaveBeenCalled();
  });
  it('refuses ambiguous or malformed publication ids locally', async () => {
    const f = fixture();
    const id = '00000000-0000-4000-8000-000000000001';
    await expect(f.client.publishToScreen(id, {})).rejects.toBeDefined();
    await expect(f.client.publishToScreen(id, { designId: id, mediaId: id })).rejects.toBeDefined();
    await expect(f.client.publishToScreen('invalid', { designId: id })).rejects.toBeDefined();
    expect(f.fetchImpl).not.toHaveBeenCalled();
  });
  it('normalizes the saved name while preserving valid text and request authority', async () => {
    const f = fixture();
    await expect(f.client.createDesign({ name: '  Menu  ', blocks: [{ type: 'body', text: 'Café €9.25' }] })).resolves.toEqual({ id: 'draft', name: 'Menu' });
    const init = f.fetchImpl.mock.calls[0]?.[1];
    expect(init?.headers).toMatchObject({ 'X-API-Key': 'synthetic-only' });
    expect(JSON.parse(String(init?.body))).toEqual({ name: 'Menu', blocks: [{ type: 'body', text: 'Café €9.25' }] });
  });
  it('normalizes mandatory Unicode line separators before HTTP', async () => {
    const f = fixture();
    await f.client.createDesign({ name: 'Menu', blocks: [{ type: 'body', text: 'One\u2028Two\u2029Three' }] });
    const body = JSON.parse(String(f.fetchImpl.mock.calls[0]?.[1]?.body)) as { blocks: Array<{ text: string }> };
    expect(body.blocks[0]?.text).toBe('One\nTwo\nThree');
  });
  it('returns a typed local request-size error', async () => {
    const f = fixture(1);
    await expect(f.client.createDesign({ name: 'M', blocks: [{ type: 'body', text: 'X' }] })).rejects.toBeInstanceOf(VewportApiError);
  });
});
