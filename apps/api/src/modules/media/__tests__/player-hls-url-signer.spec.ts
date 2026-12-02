import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../../../config/app.config';
import { PlayerHlsUrlSigner } from '../services/player-hls-url-signer.service';

/**
 * Unit tests for {@link PlayerHlsUrlSigner} — the HMAC capability scheme
 * behind the PUBLIC player HLS routes. These pin the security contract:
 * a minted URL verifies, any tampered field (org / asset / key / exp)
 * does not, and expiry is enforced.
 */

const ORG = '11111111-1111-4111-8111-111111111111';
const ASSET = '22222222-2222-4222-8222-222222222222';
const KEY = 'transcoded/' + ASSET + '/720p/playlist.m3u8';

function makeSigner(): PlayerHlsUrlSigner {
  const values: Record<string, string> = {
    API_URL: 'https://api.test/',
    API_PREFIX: 'v1',
    JWT_SECRET: 'unit-test-secret-at-least-32-chars-long!!',
  };
  const config = {
    get: (key: string) => values[key],
  } as unknown as ConfigService<EnvConfig, true>;
  return new PlayerHlsUrlSigner(config);
}

/** Parse `org`/`exp`/`sig`/`key` out of a minted URL or relative URI. */
function queryOf(url: string): Record<string, string> {
  const q = url.slice(url.indexOf('?') + 1);
  const out: Record<string, string> = {};
  for (const pair of q.split('&')) {
    const eq = pair.indexOf('=');
    out[pair.slice(0, eq)] = decodeURIComponent(pair.slice(eq + 1));
  }
  return out;
}

describe('PlayerHlsUrlSigner', () => {
  it('mints an absolute master URL under API_URL/API_PREFIX whose signature verifies', () => {
    const signer = makeSigner();
    const url = signer.manifestUrl(ORG, ASSET);

    expect(url.startsWith('https://api.test/v1/media/player-hls/' + ASSET + '/master.m3u8?')).toBe(true);
    const q = queryOf(url);
    expect(q.org).toBe(ORG);
    expect(signer.isFresh(Number(q.exp))).toBe(true);
    expect(signer.verifyManifest(ORG, ASSET, Number(q.exp), q.sig)).toBe(true);
  });

  it('rejects a manifest signature when any bound field is tampered', () => {
    const signer = makeSigner();
    const q = queryOf(signer.manifestUrl(ORG, ASSET));
    const exp = Number(q.exp);

    // Wrong org / wrong asset / shifted expiry / mangled sig all fail.
    expect(signer.verifyManifest('33333333-3333-4333-8333-333333333333', ASSET, exp, q.sig)).toBe(false);
    expect(signer.verifyManifest(ORG, '44444444-4444-4444-8444-444444444444', exp, q.sig)).toBe(false);
    expect(signer.verifyManifest(ORG, ASSET, exp + 1, q.sig)).toBe(false);
    expect(signer.verifyManifest(ORG, ASSET, exp, q.sig.slice(0, -2) + 'xx')).toBe(false);
    expect(signer.verifyManifest(ORG, ASSET, exp, '')).toBe(false);
  });

  it('mints a RELATIVE playlist URI binding the variant key into its own signature', () => {
    const signer = makeSigner();
    const uri = signer.playlistPath(ORG, ASSET, KEY);

    // Relative (no scheme, no leading slash) so it resolves against the
    // master URL's directory — `…/player-hls/:id/playlist?…`.
    expect(uri.startsWith('playlist?')).toBe(true);
    const q = queryOf(uri);
    expect(q.key).toBe(KEY);
    expect(signer.verifyPlaylist(ORG, ASSET, KEY, Number(q.exp), q.sig)).toBe(true);
    // A signature for one variant key never validates another key.
    expect(
      signer.verifyPlaylist(ORG, ASSET, 'transcoded/' + ASSET + '/1080p/playlist.m3u8', Number(q.exp), q.sig),
    ).toBe(false);
    // Domain separation: a playlist sig is not a manifest sig.
    expect(signer.verifyManifest(ORG, ASSET, Number(q.exp), q.sig)).toBe(false);
  });

  it('isFresh accepts a future expiry and rejects past / garbage values', () => {
    const signer = makeSigner();
    const now = Math.floor(Date.now() / 1000);
    expect(signer.isFresh(now + 60)).toBe(true);
    expect(signer.isFresh(now - 1)).toBe(false);
    expect(signer.isFresh(Number.NaN)).toBe(false);
    expect(signer.isFresh(Number.POSITIVE_INFINITY)).toBe(false);
  });

  describe('quantized expiry (dedupe stability — Sprint 3 F1)', () => {
    const TTL = 8 * 60 * 60; // player TTL
    const BUCKET = TTL / 2;
    // An arbitrary bucket-aligned instant (unix seconds).
    const BUCKET_START = Math.floor(1_800_000_000 / BUCKET) * BUCKET;

    let nowSpy: jest.SpyInstance<number, []>;

    beforeEach(() => {
      nowSpy = jest.spyOn(Date, 'now');
    });

    afterEach(() => {
      nowSpy.mockRestore();
    });

    it('mints byte-identical URLs for every resolve inside one bucket window', () => {
      const signer = makeSigner();

      nowSpy.mockReturnValue(BUCKET_START * 1000);
      const first = signer.manifestUrl(ORG, ASSET, TTL);
      const firstPlaylist = signer.playlistPath(ORG, ASSET, KEY, TTL);

      // Same bucket, seconds later and just before the boundary.
      nowSpy.mockReturnValue((BUCKET_START + 17) * 1000);
      expect(signer.manifestUrl(ORG, ASSET, TTL)).toBe(first);
      nowSpy.mockReturnValue((BUCKET_START + BUCKET - 1) * 1000);
      expect(signer.manifestUrl(ORG, ASSET, TTL)).toBe(first);
      expect(signer.playlistPath(ORG, ASSET, KEY, TTL)).toBe(firstPlaylist);
    });

    it('rotates the minted URL exactly once per bucket boundary', () => {
      const signer = makeSigner();

      nowSpy.mockReturnValue((BUCKET_START + BUCKET - 1) * 1000);
      const beforeBoundary = signer.manifestUrl(ORG, ASSET, TTL);
      nowSpy.mockReturnValue((BUCKET_START + BUCKET) * 1000);
      const afterBoundary = signer.manifestUrl(ORG, ASSET, TTL);

      expect(afterBoundary).not.toBe(beforeBoundary);
      // The rotated URL still verifies — rotation is transparent to auth.
      const q = queryOf(afterBoundary);
      expect(signer.verifyManifest(ORG, ASSET, Number(q.exp), q.sig)).toBe(true);
    });

    it('guarantees validity of at least the full TTL and at most 1.5×TTL', () => {
      const signer = makeSigner();

      // Sample the extremes and the middle of a bucket window.
      for (const offset of [0, 1, Math.floor(BUCKET / 2), BUCKET - 1]) {
        const nowSec = BUCKET_START + offset;
        nowSpy.mockReturnValue(nowSec * 1000);
        const q = queryOf(signer.manifestUrl(ORG, ASSET, TTL));
        const validFor = Number(q.exp) - nowSec;
        // Never less than the advertised TTL (a mint just before a bucket
        // boundary must not undercut the player's refresh cadence)…
        expect(validFor).toBeGreaterThan(TTL);
        // …and never more than 1.5× it (replay window stays bounded).
        expect(validFor).toBeLessThanOrEqual(1.5 * TTL);
      }
    });
  });
});
