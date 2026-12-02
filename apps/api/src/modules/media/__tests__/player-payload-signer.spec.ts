import 'reflect-metadata';
import {
  PlayerPayloadSigner,
  PLAYER_MEDIA_SIGN_TTL_SECONDS,
} from '../services/player-payload-signer.service';
import { MediaUrlSigner } from '../services/media-url-signer.service';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';
import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../../../config/app.config';

/**
 * Phase 7 — PlayerPayloadSigner unit tests.
 *
 * The signer walks an arbitrary JSON payload (player config DTO or
 * `content:updated` socket envelope), substitutes every string that
 * looks like a persisted bucket URL with a presigned GET URL, and
 * passes everything else through verbatim. The tests below pin:
 *
 *   1. CDN-prefixed URLs are recognised and signed.
 *   2. Endpoint+bucket-prefixed URLs (the dev MinIO path) are also recognised.
 *   3. External URLs (livestream sources, foreign CDNs) are passed through.
 *   4. Already-signed URLs are idempotent — re-walking is safe.
 *   5. Deeply nested structures (canvasData blobs, layout zones) are walked.
 *   6. Arrays are walked element-wise.
 *   7. With no storage configured, the payload is returned untouched.
 */

interface SignerCapture {
  signKeyCalls: Array<{ key: string; ttlSeconds: number }>;
}

function makeConfigService(
  values: Partial<{
    STORAGE_CDN_URL: string;
    STORAGE_PUBLIC_ENDPOINT: string;
    STORAGE_ENDPOINT: string;
    STORAGE_BUCKET: string;
  }>,
): ConfigService<EnvConfig, true> {
  return {
    get: (key: string): string | undefined => {
      // Cast — we only consult a handful of keys, all string-typed.
      return (values as Record<string, string | undefined>)[key];
    },
  } as unknown as ConfigService<EnvConfig, true>;
}

function makeUrlSigner(): { signer: MediaUrlSigner; cap: SignerCapture } {
  const cap: SignerCapture = { signKeyCalls: [] };
  const storage: MediaStorage = {
    async putObject() { throw new Error('not used'); },
    async putObjectStream() { throw new Error('not used'); },
    async getObject() { throw new Error('not used'); },
    async deleteObject() { throw new Error('not used'); },
    async getPresignedUrl(key: string, ttlSeconds: number): Promise<string> {
      cap.signKeyCalls.push({ key, ttlSeconds });
      return 'https://signed.test/' + key + '?X-Amz-Signature=stub&X-Amz-Expires=' + ttlSeconds;
    },
    async getPresignedUploadUrl() { throw new Error('not used'); },
    async headObject() { throw new Error('not used'); },
    async createMultipartUpload() { throw new Error('not used'); },
    async getPresignedPartUrl() { throw new Error('not used'); },
    async completeMultipartUpload() { throw new Error('not used'); },
    async abortMultipartUpload() { throw new Error('not used'); },
  };
  return { signer: new MediaUrlSigner(storage), cap };
}

describe('PlayerPayloadSigner — external stream auth pass-through', () => {
  it('leaves an external stream URL + resolved auth headers untouched', async () => {
    const { signer, cap } = makeUrlSigner();
    const payload = new PlayerPayloadSigner(
      makeConfigService({ STORAGE_CDN_URL: 'https://cdn.example.com' }),
      signer,
    );

    // A resolved stream placement: the stream URL is on a FOREIGN host (not
    // our bucket CDN), and the auth carries header values (a bearer token).
    // The shape-agnostic prefix-match walker must pass both through verbatim
    // — the secret-derived header value must NOT be rewritten or signed.
    const resolvedComposition = {
      placements: [
        {
          id: 'p1',
          content: {
            kind: 'stream' as const,
            mediaAssetId: 'asset-1',
            url: 'https://3rdparty-cdn.example.org/live/s.m3u8',
            protocol: 'hls' as const,
            auth: {
              mode: 'headers' as const,
              headers: { Authorization: 'Bearer super-secret-token-xyz' },
              withCredentials: false,
            },
          },
        },
      ],
    };

    const result = await payload.signPayload(resolvedComposition);

    // URL unchanged (foreign host), header value unchanged, nothing signed.
    expect(result.placements[0].content.url).toBe(
      'https://3rdparty-cdn.example.org/live/s.m3u8',
    );
    expect(result.placements[0].content.auth.headers.Authorization).toBe(
      'Bearer super-secret-token-xyz',
    );
    expect(cap.signKeyCalls).toHaveLength(0);
  });
});

describe('PlayerPayloadSigner — recognised URL prefixes', () => {
  it('substitutes a CDN-prefixed URL with a signed URL', async () => {
    const { signer, cap } = makeUrlSigner();
    const payload = new PlayerPayloadSigner(
      makeConfigService({ STORAGE_CDN_URL: 'https://cdn.example.com' }),
      signer,
    );

    const result = await payload.signPayload({
      url: 'https://cdn.example.com/raw/org-1/asset-x/hero.mp4',
    });

    expect(result.url).toContain('X-Amz-Signature');
    expect(cap.signKeyCalls).toEqual([
      { key: 'raw/org-1/asset-x/hero.mp4', ttlSeconds: PLAYER_MEDIA_SIGN_TTL_SECONDS },
    ]);
  });

  it('substitutes an endpoint+bucket-prefixed URL (dev MinIO path)', async () => {
    const { signer, cap } = makeUrlSigner();
    const payload = new PlayerPayloadSigner(
      makeConfigService({
        STORAGE_PUBLIC_ENDPOINT: 'http://localhost:9000',
        STORAGE_BUCKET: 'vewport',
      }),
      signer,
    );

    const result = await payload.signPayload({
      url: 'http://localhost:9000/vewport/raw/org-1/asset-x/hero.mp4',
    });

    expect(result.url).toContain('X-Amz-Signature');
    expect(cap.signKeyCalls).toEqual([
      { key: 'raw/org-1/asset-x/hero.mp4', ttlSeconds: PLAYER_MEDIA_SIGN_TTL_SECONDS },
    ]);
  });

  it('falls back to STORAGE_ENDPOINT when STORAGE_PUBLIC_ENDPOINT is unset', async () => {
    const { signer, cap } = makeUrlSigner();
    const payload = new PlayerPayloadSigner(
      makeConfigService({
        STORAGE_ENDPOINT: 'http://internal-minio:9000',
        STORAGE_BUCKET: 'vewport',
      }),
      signer,
    );

    const result = await payload.signPayload({
      url: 'http://internal-minio:9000/vewport/raw/org-1/asset-x/hero.mp4',
    });

    expect(result.url).toContain('X-Amz-Signature');
    expect(cap.signKeyCalls).toHaveLength(1);
  });

  it('strips a trailing query string from the URL before signing the key', async () => {
    // The same URL field may carry a query (e.g. ?v=2 for cache-busting)
    // when the dashboard caches a row before re-signing. The signer must
    // not include the query in the key it asks storage to sign.
    const { signer, cap } = makeUrlSigner();
    const payload = new PlayerPayloadSigner(
      makeConfigService({ STORAGE_CDN_URL: 'https://cdn.example.com' }),
      signer,
    );

    await payload.signPayload({
      url: 'https://cdn.example.com/raw/org-1/asset-x/hero.mp4?v=2',
    });

    expect(cap.signKeyCalls).toEqual([
      { key: 'raw/org-1/asset-x/hero.mp4', ttlSeconds: PLAYER_MEDIA_SIGN_TTL_SECONDS },
    ]);
  });
});

describe('PlayerPayloadSigner — non-matching strings', () => {
  it('passes external URLs (livestream, foreign CDNs) through unchanged', async () => {
    const { signer, cap } = makeUrlSigner();
    const payload = new PlayerPayloadSigner(
      makeConfigService({ STORAGE_CDN_URL: 'https://cdn.example.com' }),
      signer,
    );

    const result = await payload.signPayload({
      hls: 'https://livestream.example.org/foo.m3u8',
      logo: 'https://logo.cdn.test/logo.png',
    });

    expect(result.hls).toBe('https://livestream.example.org/foo.m3u8');
    expect(result.logo).toBe('https://logo.cdn.test/logo.png');
    expect(cap.signKeyCalls).toHaveLength(0);
  });

  it('RE-SIGNS a stale presigned URL for our own bucket (designer-persisted 1h URLs)', async () => {
    // The designer saves the dashboard's 1h-presigned URL into canvasData;
    // a player rendering it hours later must get a FRESH signature, not the
    // dead one (this exact case 403'd every loop on live screens).
    const { signer, cap } = makeUrlSigner();
    const payload = new PlayerPayloadSigner(
      makeConfigService({ STORAGE_CDN_URL: 'https://cdn.example.com' }),
      signer,
    );

    const stale =
      'https://cdn.example.com/raw/org-1/asset-x/hero.mp4' +
      '?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=3600&X-Amz-Signature=dead';
    const result = await payload.signPayload({ url: stale });

    expect(cap.signKeyCalls).toEqual([
      expect.objectContaining({ key: 'raw/org-1/asset-x/hero.mp4' }),
    ]);
    expect(result.url).toContain('X-Amz-Signature');
    expect(result.url).not.toContain('X-Amz-Signature=dead');
  });

  it('still passes a FOREIGN presigned URL through unchanged (prefix mismatch)', async () => {
    const { signer, cap } = makeUrlSigner();
    const payload = new PlayerPayloadSigner(
      makeConfigService({ STORAGE_CDN_URL: 'https://cdn.example.com' }),
      signer,
    );

    const foreign =
      'https://someone-elses-bucket.s3.amazonaws.com/clip.mp4?X-Amz-Signature=theirs';
    const result = await payload.signPayload({ url: foreign });

    expect(result.url).toBe(foreign);
    expect(cap.signKeyCalls).toHaveLength(0);
  });

  it('passes through non-string primitives (numbers, booleans, null) verbatim', async () => {
    const { signer } = makeUrlSigner();
    const payload = new PlayerPayloadSigner(
      makeConfigService({ STORAGE_CDN_URL: 'https://cdn.example.com' }),
      signer,
    );

    const result = await payload.signPayload({
      n: 42,
      b: true,
      nul: null,
      und: undefined,
    });

    expect(result.n).toBe(42);
    expect(result.b).toBe(true);
    expect(result.nul).toBeNull();
    expect(result.und).toBeUndefined();
  });
});

describe('PlayerPayloadSigner — recursion', () => {
  it('walks deeply nested objects and arrays (canvasData / layout zones shape)', async () => {
    const { signer, cap } = makeUrlSigner();
    const payload = new PlayerPayloadSigner(
      makeConfigService({ STORAGE_CDN_URL: 'https://cdn.example.com' }),
      signer,
    );

    const result = await payload.signPayload({
      activeDesign: {
        id: 'design-1',
        canvasData: {
          background: 'https://cdn.example.com/raw/org-1/bg/img.jpg',
          objects: [
            { type: 'image', src: 'https://cdn.example.com/raw/org-1/o1/img.png' },
            { type: 'text', text: 'hello' },
            {
              type: 'group',
              children: [
                { type: 'image', src: 'https://cdn.example.com/raw/org-1/o2/img.jpg' },
              ],
            },
          ],
        },
      },
      activeVideoWall: {
        zones: [
          { id: 'z1', media: 'https://cdn.example.com/raw/org-1/z1/v.mp4' },
        ],
      },
    });

    const keys = cap.signKeyCalls.map((c) => c.key).sort();
    expect(keys).toEqual([
      'raw/org-1/bg/img.jpg',
      'raw/org-1/o1/img.png',
      'raw/org-1/o2/img.jpg',
      'raw/org-1/z1/v.mp4',
    ]);
    // Returned structure is parallel — non-URL leaves preserved.
    expect((result.activeDesign.canvasData.objects[1] as { text: string }).text).toBe(
      'hello',
    );
  });

  it('walks array elements (no off-by-one or sparse-array surprise)', async () => {
    const { signer, cap } = makeUrlSigner();
    const payload = new PlayerPayloadSigner(
      makeConfigService({ STORAGE_CDN_URL: 'https://cdn.example.com' }),
      signer,
    );

    const items = [
      { url: 'https://cdn.example.com/raw/a.mp4' },
      { url: 'https://cdn.example.com/raw/b.mp4' },
      { url: 'https://cdn.example.com/raw/c.mp4' },
    ];
    const result = await payload.signPayload({ items });

    expect(cap.signKeyCalls.map((c) => c.key)).toEqual([
      'raw/a.mp4',
      'raw/b.mp4',
      'raw/c.mp4',
    ]);
    expect(result.items).toHaveLength(3);
    for (const item of result.items) {
      expect((item as { url: string }).url).toContain('X-Amz-Signature');
    }
  });
});

describe('PlayerPayloadSigner — stable /m/ token URLs pass through verbatim (Stabilization 3.3)', () => {
  // Unpadded base64url MD5 — always exactly 22 chars, like the real gateway token.
  const TOKEN = 'AbCdEfGhIjKlMnOpQrStUv';

  it('does NOT rewrite a /m/<token>/<key> gateway URL on the CDN host', async () => {
    const { signer, cap } = makeUrlSigner();
    const payload = new PlayerPayloadSigner(
      makeConfigService({ STORAGE_CDN_URL: 'https://cdn.example.com' }),
      signer,
    );

    // The pre-authored token master manifest URL the compositions resolver
    // emits in token mode. It shares the CDN host with rewritable bucket
    // URLs, but it is STABLE and non-expiring — re-signing it would nest it
    // into a 404ing /m/<token2>/m/<token>/<key>.
    const stable =
      'https://cdn.example.com/m/' +
      TOKEN +
      '/transcoded/content/blob-1/master-token.m3u8';
    const result = await payload.signPayload({
      hlsManifestUrl: stable,
      // A sibling plain bucket URL must STILL be rewritten — the guard is
      // surgical, not a host-wide skip.
      url: 'https://cdn.example.com/raw/org-1/asset-x/clip.mp4',
    });

    expect(result.hlsManifestUrl).toBe(stable);
    expect(cap.signKeyCalls).toEqual([
      expect.objectContaining({ key: 'raw/org-1/asset-x/clip.mp4' }),
    ]);
  });

  it('passes /m/ token URLs through when nested deep in a resolved payload', async () => {
    const { signer, cap } = makeUrlSigner();
    const payload = new PlayerPayloadSigner(
      makeConfigService({ STORAGE_CDN_URL: 'https://cdn.example.com' }),
      signer,
    );

    const stable =
      'https://cdn.example.com/m/' + TOKEN + '/raw/org-1/asset-y/photo.jpg';
    const result = await payload.signPayload({
      placements: [{ content: { kind: 'media', hlsManifestUrl: stable } }],
    });

    expect(
      (result.placements[0].content as { hlsManifestUrl: string }).hlsManifestUrl,
    ).toBe(stable);
    expect(cap.signKeyCalls).toHaveLength(0);
  });

  it('still rewrites a path that merely STARTS with m/ but is not token-shaped', async () => {
    const { signer, cap } = makeUrlSigner();
    const payload = new PlayerPayloadSigner(
      makeConfigService({ STORAGE_CDN_URL: 'https://cdn.example.com' }),
      signer,
    );

    // 21-char second segment — not a gateway token (those are exactly 22).
    const notAToken =
      'https://cdn.example.com/m/' + 'x'.repeat(21) + '/whatever.bin';
    await payload.signPayload({ url: notAToken });

    expect(cap.signKeyCalls).toEqual([
      expect.objectContaining({ key: 'm/' + 'x'.repeat(21) + '/whatever.bin' }),
    ]);
  });
});

describe('PlayerPayloadSigner — TTL and degenerate config', () => {
  it('uses the 8h PLAYER_MEDIA_SIGN_TTL_SECONDS default', () => {
    // 8h covers a business day while shrinking the leak window for a presigned
    // URL captured off a player's LAN (the player re-signs every 6h anyway).
    expect(PLAYER_MEDIA_SIGN_TTL_SECONDS).toBe(8 * 60 * 60);
  });

  it('respects an explicit ttl override', async () => {
    const { signer, cap } = makeUrlSigner();
    const payload = new PlayerPayloadSigner(
      makeConfigService({ STORAGE_CDN_URL: 'https://cdn.example.com' }),
      signer,
    );

    await payload.signPayload(
      { url: 'https://cdn.example.com/raw/x.mp4' },
      900,
    );
    expect(cap.signKeyCalls).toEqual([{ key: 'raw/x.mp4', ttlSeconds: 900 }]);
  });

  it('returns the payload untouched when no CDN and no endpoint are configured', async () => {
    const { signer, cap } = makeUrlSigner();
    const payload = new PlayerPayloadSigner(
      makeConfigService({}),
      signer,
    );

    const input = {
      url: 'https://cdn.example.com/raw/x.mp4',
      nested: { also: 'https://cdn.example.com/raw/y.mp4' },
    };
    const result = await payload.signPayload(input);

    expect(result).toBe(input);
    expect(cap.signKeyCalls).toHaveLength(0);
  });

  it('survives a signer failure by leaving the offending URL intact', async () => {
    // Wrap the storage adapter so getPresignedUrl always throws — the
    // walker must not propagate, must log + keep the original URL so
    // the player can at least try the legacy public path during the
    // bucket-lockdown transition window.
    const storage: MediaStorage = {
      async putObject() { throw new Error('nope'); },
      async putObjectStream() { throw new Error('nope'); },
      async getObject() { throw new Error('nope'); },
      async deleteObject() { throw new Error('nope'); },
      async getPresignedUrl(): Promise<string> {
        throw new Error('AccessDenied');
      },
      async getPresignedUploadUrl() { throw new Error('nope'); },
      async headObject() { throw new Error('nope'); },
      async createMultipartUpload() { throw new Error('nope'); },
      async getPresignedPartUrl() { throw new Error('nope'); },
      async completeMultipartUpload() { throw new Error('nope'); },
      async abortMultipartUpload() { throw new Error('nope'); },
    };
    const signer = new MediaUrlSigner(storage);
    const payload = new PlayerPayloadSigner(
      makeConfigService({ STORAGE_CDN_URL: 'https://cdn.example.com' }),
      signer,
    );

    const original = 'https://cdn.example.com/raw/org-1/asset/hero.mp4';
    const result = await payload.signPayload({ url: original });

    expect(result.url).toBe(original);
  });
});
