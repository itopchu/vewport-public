import 'reflect-metadata';
// assertHostResolvesPublic (used by the refreshEndpoint mint path) does a real
// DNS lookup; pin it to a public IP so these unit tests stay hermetic. The
// static isPublicUrl gate still runs against the literal refresh endpoint, so
// private-host rejection is still exercised.
jest.mock('node:dns/promises', () => ({
  lookup: jest.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]),
}));

import { StreamAuthType } from '@vewport/shared-types';
import { StreamAuthResolver } from '../services/stream-auth-resolver.service';
import type { StreamConnection } from '../entities/stream-connection.entity';
import { fakeSecretCipher } from './stream-test-helpers';

const ENC_KEY = 'unit-test-stream-secret-key-0123456789abcdef';

function resolver(): { resolver: StreamAuthResolver; cipher: ReturnType<typeof fakeSecretCipher> } {
  const cipher = fakeSecretCipher(ENC_KEY);
  return { resolver: new StreamAuthResolver(cipher), cipher };
}

function conn(partial: Partial<StreamConnection>): StreamConnection {
  return {
    id: 'conn-1',
    organizationId: 'org-1',
    mediaAssetId: 'asset-1',
    createdByUserId: 'user-1',
    authType: StreamAuthType.NONE,
    username: null,
    headerName: null,
    refreshEndpoint: null,
    secretCiphertext: null,
    secretHint: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    mediaAsset: undefined as never,
    ...partial,
  };
}

function mockFetch(
  impl: (url: string, init: RequestInit) => Partial<Response> & { _bodyText?: string },
): jest.Mock {
  const fn = jest.fn(async (url: string, init: RequestInit) => {
    const r = impl(url, init);
    const text = r._bodyText ?? '';
    return {
      ok: r.ok ?? true,
      status: r.status ?? 200,
      body: null,
      text: async () => text,
      ...r,
    } as unknown as Response;
  });
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}

describe('StreamAuthResolver', () => {
  const URL = 'https://cdn.example.com/live/s.m3u8';
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('resolves a null connection to {mode:none}', async () => {
    const { resolver: r } = resolver();
    await expect(r.resolve(null, URL)).resolves.toEqual({
      auth: { mode: 'none' },
      urlOverride: null,
    });
  });

  it('produces bearer Authorization headers, withCredentials false', async () => {
    const { resolver: r, cipher } = resolver();
    const c = conn({
      authType: StreamAuthType.BEARER,
      secretCiphertext: cipher.encrypt('tok-123'),
    });
    const res = await r.resolve(c, URL);
    expect(res.auth).toEqual({
      mode: 'headers',
      headers: { Authorization: 'Bearer tok-123' },
      withCredentials: false,
    });
    expect(res.urlOverride).toBeNull();
  });

  it('produces basic Authorization headers, withCredentials true', async () => {
    const { resolver: r, cipher } = resolver();
    const c = conn({
      authType: StreamAuthType.BASIC,
      username: 'alice',
      secretCiphertext: cipher.encrypt('pw'),
    });
    const res = await r.resolve(c, URL);
    const expected = 'Basic ' + Buffer.from('alice:pw').toString('base64');
    expect(res.auth).toEqual({
      mode: 'headers',
      headers: { Authorization: expected },
      withCredentials: true,
    });
  });

  it('produces a custom header for HEADER auth', async () => {
    const { resolver: r, cipher } = resolver();
    const c = conn({
      authType: StreamAuthType.HEADER,
      headerName: 'X-Stream-Key',
      secretCiphertext: cipher.encrypt('abc'),
    });
    const res = await r.resolve(c, URL);
    expect(res.auth).toEqual({
      mode: 'headers',
      headers: { 'X-Stream-Key': 'abc' },
      withCredentials: false,
    });
  });

  describe('signedUrl — token-in-URL (no refreshEndpoint)', () => {
    it('appends the token + exp to the stored URL; never in the auth payload', async () => {
      const { resolver: r, cipher } = resolver();
      const c = conn({
        authType: StreamAuthType.SIGNED_URL,
        secretCiphertext: cipher.encrypt('sign-key-xyz'),
      });
      const res = await r.resolve(c, URL);
      expect(res.auth.mode).toBe('signedUrl');
      if (res.auth.mode === 'signedUrl') {
        expect(typeof res.auth.expiresAt).toBe('string');
      }
      expect(res.urlOverride).toContain('key=sign-key-xyz');
      expect(res.urlOverride).toContain('exp=');
      expect(JSON.stringify(res.auth)).not.toContain('sign-key-xyz');
    });

    it('keeps the signed-URL TTL above the 6h player refresh window', async () => {
      const SIX_HOURS_SECONDS = 6 * 60 * 60;
      const { resolver: r, cipher } = resolver();
      const c = conn({
        authType: StreamAuthType.SIGNED_URL,
        secretCiphertext: cipher.encrypt('sign-key-xyz'),
      });
      const before = Date.now();
      const res = await r.resolve(c, URL);
      expect(res.auth.mode).toBe('signedUrl');
      if (res.auth.mode === 'signedUrl') {
        const ttlSeconds = (Date.parse(res.auth.expiresAt) - before) / 1000;
        expect(ttlSeconds).toBeGreaterThan(SIX_HOURS_SECONDS);
      }
    });
  });

  describe('signedUrl — server-side mint (refreshEndpoint set)', () => {
    it('calls the endpoint with the secret as a Bearer header and ships ONLY the minted URL', async () => {
      const { resolver: r, cipher } = resolver();
      const minted = 'https://signed.cdn.example.com/live/s.m3u8?Signature=abc&Expires=999';
      const fetchMock = mockFetch(() => ({ ok: true, _bodyText: JSON.stringify({ url: minted }) }));
      const c = conn({
        authType: StreamAuthType.SIGNED_URL,
        refreshEndpoint: 'https://mint.example.com/sign',
        secretCiphertext: cipher.encrypt('super-secret-mint-token'),
      });

      const res = await r.resolve(c, URL);

      // The minted URL is shipped verbatim; the secret is NOWHERE in it.
      expect(res.auth.mode).toBe('signedUrl');
      expect(res.urlOverride).toBe(minted);
      expect(res.urlOverride).not.toContain('super-secret-mint-token');

      // The secret went out as a server-to-server Bearer header, and the URL
      // we fetched carries no secret (only the non-secret exp hint).
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [calledUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(calledUrl).toContain('mint.example.com/sign');
      expect(calledUrl).not.toContain('super-secret-mint-token');
      expect(calledUrl).toContain('exp=');
      const headers = init.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer super-secret-mint-token');
      expect(init.redirect).toBe('error');
    });

    it('accepts a bare text/plain URL body', async () => {
      const { resolver: r, cipher } = resolver();
      const minted = 'https://signed.cdn.example.com/x.m3u8?sig=1';
      mockFetch(() => ({ ok: true, _bodyText: minted + '\n' }));
      const c = conn({
        authType: StreamAuthType.SIGNED_URL,
        refreshEndpoint: 'https://mint.example.com/sign',
        secretCiphertext: cipher.encrypt('tok'),
      });
      const res = await r.resolve(c, URL);
      expect(res.urlOverride).toBe(minted);
    });

    it('rejects a private/SSRF refresh endpoint without fetching', async () => {
      const { resolver: r, cipher } = resolver();
      const fetchMock = mockFetch(() => ({ ok: true, _bodyText: 'x' }));
      const c = conn({
        authType: StreamAuthType.SIGNED_URL,
        refreshEndpoint: 'http://169.254.169.254/latest/meta-data/',
        secretCiphertext: cipher.encrypt('tok'),
      });
      const res = await r.resolve(c, URL);
      expect(res).toEqual({ auth: { mode: 'none' }, urlOverride: null });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('degrades to {mode:none} on a non-2xx mint response', async () => {
      const { resolver: r, cipher } = resolver();
      mockFetch(() => ({ ok: false, status: 502, _bodyText: 'bad gateway' }));
      const c = conn({
        authType: StreamAuthType.SIGNED_URL,
        refreshEndpoint: 'https://mint.example.com/sign',
        secretCiphertext: cipher.encrypt('tok'),
      });
      const res = await r.resolve(c, URL);
      expect(res).toEqual({ auth: { mode: 'none' }, urlOverride: null });
    });

    it('degrades when the mint endpoint returns a non-http(s) URL', async () => {
      const { resolver: r, cipher } = resolver();
      mockFetch(() => ({ ok: true, _bodyText: 'file:///etc/passwd' }));
      const c = conn({
        authType: StreamAuthType.SIGNED_URL,
        refreshEndpoint: 'https://mint.example.com/sign',
        secretCiphertext: cipher.encrypt('tok'),
      });
      const res = await r.resolve(c, URL);
      expect(res).toEqual({ auth: { mode: 'none' }, urlOverride: null });
    });

    it('degrades when the mint call throws (e.g. redirect / network error)', async () => {
      const { resolver: r, cipher } = resolver();
      mockFetch(() => {
        throw new Error('redirect not allowed');
      });
      const c = conn({
        authType: StreamAuthType.SIGNED_URL,
        refreshEndpoint: 'https://mint.example.com/sign',
        secretCiphertext: cipher.encrypt('tok'),
      });
      const res = await r.resolve(c, URL);
      expect(res).toEqual({ auth: { mode: 'none' }, urlOverride: null });
    });
  });

  it('degrades to {mode:none} when the secret cannot be decrypted', async () => {
    const { resolver: r } = resolver();
    const c = conn({
      authType: StreamAuthType.BEARER,
      secretCiphertext: 'v1:not:a:valid-envelope',
    });
    const res = await r.resolve(c, URL);
    expect(res.auth).toEqual({ mode: 'none' });
    expect(res.urlOverride).toBeNull();
  });
});
