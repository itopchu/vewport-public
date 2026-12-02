import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';

import type { EnvConfig } from '../../../config/app.config';
import {
  BunnyCdnPurge,
  CdnPurgeService,
  CloudflareCdnPurge,
  NoopCdnPurge,
} from '../cdn-purge.service';
import { MediaTokenService } from '../services/media-token.service';

/**
 * Unit tests for the CDN purge layer.
 *
 * Providers (Session 6.8 / Track C — replaces the Decision #96 stubs) are
 * dumb ABSOLUTE-URL purgers; the outer `CdnPurgeService` owns the
 * key → URL-forms mapping (Stabilization 3.3): in token mode a key is
 * publicly served under BOTH `https://<zone>/<key>` and the edge-cached
 * `…/m/<token>/<key>` gateway form, and a purge that misses the latter
 * leaves deleted content streamable from the 1y-immutable edge cache.
 *
 * The providers use Node 20's built-in `fetch`; we mock it per-case via
 * `globalThis.fetch = jest.fn(...)` and assert on URL + headers + body.
 *
 * Test matrix:
 *   1. Cloudflare — happy path: zone/token wired, fetch called with the
 *      correct API URL, Bearer auth, JSON body containing every absolute
 *      URL the CDN must invalidate (one batched call).
 *   2. Cloudflare — 4xx: provider re-throws so the outer wrapper can log.
 *   3. Cloudflare — credentials unset: silently returns without calling
 *      fetch (best-effort contract; outer wrapper logs).
 *   4. Bunny — happy path: AccessKey header + URL-encoded `url=` query,
 *      one request PER url form.
 *   5. Bunny — 4xx: provider re-throws (after attempting every form).
 *   6. Noop — returns immediately, never touches fetch.
 *   7. Outer service — token mode emits BOTH url forms; presign mode emits
 *      the single direct form; provider errors are swallowed.
 */

interface CdnEnvSubset {
  CDN_CACHE_DISABLED?: boolean;
  CDN_PROVIDER?: string;
  CDN_CLOUDFLARE_ZONE_ID?: string;
  CDN_CLOUDFLARE_API_TOKEN?: string;
  CDN_BUNNY_API_KEY?: string;
  CDN_ZONE_DOMAIN?: string;
  MEDIA_DELIVERY?: string;
  MEDIA_URL_SECRET?: string;
  STORAGE_CDN_URL?: string;
  STORAGE_PUBLIC_ENDPOINT?: string;
  NODE_ENV?: string;
}

function makeConfig(values: CdnEnvSubset): ConfigService<EnvConfig, true> {
  return {
    get: (key: keyof CdnEnvSubset) => values[key],
  } as unknown as ConfigService<EnvConfig, true>;
}

function okResponse(): Response {
  return {
    ok: true,
    status: 200,
    text: async () => '',
    json: async () => ({ success: true }),
  } as unknown as Response;
}

function forbiddenResponse(): Response {
  return {
    ok: false,
    status: 403,
    text: async () => 'Forbidden',
  } as unknown as Response;
}

describe('CdnPurge providers — Session 6.8 Track C', () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    (globalThis as { fetch: typeof globalThis.fetch }).fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('Cloudflare sends ONE batched purge request with zone, token, and every absolute URL form', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okResponse());
    (globalThis as { fetch: unknown }).fetch = fetchMock;

    const provider = new CloudflareCdnPurge(
      makeConfig({
        CDN_CLOUDFLARE_ZONE_ID: 'zone-abc',
        CDN_CLOUDFLARE_API_TOKEN: 'token-xyz',
      }),
    );

    await provider.purgeUrls(
      [
        'https://cdn.example.com/uploads/org-1/file-42.jpg',
        'https://cdn.example.com/m/tok/uploads/org-1/file-42.jpg',
      ],
      'uploads/org-1/file-42.jpg',
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://api.cloudflare.com/client/v4/zones/zone-abc/purge_cache',
    );
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer token-xyz');
    expect(headers['Content-Type']).toBe('application/json');
    expect(typeof init.body).toBe('string');
    const parsed = JSON.parse(init.body as string) as { files: string[] };
    expect(parsed).toEqual({
      files: [
        'https://cdn.example.com/uploads/org-1/file-42.jpg',
        'https://cdn.example.com/m/tok/uploads/org-1/file-42.jpg',
      ],
    });
  });

  it('Cloudflare logs + throws on 4xx', async () => {
    const fetchMock = jest.fn().mockResolvedValue(forbiddenResponse());
    (globalThis as { fetch: unknown }).fetch = fetchMock;

    const provider = new CloudflareCdnPurge(
      makeConfig({
        CDN_CLOUDFLARE_ZONE_ID: 'zone-abc',
        CDN_CLOUDFLARE_API_TOKEN: 'token-xyz',
      }),
    );

    await expect(
      provider.purgeUrls(
        ['https://cdn.example.com/uploads/org-1/forbidden.jpg'],
        'uploads/org-1/forbidden.jpg',
      ),
    ).rejects.toThrow(
      /Cloudflare purge uploads\/org-1\/forbidden\.jpg failed: 403 Forbidden/,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('Cloudflare skips silently when zone/token unset', async () => {
    const fetchMock = jest.fn();
    (globalThis as { fetch: unknown }).fetch = fetchMock;

    const provider = new CloudflareCdnPurge(makeConfig({}));

    await expect(
      provider.purgeUrls(
        ['https://cdn.example.com/uploads/org-1/file.jpg'],
        'uploads/org-1/file.jpg',
      ),
    ).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Cloudflare skips silently when there are no URL forms to purge', async () => {
    const fetchMock = jest.fn();
    (globalThis as { fetch: unknown }).fetch = fetchMock;

    const provider = new CloudflareCdnPurge(
      makeConfig({
        CDN_CLOUDFLARE_ZONE_ID: 'zone-abc',
        CDN_CLOUDFLARE_API_TOKEN: 'token-xyz',
      }),
    );

    await expect(
      provider.purgeUrls([], 'uploads/org-1/file.jpg'),
    ).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Bunny sends one purge request PER url form with AccessKey + encoded URL', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okResponse());
    (globalThis as { fetch: unknown }).fetch = fetchMock;

    const provider = new BunnyCdnPurge(
      makeConfig({ CDN_BUNNY_API_KEY: 'bunny-key-1' }),
    );

    await provider.purgeUrls(
      [
        'https://cdn.example.com/uploads/org-1/photo (final).png',
        'https://cdn.example.com/m/tok/uploads/org-1/photo (final).png',
      ],
      'uploads/org-1/photo (final).png',
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstTarget = encodeURIComponent(
      'https://cdn.example.com/uploads/org-1/photo (final).png',
    );
    const secondTarget = encodeURIComponent(
      'https://cdn.example.com/m/tok/uploads/org-1/photo (final).png',
    );
    const [url1, init1] = fetchMock.mock.calls[0] as [string, RequestInit];
    const [url2] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url1).toBe('https://api.bunny.net/purge?async=true&url=' + firstTarget);
    expect(url2).toBe('https://api.bunny.net/purge?async=true&url=' + secondTarget);
    expect(init1.method).toBe('POST');
    const headers = init1.headers as Record<string, string>;
    expect(headers.AccessKey).toBe('bunny-key-1');
    expect(init1.body).toBeUndefined();
  });

  it('Bunny attempts EVERY form, then throws listing the failed ones', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(forbiddenResponse())
      .mockResolvedValueOnce(okResponse());
    (globalThis as { fetch: unknown }).fetch = fetchMock;

    const provider = new BunnyCdnPurge(
      makeConfig({ CDN_BUNNY_API_KEY: 'bunny-key-1' }),
    );

    await expect(
      provider.purgeUrls(
        [
          'https://cdn.example.com/uploads/org-1/file.jpg',
          'https://cdn.example.com/m/tok/uploads/org-1/file.jpg',
        ],
        'uploads/org-1/file.jpg',
      ),
    ).rejects.toThrow(/Bunny purge uploads\/org-1\/file\.jpg failed: .*403 Forbidden/);
    // The second form was still attempted despite the first failing.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('Noop returns immediately (and never calls fetch)', async () => {
    const fetchMock = jest.fn();
    (globalThis as { fetch: unknown }).fetch = fetchMock;

    const provider = new NoopCdnPurge();

    await expect(
      provider.purgeUrls(
        ['https://cdn.example.com/uploads/org-1/file.jpg'],
        'uploads/org-1/file.jpg',
      ),
    ).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(provider.providerName).toBe('none');
  });
});

describe('CdnPurgeService — key → URL forms (Stabilization 3.3)', () => {
  const KEY = 'transcoded/content/blob-1/master-token.m3u8';
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    (globalThis as { fetch: typeof globalThis.fetch }).fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('requires an explicit no-cache acknowledgement before required cleanup can use no provider', async () => {
    const fetchMock = jest.fn(); globalThis.fetch = fetchMock;
    const omitted = makeConfig({});
    await expect(new CdnPurgeService(omitted, new MediaTokenService(omitted)).purgeRequired(KEY)).rejects.toThrow(/not configured/);
    const explicit = makeConfig({ CDN_PROVIDER: 'none', CDN_CACHE_DISABLED: true });
    await expect(new CdnPurgeService(explicit, new MediaTokenService(explicit)).purgeRequired(KEY)).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('required cleanup rejects missing provider credentials instead of acknowledging a skip', async () => {
    const fetchMock = jest.fn();
    globalThis.fetch = fetchMock;
    const config = makeConfig({ CDN_PROVIDER: 'cloudflare', CDN_ZONE_DOMAIN: 'cdn.example.com' });
    const service = new CdnPurgeService(config, new MediaTokenService(config));
    await expect(service.purgeRequired(KEY)).rejects.toThrow(/not configured/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('required cleanup propagates provider failure for durable retry', async () => {
    globalThis.fetch = jest.fn().mockResolvedValue(forbiddenResponse());
    const config = makeConfig({ CDN_PROVIDER: 'cloudflare', CDN_CLOUDFLARE_ZONE_ID: 'fixture-zone',
      CDN_CLOUDFLARE_API_TOKEN: 'fixture-no-authority', CDN_ZONE_DOMAIN: 'cdn.example.com' });
    const service = new CdnPurgeService(config, new MediaTokenService(config));
    await expect(service.purgeRequired(KEY)).rejects.toThrow(/403/);
  });

  it('does not accept HTTP 200 with a failed Cloudflare acknowledgement', async () => {
    globalThis.fetch = jest.fn().mockResolvedValue({ ...okResponse(), json: async () => ({ success: false }) });
    const config = makeConfig({ CDN_PROVIDER: 'cloudflare', CDN_CLOUDFLARE_ZONE_ID: 'fixture-zone',
      CDN_CLOUDFLARE_API_TOKEN: 'fixture-no-authority', CDN_ZONE_DOMAIN: 'cdn.example.com' });
    const service = new CdnPurgeService(config, new MediaTokenService(config));
    await expect(service.purgeRequired(KEY)).rejects.toThrow(/did not acknowledge/);
  });

  it('forwards cancellation to the required provider request', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okResponse()); globalThis.fetch = fetchMock;
    const config = makeConfig({ CDN_PROVIDER: 'cloudflare', CDN_CLOUDFLARE_ZONE_ID: 'fixture-zone',
      CDN_CLOUDFLARE_API_TOKEN: 'fixture-no-authority', CDN_ZONE_DOMAIN: 'cdn.example.com' });
    const service = new CdnPurgeService(config, new MediaTokenService(config));
    const signal = new AbortController().signal;
    await service.purgeRequired(KEY, signal);
    expect((fetchMock.mock.calls[0][1] as RequestInit).signal).toBe(signal);
  });

  function purgedFiles(fetchMock: jest.Mock): string[] {
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    return (JSON.parse(init.body as string) as { files: string[] }).files;
  }

  it('token mode purges BOTH the direct form and the exact /m/<token>/<key> gateway form', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okResponse());
    (globalThis as { fetch: unknown }).fetch = fetchMock;

    const config = makeConfig({
      CDN_PROVIDER: 'cloudflare',
      CDN_CLOUDFLARE_ZONE_ID: 'zone-abc',
      CDN_CLOUDFLARE_API_TOKEN: 'token-xyz',
      CDN_ZONE_DOMAIN: 'cdn.example.com',
      MEDIA_DELIVERY: 'token',
      MEDIA_URL_SECRET: 'unit-test-media-secret',
      STORAGE_CDN_URL: 'https://cdn.example.com',
    });
    const tokenService = new MediaTokenService(config);
    const service = new CdnPurgeService(config, tokenService);

    await service.purge(KEY);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(purgedFiles(fetchMock)).toEqual([
      'https://cdn.example.com/' + KEY,
      // The token form is the EXACT tokenUrl output — the URL players fetch
      // and the edge caches for a year.
      tokenService.tokenUrl(KEY),
    ]);
    expect(tokenService.tokenUrl(KEY)).toContain('/m/');
  });

  it('presign mode purges only the single direct form', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okResponse());
    (globalThis as { fetch: unknown }).fetch = fetchMock;

    const config = makeConfig({
      CDN_PROVIDER: 'cloudflare',
      CDN_CLOUDFLARE_ZONE_ID: 'zone-abc',
      CDN_CLOUDFLARE_API_TOKEN: 'token-xyz',
      CDN_ZONE_DOMAIN: 'cdn.example.com',
      // MEDIA_DELIVERY unset → presign → MediaTokenService disabled.
    });
    const service = new CdnPurgeService(config, new MediaTokenService(config));

    await service.purge(KEY);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(purgedFiles(fetchMock)).toEqual(['https://cdn.example.com/' + KEY]);
  });

  it('swallows provider errors — a failed purge never throws to the caller', async () => {
    const fetchMock = jest.fn().mockResolvedValue(forbiddenResponse());
    (globalThis as { fetch: unknown }).fetch = fetchMock;

    const config = makeConfig({
      CDN_PROVIDER: 'cloudflare',
      CDN_CLOUDFLARE_ZONE_ID: 'zone-abc',
      CDN_CLOUDFLARE_API_TOKEN: 'token-xyz',
      CDN_ZONE_DOMAIN: 'cdn.example.com',
    });
    const service = new CdnPurgeService(config, new MediaTokenService(config));

    await expect(service.purge(KEY)).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the noop provider semantics (provider=none logs-and-skips, no fetch)', async () => {
    const fetchMock = jest.fn();
    (globalThis as { fetch: unknown }).fetch = fetchMock;

    const config = makeConfig({ CDN_ZONE_DOMAIN: 'cdn.example.com' });
    const service = new CdnPurgeService(config, new MediaTokenService(config));

    await expect(service.purge(KEY)).resolves.toBeUndefined();
    expect(service.providerName).toBe('none');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
