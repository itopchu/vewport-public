import 'reflect-metadata';
import {
  MediaAssetStatus,
  MediaType,
  type MediaRendition,
} from '@vewport/shared-types';
import {
  DEFAULT_MEDIA_SIGN_TTL_SECONDS,
  MediaUrlSigner,
  thumbnailKeyForMediaId,
} from '../services/media-url-signer.service';
import { MediaTokenService } from '../services/media-token.service';
import type { MediaAsset } from '../entities/media-asset.entity';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';
import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../../../config/app.config';

/**
 * Phase 7 — MediaUrlSigner unit tests.
 *
 * The signer is the single point where every persisted bucket key is
 * translated into a short-lived presigned GET URL. The tests below
 * lock in the three security-critical behaviours:
 *
 *   1. signAsset() emits an `expiresAt` that matches the requested TTL.
 *   2. The HLS rewrite path (master → variant → segments) never leaks
 *      a raw S3 URL out the bottom and never trusts attacker-supplied
 *      paths (the `keyBelongsToAsset` guard).
 *   3. signKey is a pure pass-through to the storage adapter — if a
 *      future implementation tries to compute its own signatures we
 *      want CI to surface it.
 *
 * Hand-rolled mocks for the same reason the other media specs use
 * them: a NestJS TestingModule + Postgres boot dwarfs the value of
 * these assertions.
 */

interface StorageCapture {
  presignCalls: Array<{ key: string; ttlSeconds: number }>;
  getObjectCalls: string[];
}

function makeSigner(opts?: {
  /** Raw bytes returned by `getObject(key)`. Defaults to an empty buffer. */
  objectBytes?: Record<string, string>;
  /** Force `getObject` to throw for the supplied keys. */
  getObjectFailures?: Set<string>;
}): { signer: MediaUrlSigner; cap: StorageCapture } {
  const cap: StorageCapture = { presignCalls: [], getObjectCalls: [] };
  const bytes = opts?.objectBytes ?? {};
  const failures = opts?.getObjectFailures ?? new Set<string>();

  const storage: MediaStorage = {
    async putObject() {
      throw new Error('not used');
    },
    async putObjectStream() {
      throw new Error('not used');
    },
    async getObject(key: string): Promise<Buffer> {
      cap.getObjectCalls.push(key);
      if (failures.has(key)) {
        throw new Error('getObject ' + key + ' boom');
      }
      return Buffer.from(bytes[key] ?? '', 'utf-8');
    },
    async deleteObject() {
      throw new Error('not used');
    },
    async getPresignedUrl(key: string, ttlSeconds: number): Promise<string> {
      cap.presignCalls.push({ key, ttlSeconds });
      return 'https://s3.test/' + key + '?X-Amz-Signature=stub&X-Amz-Expires=' + ttlSeconds;
    },
    async getPresignedUploadUrl() {
      throw new Error('not used');
    },
    async headObject() {
      throw new Error('not used');
    },
    async createMultipartUpload() {
      throw new Error('not used');
    },
    async getPresignedPartUrl() {
      throw new Error('not used');
    },
    async completeMultipartUpload() {
      throw new Error('not used');
    },
    async abortMultipartUpload() {
      throw new Error('not used');
    },
  };

  return { signer: new MediaUrlSigner(storage), cap };
}

function makeAsset(overrides: Partial<MediaAsset> = {}): MediaAsset {
  const now = new Date('2026-05-27T01:00:00.000Z');
  const base: Partial<MediaAsset> = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    organizationId: 'org-1',
    fileName: 'hero.mp4',
    originalName: 'hero.mp4',
    mediaType: MediaType.VIDEO,
    mimeType: 'video/mp4',
    fileSize: 50 * 1024 * 1024,
    width: 1920,
    height: 1080,
    duration: 30,
    url: '',
    thumbnailUrl: 'cdn://thumbnail-placeholder',
    storageKey: 'raw/org-1/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/hero.mp4',
    checksumSha256: 'a'.repeat(64),
    tags: [],
    status: MediaAssetStatus.READY,
    uploadedByUserId: 'user-1',
    renditions: [],
    hlsManifestKey: null,
    transcodeStatus: 'succeeded',
    optimizedVariants: null,
    createdAt: now,
    updatedAt: now,
  };
  return Object.assign(base, overrides) as MediaAsset;
}

describe('MediaUrlSigner — signAsset', () => {
  it('emits expiresAt ≈ now + ttlSeconds (within 1s clock-skew slack)', async () => {
    const { signer } = makeSigner();
    const asset = makeAsset();

    const before = Date.now();
    const signed = await signer.signAsset(asset, 3600);
    const after = Date.now();

    expect(signed.expiresAt).toBeGreaterThanOrEqual(before + 3600 * 1000);
    expect(signed.expiresAt).toBeLessThanOrEqual(after + 3600 * 1000 + 1000);
  });

  it('forwards the requested TTL verbatim to the storage adapter', async () => {
    const { signer, cap } = makeSigner();
    const asset = makeAsset({ thumbnailUrl: null });

    await signer.signAsset(asset, 7200);

    // At least the main `storageKey` call must use the explicit TTL.
    const mainCall = cap.presignCalls.find((c) => c.key === asset.storageKey);
    expect(mainCall).toBeDefined();
    expect(mainCall?.ttlSeconds).toBe(7200);
  });

  it('defaults to DEFAULT_MEDIA_SIGN_TTL_SECONDS (1h) when TTL is omitted', async () => {
    const { signer, cap } = makeSigner();
    const asset = makeAsset({ thumbnailUrl: null });

    await signer.signAsset(asset);

    const mainCall = cap.presignCalls.find((c) => c.key === asset.storageKey);
    expect(mainCall?.ttlSeconds).toBe(DEFAULT_MEDIA_SIGN_TTL_SECONDS);
    expect(DEFAULT_MEDIA_SIGN_TTL_SECONDS).toBe(3600);
  });

  it('signs the thumbnail key derived from the asset id (not whatever the row stores)', async () => {
    const { signer, cap } = makeSigner();
    // `thumbnailUrl` is a sentinel that the asset *has* a thumbnail —
    // the *key* the signer must use is derived from the asset id, not
    // any URL persisted on the row. This is the contract that lets the
    // bucket lockdown work without re-deriving thumbnail paths everywhere.
    const asset = makeAsset({ thumbnailUrl: 'whatever-was-stored-here' });

    const signed = await signer.signAsset(asset);

    expect(signed.thumbnailUrl).not.toBeNull();
    const expectedKey = thumbnailKeyForMediaId(asset.id);
    const thumbCall = cap.presignCalls.find((c) => c.key === expectedKey);
    expect(thumbCall).toBeDefined();
  });

  it('downgrades a per-field signing failure to null rather than throwing', async () => {
    // Setup: main storageKey succeeds, thumbnail fails. The list endpoint
    // would 500 if a single bad thumbnail killed the whole row.
    const failingThumbKey = thumbnailKeyForMediaId('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    const cap: StorageCapture = { presignCalls: [], getObjectCalls: [] };
    const storage: MediaStorage = {
      async putObject() { throw new Error('nope'); },
      async putObjectStream() { throw new Error('nope'); },
      async getObject() { throw new Error('nope'); },
      async deleteObject() { throw new Error('nope'); },
      async getPresignedUrl(key: string, ttlSeconds: number): Promise<string> {
        cap.presignCalls.push({ key, ttlSeconds });
        if (key === failingThumbKey) {
          throw new Error('thumbnail key not found');
        }
        return 'https://s3.test/' + key + '?X-Amz-Signature=stub';
      },
      async getPresignedUploadUrl() { throw new Error('nope'); },
      async headObject() { throw new Error('nope'); },
      async createMultipartUpload() { throw new Error('nope'); },
      async getPresignedPartUrl() { throw new Error('nope'); },
      async completeMultipartUpload() { throw new Error('nope'); },
      async abortMultipartUpload() { throw new Error('nope'); },
    };
    const signer = new MediaUrlSigner(storage);

    const asset = makeAsset({
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      thumbnailUrl: 'has-a-thumb',
    });
    const signed = await signer.signAsset(asset);

    expect(signed.thumbnailUrl).toBeNull();
    expect(signed.url).toContain('X-Amz-Signature');
  });
});

describe('MediaUrlSigner — signKey', () => {
  it('is a pure pass-through to storage.getPresignedUrl', async () => {
    const { signer, cap } = makeSigner();

    const url = await signer.signKey('raw/org-1/x/y.mp4', 600);

    expect(url).toContain('X-Amz-Signature');
    expect(cap.presignCalls).toEqual([{ key: 'raw/org-1/x/y.mp4', ttlSeconds: 600 }]);
  });

  it('returns an empty string for a null/empty key (EMBED assets) in either mode', async () => {
    const { signer, cap } = makeSigner();
    expect(await signer.signKey(null)).toBe('');
    expect(await signer.signKey('')).toBe('');
    expect(cap.presignCalls).toHaveLength(0);
  });
});

describe('MediaUrlSigner — signKey in MEDIA_DELIVERY=token mode', () => {
  it('refuses widget runtime presign fallback when token delivery is unavailable', () => {
    const { signer, cap } = makeSigner();
    expect(signer.signWidgetRuntimeKey('org/fixture/widget-plugins/content/runtime/isolated-v1.html')).toBeNull();
    expect(cap.presignCalls).toEqual([]);
  });
  function makeTokenConfig(): ConfigService<EnvConfig, true> {
    const values: Record<string, string | undefined> = {
      MEDIA_DELIVERY: 'token',
      MEDIA_URL_SECRET: 'testsecret',
      STORAGE_CDN_URL: 'https://cdn.vewport.com',
    };
    return {
      get: (key: string): string | undefined => values[key],
    } as unknown as ConfigService<EnvConfig, true>;
  }

  it('emits a stable gateway URL and does NOT call the presigner', async () => {
    const { cap } = makeSigner();
    // Re-build a signer wired to a token-enabled MediaTokenService over the
    // same capturing storage adapter.
    const captureStorage: MediaStorage = {
      async putObject() { throw new Error('not used'); },
      async putObjectStream() { throw new Error('not used'); },
      async getObject() { throw new Error('not used'); },
      async deleteObject() { throw new Error('not used'); },
      async getPresignedUrl(key: string, ttlSeconds: number): Promise<string> {
        cap.presignCalls.push({ key, ttlSeconds });
        return 'https://s3.test/' + key + '?X-Amz-Signature=stub';
      },
      async getPresignedUploadUrl() { throw new Error('not used'); },
      async headObject() { throw new Error('not used'); },
      async createMultipartUpload() { throw new Error('not used'); },
      async getPresignedPartUrl() { throw new Error('not used'); },
      async completeMultipartUpload() { throw new Error('not used'); },
      async abortMultipartUpload() { throw new Error('not used'); },
    };
    const tokenSvc = new MediaTokenService(makeTokenConfig());
    const signer = new MediaUrlSigner(captureStorage, tokenSvc);

    const key = 'org/abc/def.webp';
    const url = await signer.signKey(key, 600);

    // Stable gateway URL, never a presigned X-Amz one.
    expect(url).toBe('https://cdn.vewport.com/m/' + tokenSvc.computeToken(key) + '/' + key);
    expect(url).not.toContain('X-Amz-Signature');
    const runtimeKey = 'org/abc/widget-plugins/00000000-0000-4000-8000-000000000001/runtime/isolated-v1.html';
    expect(signer.signWidgetRuntimeKey(runtimeKey)).toBe('https://cdn.vewport.com/m/' + tokenSvc.computeToken(runtimeKey) + '/' + runtimeKey);
    // The presigner must NOT have been touched.
    expect(cap.presignCalls).toHaveLength(0);
  });

  it('normalizes a bucket-prefixed thumbnailUrl so the token URL is NOT double-bucketed', async () => {
    // Regression (prod gateway 404s observed 2026-06-22): a legacy thumbnail's
    // stored `thumbnailUrl` is a PATH-STYLE MinIO URL whose path begins with the
    // bucket name (`/<bucket>/thumbnails/media/<id>.jpg`). In token mode the
    // gateway prepends the bucket again, so the recovered key MUST be
    // bucket-RELATIVE (start at `thumbnails/`) or it resolves to
    // `<bucket>/<bucket>/thumbnails/…` → 404 and every legacy thumbnail breaks.
    const tokenSvc = new MediaTokenService(makeTokenConfig());
    const signer = new MediaUrlSigner(makeThrowingStorage(), tokenSvc);

    const expectedKey =
      'thumbnails/media/157c9d79-eea3-4d03-8b3d-55aee5e0ee68.jpg';
    const asset = makeAsset({
      id: '157c9d79-eea3-4d03-8b3d-55aee5e0ee68',
      thumbnailUrl: 'http://minio:9000/signagecraft/' + expectedKey,
    });

    const signed = await signer.signAsset(asset);

    expect(signed.thumbnailUrl).toBe(
      'https://cdn.vewport.com/m/' +
        tokenSvc.computeToken(expectedKey) +
        '/' +
        expectedKey,
    );
    // The two failure shapes the bug produced.
    expect(signed.thumbnailUrl).not.toContain('signagecraft/signagecraft');
    expect(signed.thumbnailUrl).not.toContain('/signagecraft/thumbnails');
  });

  // ── HLS fields in token mode (backlog hygiene fix, 2026-07-16) ──
  //
  // A `/m/` URL of a RAW manifest is broken by design: its relative child
  // URIs inherit the manifest's own token at the gateway and 403 (see
  // hls-token-manifests.ts). signAsset must therefore emit the pre-authored
  // `-token.m3u8` TWIN URLs (marker present) or null/'' (legacy, unmarked) —
  // never a raw-key /m/ manifest URL a future consumer could inherit.

  const MASTER_KEY = 'transcoded/content/blob-1/master.m3u8';
  const RUNG_KEY = 'transcoded/content/blob-1/720p/playlist.m3u8';
  const MARKED_RENDITIONS: MediaRendition[] = [
    {
      height: 720,
      width: 1280,
      bitrateKbps: 2500,
      codec: 'avc1',
      playlistKey: RUNG_KEY,
      segmentCount: 3,
      durationSeconds: 18,
      tokenPlaylistKey: 'transcoded/content/blob-1/720p/playlist-token.m3u8',
    },
  ];

  it('token mode + marked renditions: hlsManifestUrl is the master TWIN URL, playlistUrl the rung TWIN URL', async () => {
    const tokenSvc = new MediaTokenService(makeTokenConfig());
    const signer = new MediaUrlSigner(makeThrowingStorage(), tokenSvc);
    const asset = makeAsset({
      thumbnailUrl: null,
      hlsManifestKey: MASTER_KEY,
      renditions: MARKED_RENDITIONS,
    });

    const signed = await signer.signAsset(asset);

    const masterTwinKey = 'transcoded/content/blob-1/master-token.m3u8';
    expect(signed.hlsManifestUrl).toBe(
      'https://cdn.vewport.com/m/' +
        tokenSvc.computeToken(masterTwinKey) +
        '/' +
        masterTwinKey,
    );
    // Never the raw manifest key — that /m/ URL 403s on its children.
    expect(signed.hlsManifestUrl).not.toContain('/' + MASTER_KEY);
    const rungTwinKey = MARKED_RENDITIONS[0]!.tokenPlaylistKey!;
    expect(signed.renditions[0]!.playlistUrl).toBe(
      'https://cdn.vewport.com/m/' +
        tokenSvc.computeToken(rungTwinKey) +
        '/' +
        rungTwinKey,
    );
  });

  it('token mode + UNMARKED renditions (legacy asset): hlsManifestUrl is null and playlistUrl empty', async () => {
    const tokenSvc = new MediaTokenService(makeTokenConfig());
    const signer = new MediaUrlSigner(makeThrowingStorage(), tokenSvc);
    const asset = makeAsset({
      thumbnailUrl: null,
      hlsManifestKey: MASTER_KEY,
      renditions: MARKED_RENDITIONS.map((r) => {
        const { tokenPlaylistKey: _dropped, ...rest } = r;
        return rest;
      }),
    });

    const signed = await signer.signAsset(asset);

    expect(signed.hlsManifestUrl).toBeNull();
    expect(signed.renditions[0]!.playlistUrl).toBe('');
    // No MANIFEST may leak out as an /m/ URL (the progressive `url` object is
    // a legitimate /m/ URL — single object, no relative children to 403).
    expect(JSON.stringify(signed)).not.toMatch(/\/m\/[^"]*\.m3u8/);
  });

  it('presign mode signs the RAW manifest + playlist keys exactly as before (byte-identical path)', async () => {
    const { signer, cap } = makeSigner();
    const asset = makeAsset({
      thumbnailUrl: null,
      hlsManifestKey: MASTER_KEY,
      renditions: MARKED_RENDITIONS,
    });

    const signed = await signer.signAsset(asset, 3600);

    expect(cap.presignCalls.map((c) => c.key)).toEqual(
      expect.arrayContaining([MASTER_KEY, RUNG_KEY]),
    );
    expect(signed.hlsManifestUrl).toContain(MASTER_KEY);
    expect(signed.renditions[0]!.playlistUrl).toContain(RUNG_KEY);
  });
});

/**
 * A MediaStorage whose every method throws — token mode never touches the
 * presigner or object store, so the signer must produce the gateway URL
 * purely from the key. Used by the token-mode thumbnail regression test.
 */
function makeThrowingStorage(): MediaStorage {
  const boom = (): never => {
    throw new Error('storage must not be called in token mode');
  };
  return {
    putObject: boom,
    putObjectStream: boom,
    getObject: boom,
    deleteObject: boom,
    getPresignedUrl: boom,
    getPresignedUploadUrl: boom,
    headObject: boom,
    createMultipartUpload: boom,
    getPresignedPartUrl: boom,
    completeMultipartUpload: boom,
    abortMultipartUpload: boom,
  } as unknown as MediaStorage;
}

describe('MediaUrlSigner — keyBelongsToAsset (anti-SSRF guard)', () => {
  /**
   * THIS IS THE SINGLE HIGHEST-VALUE TEST IN PHASE 7. The HLS variant
   * playlist endpoint takes `?key=` from the URL. Without this guard,
   * any authenticated user could read any bucket key in any tenant by
   * crafting their own `?key=raw/<other-org>/...`. The guard must
   * reject every shape of foreign key.
   */

  it('rejects an empty key', () => {
    const { signer } = makeSigner();
    const asset = makeAsset({
      hlsManifestKey: 'hls/org-1/asset-x/master.m3u8',
      renditions: [
        { width: 1280, height: 720, bitrateKbps: 1500, codec: 'h264', playlistKey: 'hls/org-1/asset-x/720p/playlist.m3u8', segmentCount: 1, durationSeconds: 6 } satisfies MediaRendition,
      ],
    });
    expect(signer.keyBelongsToAsset('', asset)).toBe(false);
  });

  it('rejects a path-traversal key with `..`', () => {
    const { signer } = makeSigner();
    const asset = makeAsset({
      hlsManifestKey: 'hls/org-1/asset-x/master.m3u8',
      renditions: [],
    });
    expect(signer.keyBelongsToAsset('hls/org-1/asset-x/../../../etc/passwd', asset)).toBe(false);
    expect(signer.keyBelongsToAsset('../escape.ts', asset)).toBe(false);
  });

  it('rejects an absolute key starting with `/`', () => {
    const { signer } = makeSigner();
    const asset = makeAsset({
      hlsManifestKey: 'hls/org-1/asset-x/master.m3u8',
      renditions: [],
    });
    expect(signer.keyBelongsToAsset('/etc/passwd', asset)).toBe(false);
  });

  it('rejects a key with an extension outside the HLS allow-list (.m3u8/.ts/.mp4/.m4s/.key)', () => {
    const { signer } = makeSigner();
    const asset = makeAsset({
      hlsManifestKey: 'hls/org-1/asset-x/master.m3u8',
      renditions: [],
    });
    expect(signer.keyBelongsToAsset('hls/org-1/asset-x/secret.txt', asset)).toBe(false);
    expect(signer.keyBelongsToAsset('hls/org-1/asset-x/leaked.json', asset)).toBe(false);
  });

  it('rejects a cross-asset key — the SSRF case we exist to block', () => {
    const { signer } = makeSigner();
    const ownAsset = makeAsset({
      hlsManifestKey: 'hls/org-1/asset-mine/master.m3u8',
      renditions: [
        { width: 1280, height: 720, bitrateKbps: 1500, codec: 'h264', playlistKey: 'hls/org-1/asset-mine/720p/playlist.m3u8', segmentCount: 1, durationSeconds: 6 } satisfies MediaRendition,
      ],
    });

    // Foreign org — the classic tenant-bypass attempt.
    expect(
      signer.keyBelongsToAsset('hls/org-2/asset-theirs/720p/seg-001.ts', ownAsset),
    ).toBe(false);

    // Same org, different asset — also blocked, per per-client ownership.
    expect(
      signer.keyBelongsToAsset('hls/org-1/asset-someone-elses/720p/seg-001.ts', ownAsset),
    ).toBe(false);

    // A raw-bucket key (the unprocessed source) — never expected via HLS path.
    expect(
      signer.keyBelongsToAsset('raw/org-1/asset-mine/original.mp4', ownAsset),
    ).toBe(false);
  });

  it('accepts a key inside the master manifest directory with a valid extension', () => {
    const { signer } = makeSigner();
    const asset = makeAsset({
      hlsManifestKey: 'hls/org-1/asset-mine/master.m3u8',
      renditions: [],
    });
    expect(signer.keyBelongsToAsset('hls/org-1/asset-mine/720p/playlist.m3u8', asset)).toBe(true);
    expect(signer.keyBelongsToAsset('hls/org-1/asset-mine/720p/seg-001.ts', asset)).toBe(true);
    expect(signer.keyBelongsToAsset('hls/org-1/asset-mine/init.mp4', asset)).toBe(true);
    expect(signer.keyBelongsToAsset('hls/org-1/asset-mine/segment.m4s', asset)).toBe(true);
    expect(signer.keyBelongsToAsset('hls/org-1/asset-mine/cipher.key', asset)).toBe(true);
  });

  it('accepts a key inside any rendition playlist directory', () => {
    const { signer } = makeSigner();
    const asset = makeAsset({
      // No master path — only renditions. Real-world this only happens
      // for assets authored before the master writer landed, but the
      // guard must still accept their rendition paths.
      hlsManifestKey: null,
      renditions: [
        { width: 1280, height: 720, bitrateKbps: 1500, codec: 'h264', playlistKey: 'hls/org-1/asset-mine/720p/playlist.m3u8', segmentCount: 1, durationSeconds: 6 } satisfies MediaRendition,
        { width: 1920, height: 1080, bitrateKbps: 4500, codec: 'h264', playlistKey: 'hls/org-1/asset-mine/1080p/playlist.m3u8', segmentCount: 1, durationSeconds: 6 } satisfies MediaRendition,
      ],
    });
    expect(signer.keyBelongsToAsset('hls/org-1/asset-mine/720p/seg-002.ts', asset)).toBe(true);
    expect(signer.keyBelongsToAsset('hls/org-1/asset-mine/1080p/seg-009.ts', asset)).toBe(true);
  });
});

describe('MediaUrlSigner — rewriteMasterManifest', () => {
  it('replaces variant URIs with the builder output and preserves comments/blanks/absolute URLs', async () => {
    const masterText = [
      '#EXTM3U',
      '#EXT-X-VERSION:6',
      '',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720',
      '720p/playlist.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1920x1080',
      '1080p/playlist.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=3840x2160',
      'https://external.cdn.test/external/playlist.m3u8',
      '',
    ].join('\n');
    const { signer } = makeSigner({
      objectBytes: { 'hls/org-1/asset-x/master.m3u8': masterText },
    });

    const captured: string[] = [];
    const rewritten = await signer.rewriteMasterManifest(
      'hls/org-1/asset-x/master.m3u8',
      (variantKey) => {
        captured.push(variantKey);
        return 'playlist?key=' + encodeURIComponent(variantKey);
      },
    );

    // The two relative variants got rewritten — the absolute URL was passed through.
    expect(captured).toEqual([
      'hls/org-1/asset-x/720p/playlist.m3u8',
      'hls/org-1/asset-x/1080p/playlist.m3u8',
    ]);
    expect(rewritten).toContain(
      'playlist?key=' + encodeURIComponent('hls/org-1/asset-x/720p/playlist.m3u8'),
    );
    expect(rewritten).toContain(
      'playlist?key=' + encodeURIComponent('hls/org-1/asset-x/1080p/playlist.m3u8'),
    );
    expect(rewritten).toContain('https://external.cdn.test/external/playlist.m3u8');
    expect(rewritten).toContain('#EXTM3U');
    expect(rewritten).toContain('#EXT-X-VERSION:6');
  });
});

describe('MediaUrlSigner — rewriteVariantPlaylist', () => {
  it('signs every segment URI in place and preserves tag lines', async () => {
    const variantKey = 'hls/org-1/asset-x/720p/playlist.m3u8';
    const variantText = [
      '#EXTM3U',
      '#EXT-X-VERSION:6',
      '#EXT-X-TARGETDURATION:6',
      '#EXTINF:6.000,',
      'seg-001.ts',
      '#EXTINF:6.000,',
      'seg-002.ts',
      '#EXT-X-ENDLIST',
      '',
    ].join('\n');
    const { signer, cap } = makeSigner({
      objectBytes: { [variantKey]: variantText },
    });

    const rewritten = await signer.rewriteVariantPlaylist(variantKey, 1800);

    // Segments resolved against the variant's directory and signed.
    const signedKeys = cap.presignCalls.map((c) => c.key).sort();
    expect(signedKeys).toEqual([
      'hls/org-1/asset-x/720p/seg-001.ts',
      'hls/org-1/asset-x/720p/seg-002.ts',
    ]);
    expect(cap.presignCalls[0].ttlSeconds).toBe(1800);

    // Comments survive, segment lines are replaced by signed URLs.
    expect(rewritten).toContain('#EXTM3U');
    expect(rewritten).toContain('#EXT-X-TARGETDURATION:6');
    expect(rewritten).toContain('#EXT-X-ENDLIST');
    expect(rewritten).not.toContain('\nseg-001.ts');
    expect(rewritten).toContain('https://s3.test/hls/org-1/asset-x/720p/seg-001.ts');
  });

  it('signs the URI inside EXT-X-MAP / EXT-X-KEY attribute tags', async () => {
    const variantKey = 'hls/org-1/asset-x/1080p/playlist.m3u8';
    const variantText = [
      '#EXTM3U',
      '#EXT-X-MAP:URI="init.mp4"',
      '#EXT-X-KEY:METHOD=AES-128,URI="cipher.key",IV=0xabc',
      '#EXTINF:6.000,',
      'seg.ts',
      '',
    ].join('\n');
    const { signer, cap } = makeSigner({
      objectBytes: { [variantKey]: variantText },
    });

    const rewritten = await signer.rewriteVariantPlaylist(variantKey);

    expect(rewritten).toMatch(/#EXT-X-MAP:URI="https:\/\/s3\.test\/hls\/org-1\/asset-x\/1080p\/init\.mp4/);
    expect(rewritten).toMatch(/#EXT-X-KEY:METHOD=AES-128,URI="https:\/\/s3\.test\/hls\/org-1\/asset-x\/1080p\/cipher\.key/);
    const signedKeys = cap.presignCalls.map((c) => c.key).sort();
    expect(signedKeys).toContain('hls/org-1/asset-x/1080p/init.mp4');
    expect(signedKeys).toContain('hls/org-1/asset-x/1080p/cipher.key');
    expect(signedKeys).toContain('hls/org-1/asset-x/1080p/seg.ts');
  });

  it('passes absolute http(s) segment URIs through without re-signing', async () => {
    const variantKey = 'hls/org-1/asset-x/720p/playlist.m3u8';
    const variantText = [
      '#EXTM3U',
      '#EXTINF:6.000,',
      'https://external.cdn.test/seg-foreign.ts',
      '#EXTINF:6.000,',
      'seg-own.ts',
      '',
    ].join('\n');
    const { signer, cap } = makeSigner({
      objectBytes: { [variantKey]: variantText },
    });

    const rewritten = await signer.rewriteVariantPlaylist(variantKey);

    // The foreign URL is preserved verbatim — only the own segment was signed.
    expect(rewritten).toContain('https://external.cdn.test/seg-foreign.ts');
    expect(cap.presignCalls).toHaveLength(1);
    expect(cap.presignCalls[0].key).toBe('hls/org-1/asset-x/720p/seg-own.ts');
  });
});

// ───────────────────────────────────────────────────────────────────
// Low-res preview program — signMainAndThumbnail signs variants too
// ───────────────────────────────────────────────────────────────────

describe('MediaUrlSigner — signMainAndThumbnail (signed-URL refresh)', () => {
  it('includes SIGNED optimizedVariants so the 1h refresh no longer loses the preview tiers', async () => {
    const { signer, cap } = makeSigner();
    const asset = makeAsset({
      mediaType: MediaType.IMAGE,
      mimeType: 'image/jpeg',
      thumbnailUrl: null,
      optimizedVariants: {
        webp: { 480: 'optimized/a/480w.webp' },
        avif: { 480: 'optimized/a/480w.avif' },
      },
    });

    const result = await signer.signMainAndThumbnail(asset);

    expect(result.optimizedVariants?.webp?.[480]).toBe(
      'https://s3.test/optimized/a/480w.webp?X-Amz-Signature=stub&X-Amz-Expires=' +
        DEFAULT_MEDIA_SIGN_TTL_SECONDS,
    );
    expect(result.optimizedVariants?.avif?.[480]).toBe(
      'https://s3.test/optimized/a/480w.avif?X-Amz-Signature=stub&X-Amz-Expires=' +
        DEFAULT_MEDIA_SIGN_TTL_SECONDS,
    );
    // Main + both variants were presigned through the storage adapter.
    const presignedKeys = cap.presignCalls.map((c) => c.key);
    expect(presignedKeys).toContain('optimized/a/480w.webp');
    expect(presignedKeys).toContain('optimized/a/480w.avif');
  });

  it('returns undefined optimizedVariants for an asset without a manifest', async () => {
    const { signer } = makeSigner();
    const asset = makeAsset({ thumbnailUrl: null, optimizedVariants: null });

    const result = await signer.signMainAndThumbnail(asset);

    expect(result.optimizedVariants).toBeUndefined();
  });
});
