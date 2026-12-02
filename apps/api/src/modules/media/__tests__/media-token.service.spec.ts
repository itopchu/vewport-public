import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../../../config/app.config';
import { MediaTokenService } from '../services/media-token.service';

/**
 * Unit tests for MediaTokenService — the stable, edge-cacheable media-delivery
 * URL builder for the private media-gateway.
 *
 * The single most important property is FORMULA PARITY with the gateway's
 * nginx directive `secure_link_md5 "$mkey:0$media_url_secret"`. Any drift here
 * makes every token 403 at the gateway, so the formula is pinned both with an
 * independently-computed digest AND a hard-coded literal vector.
 */

type ConfigValues = Partial<{
  NODE_ENV: 'development' | 'production' | 'test';
  MEDIA_DELIVERY: 'presign' | 'token';
  MEDIA_URL_SECRET: string;
  STORAGE_CDN_URL: string;
  STORAGE_PUBLIC_ENDPOINT: string;
}>;

function makeConfig(values: ConfigValues): ConfigService<EnvConfig, true> {
  return {
    get: (key: string): string | undefined =>
      (values as Record<string, string | undefined>)[key],
  } as unknown as ConfigService<EnvConfig, true>;
}

describe('MediaTokenService — mode gating', () => {
  it('is disabled by default (presign mode) via disabled()', () => {
    expect(MediaTokenService.disabled().isEnabled()).toBe(false);
  });

  it('is disabled when MEDIA_DELIVERY is unset', () => {
    const svc = new MediaTokenService(makeConfig({}));
    expect(svc.isEnabled()).toBe(false);
  });

  it('is disabled when MEDIA_DELIVERY=presign even with a secret + cdn set', () => {
    const svc = new MediaTokenService(
      makeConfig({
        MEDIA_DELIVERY: 'presign',
        MEDIA_URL_SECRET: 'testsecret',
        STORAGE_CDN_URL: 'https://cdn.vewport.com',
      }),
    );
    expect(svc.isEnabled()).toBe(false);
  });

  it('is enabled when MEDIA_DELIVERY=token and fully configured', () => {
    const svc = new MediaTokenService(
      makeConfig({
        MEDIA_DELIVERY: 'token',
        MEDIA_URL_SECRET: 'testsecret',
        STORAGE_CDN_URL: 'https://cdn.vewport.com',
      }),
    );
    expect(svc.isEnabled()).toBe(true);
  });
});

describe('MediaTokenService — boot-time misconfiguration guards', () => {
  it('throws when token mode is selected without MEDIA_URL_SECRET', () => {
    expect(
      () =>
        new MediaTokenService(
          makeConfig({
            MEDIA_DELIVERY: 'token',
            STORAGE_CDN_URL: 'https://cdn.vewport.com',
          }),
        ),
    ).toThrow(/MEDIA_URL_SECRET/);
  });

  it('throws when token mode is selected without a CDN base', () => {
    expect(
      () =>
        new MediaTokenService(
          makeConfig({
            MEDIA_DELIVERY: 'token',
            MEDIA_URL_SECRET: 'testsecret',
          }),
        ),
    ).toThrow(/STORAGE_CDN_URL|STORAGE_PUBLIC_ENDPOINT/);
  });

  it('treats an empty-string secret as unset (throws in token mode)', () => {
    expect(
      () =>
        new MediaTokenService(
          makeConfig({
            MEDIA_DELIVERY: 'token',
            MEDIA_URL_SECRET: '',
            STORAGE_CDN_URL: 'https://cdn.vewport.com',
          }),
        ),
    ).toThrow(/MEDIA_URL_SECRET/);
  });
});

describe('MediaTokenService — production presign warning', () => {
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it('warns loudly when NODE_ENV=production and mode resolves to presign', () => {
    new MediaTokenService(
      makeConfig({ NODE_ENV: 'production', MEDIA_DELIVERY: 'presign' }),
    );
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0][0])).toMatch(
      /presign in production.*defeat.*caching/i,
    );
  });

  it('warns when NODE_ENV=production and MEDIA_DELIVERY is unset (defaults to presign)', () => {
    new MediaTokenService(makeConfig({ NODE_ENV: 'production' }));
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('does not warn in development presign mode', () => {
    new MediaTokenService(
      makeConfig({ NODE_ENV: 'development', MEDIA_DELIVERY: 'presign' }),
    );
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('does not warn in production token mode', () => {
    new MediaTokenService(
      makeConfig({
        NODE_ENV: 'production',
        MEDIA_DELIVERY: 'token',
        MEDIA_URL_SECRET: 'testsecret',
        STORAGE_CDN_URL: 'https://cdn.vewport.com',
      }),
    );
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

describe('MediaTokenService — token formula parity with nginx secure_link_md5', () => {
  const SECRET = 'testsecret';
  const svc = new MediaTokenService(
    makeConfig({
      MEDIA_DELIVERY: 'token',
      MEDIA_URL_SECRET: SECRET,
      STORAGE_CDN_URL: 'https://cdn.vewport.com',
    }),
  );

  it('matches base64url(MD5("<key>:0<secret>")) with no padding (independent digest)', () => {
    const key = 'org/abc/def.webp';
    const expected = createHash('md5')
      .update(key + ':0' + SECRET)
      .digest('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    expect(svc.computeToken(key)).toBe(expected);
  });

  it('matches a hard-coded literal vector (catches any silent formula drift)', () => {
    // base64url(MD5("org/x/y.webp:0testsecret")) — computed out-of-band.
    expect(svc.computeToken('org/x/y.webp')).toBe('j7H1-WjS85bK-3ie2iXqLQ');
  });

  it('produces a 22-char base64url token (16-byte MD5, no padding)', () => {
    const token = svc.computeToken('org/anything/file.avif');
    expect(token).toHaveLength(22);
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('is deterministic for the same key + secret', () => {
    expect(svc.computeToken('org/k.webp')).toBe(svc.computeToken('org/k.webp'));
  });

  it('changes when the key changes', () => {
    expect(svc.computeToken('org/a.webp')).not.toBe(svc.computeToken('org/b.webp'));
  });

  it('changes when the secret changes', () => {
    const other = new MediaTokenService(
      makeConfig({
        MEDIA_DELIVERY: 'token',
        MEDIA_URL_SECRET: 'a-different-secret',
        STORAGE_CDN_URL: 'https://cdn.vewport.com',
      }),
    );
    expect(svc.computeToken('org/x.webp')).not.toBe(other.computeToken('org/x.webp'));
  });
});

describe('MediaTokenService — tokenUrl', () => {
  it('builds <cdn>/m/<token>/<key> using STORAGE_CDN_URL', () => {
    const svc = new MediaTokenService(
      makeConfig({
        MEDIA_DELIVERY: 'token',
        MEDIA_URL_SECRET: 'testsecret',
        STORAGE_CDN_URL: 'https://cdn.vewport.com',
      }),
    );
    const key = 'org/x/y.webp';
    expect(svc.tokenUrl(key)).toBe(
      'https://cdn.vewport.com/m/' + svc.computeToken(key) + '/' + key,
    );
  });

  it('strips a trailing slash on the CDN base', () => {
    const svc = new MediaTokenService(
      makeConfig({
        MEDIA_DELIVERY: 'token',
        MEDIA_URL_SECRET: 'testsecret',
        STORAGE_CDN_URL: 'https://cdn.vewport.com/',
      }),
    );
    expect(svc.tokenUrl('k.webp')).toMatch(/^https:\/\/cdn\.vewport\.com\/m\//);
    expect(svc.tokenUrl('k.webp')).not.toContain('com//m/');
  });

  it('falls back to STORAGE_PUBLIC_ENDPOINT when STORAGE_CDN_URL is unset', () => {
    const svc = new MediaTokenService(
      makeConfig({
        MEDIA_DELIVERY: 'token',
        MEDIA_URL_SECRET: 'testsecret',
        STORAGE_PUBLIC_ENDPOINT: 'https://cdn.vewport.com',
      }),
    );
    expect(svc.tokenUrl('k.webp')).toMatch(/^https:\/\/cdn\.vewport\.com\/m\//);
  });

  it('preserves an exact reserved/unicode key without creating URL query or fragment authority', () => {
    const svc = new MediaTokenService(makeConfig({ MEDIA_DELIVERY: 'token', MEDIA_URL_SECRET: 'testsecret', STORAGE_CDN_URL: 'https://cdn.vewport.com' }));
    const key = 'org/café/room #1 %2F.png', url = new URL(svc.tokenUrl(key));
    expect(url.pathname).toBe('/m/' + svc.computeToken(key) + '/org/caf%C3%A9/room%20%231%20%252F.png');
    expect(url.search).toBe(''); expect(url.hash).toBe('');
  });

  it('throws when called on a disabled (presign) instance', () => {
    expect(() => MediaTokenService.disabled().tokenUrl('k.webp')).toThrow(
      /not configured/,
    );
  });
});
