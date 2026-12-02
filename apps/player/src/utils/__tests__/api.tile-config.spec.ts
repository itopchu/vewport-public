import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';

/**
 * Video-wall full fork Phase 4 — the client-side tile config-fetch routing.
 *
 * Contract under test (api.ts):
 *   - `fetchTileConfig` / `fetchTileConfigConditional` hit `/player/tile/config`
 *     (a tile's token only authenticates on the tile endpoints).
 *   - `fetchConfig` / `fetchConfigConditional` STILL hit `/player/config`
 *     (screen hot-path unchanged).
 *   - Both conditional variants attach the identical auth (Bearer) +
 *     `X-Screen-Slug` headers and honour `If-None-Match` → 304.
 *
 * Strategy: stub `../env` + `../storage` (so `getStoredToken` /
 * `getEffectiveScreenSlug` return deterministic values without touching
 * localStorage) and `global.fetch` (assert on the URL + headers it's called
 * with). Mirrors the fetch-stub harness in DisconnectButton.pin.spec.ts.
 */

vi.mock('../env', () => ({
  env: { apiUrl: 'http://api.test/v1' },
}));

vi.mock('../storage', () => ({
  getStoredToken: vi.fn(() => 'tile-token'),
  getEffectiveScreenSlug: vi.fn(() => 'tile-slug-ABCD'),
}));

import {
  fetchConfig,
  fetchConfigConditional,
  fetchTileConfig,
  fetchTileConfigConditional,
} from '../api';

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    ...init,
  });
}

const configBody = { screen: { id: 's1', slug: 'tile-slug-ABCD' } };

describe('api tile config routing', () => {
  let fetchSpy: Mock;

  beforeEach(() => {
    fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('fetchTileConfig GETs /player/tile/config with auth headers', async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse({ data: configBody }));

    await fetchTileConfig();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://api.test/v1/player/tile/config');
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer tile-token');
    expect(headers['x-screen-slug']).toBe('tile-slug-ABCD');
  });

  it('fetchConfig STILL GETs /player/config (screen hot-path unchanged)', async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse({ data: configBody }));

    await fetchConfig();

    const [url] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://api.test/v1/player/config');
  });

  it('fetchTileConfigConditional targets /player/tile/config and sends If-None-Match', async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ data: configBody }, { headers: { ETag: 'W/"tile-1"' } }),
    );

    const result = await fetchTileConfigConditional('W/"prev"');

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://api.test/v1/player/tile/config');
    const headers = init.headers as Record<string, string>;
    expect(headers['If-None-Match']).toBe('W/"prev"');
    expect(headers.Authorization).toBe('Bearer tile-token');
    expect(headers['x-screen-slug']).toBe('tile-slug-ABCD');
    expect(result).toEqual({
      notModified: false,
      config: configBody,
      etag: 'W/"tile-1"',
    });
  });

  it('fetchTileConfigConditional maps a 304 to { notModified: true }', async () => {
    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 304 }));

    const result = await fetchTileConfigConditional('W/"prev"');

    expect(result).toEqual({ notModified: true });
  });

  it('fetchConfigConditional STILL targets /player/config', async () => {
    fetchSpy.mockResolvedValueOnce(jsonResponse({ data: configBody }));

    await fetchConfigConditional(null);

    const [url] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://api.test/v1/player/config');
  });
});
