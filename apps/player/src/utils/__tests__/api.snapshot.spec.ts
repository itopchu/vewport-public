import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../env', () => ({ env: { apiUrl: 'http://api.test/v1' } }));
vi.mock('../storage', () => ({
  getStoredToken: () => 'synthetic-screen-token',
  getEffectiveScreenSlug: () => 'fixture-screen',
}));

import { requestSnapshotUploadUrl } from '../api';

afterEach(() => { vi.unstubAllGlobals(); });

describe('snapshot upload authorization transport', () => {
  it('sends the encoded JPEG size with the existing screen-bound request', async () => {
    const bundle = { uploadUrl: 'https://storage.invalid/fixture', key: 'owned', contentType: 'image/jpeg', maxBytes: 60_000, expiresAt: '2026-11-02T04:00:00Z' };
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true, data: bundle }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const signal = new AbortController().signal;
    await expect(requestSnapshotUploadUrl('screen-1', 12_345, signal)).resolves.toEqual(bundle);
    expect(fetch).toHaveBeenCalledWith('http://api.test/v1/player/screens/screen-1/snapshot/upload-url', {
      method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: 'Bearer synthetic-screen-token', 'x-screen-slug': 'fixture-screen' },
      body: JSON.stringify({ byteSize: 12_345 }), signal,
    });
  });
});
