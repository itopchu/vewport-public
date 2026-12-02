import 'reflect-metadata';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  MediaAssetStatus,
  MediaType,
  SystemRole,
  type MediaRendition,
} from '@vewport/shared-types';
import { MediaController } from '../media.controller';
import { MediaService } from '../media.service';
import { MediaUrlSigner } from '../services/media-url-signer.service';
import type { MediaAsset } from '../entities/media-asset.entity';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';
import type { AuthenticatedUser } from '../../auth/types/authenticated-user';

/**
 * Phase 7 — HLS endpoint security tests on MediaController.
 *
 * These are the single highest-value tests in Phase 7. The variant
 * playlist endpoint takes `?key=` from the URL. Without the
 * `keyBelongsToAsset` guard, any authenticated user could read any
 * bucket key in any tenant by crafting `?key=raw/<other-org>/…` —
 * we'd have invented an authenticated S3 proxy.
 *
 * What we pin:
 *
 *   1. Empty `?key=` → 403 (ForbiddenException), VARIANT_KEY_REQUIRED.
 *   2. Foreign-asset `?key=` (the SSRF case) → 403,  VARIANT_KEY_NOT_ALLOWED.
 *   3. Path-traversal `?key=` → 403.
 *   4. Valid `?key=` → rewriteVariantPlaylist is invoked + the response
 *      carries the rewritten manifest with the right Content-Type.
 *   5. Master manifest endpoint rewrites variant URIs to relative
 *      `playlist?key=…` callbacks (no raw S3 URLs leak).
 *   6. Master manifest endpoint rejects assets whose transcode has not
 *      completed (TRANSCODE_NOT_READY).
 *   7. findOne is called with the per-client ownership scope so the
 *      cross-org / cross-client 404 propagates here too.
 */

const ORG_A = '00000000-0000-4000-8000-000000000001';
const USER_ALICE = '00000000-0000-4000-8000-00000000aaaa';
const USER_SUPER = '00000000-0000-4000-8000-00000000aaff';
const ASSET_ID = '11111111-1111-4111-8111-111111111111';

function aliceUser(): AuthenticatedUser {
  return {
    id: USER_ALICE,
    email: 'alice@example.com',
    systemRole: SystemRole.USER,
  } as AuthenticatedUser;
}

function superAdminUser(): AuthenticatedUser {
  return {
    id: USER_SUPER,
    email: 'super@example.com',
    systemRole: SystemRole.SUPER_ADMIN,
  } as AuthenticatedUser;
}

function makeAsset(overrides: Partial<MediaAsset> = {}): MediaAsset {
  const now = new Date('2026-05-27T01:00:00.000Z');
  const base: Partial<MediaAsset> = {
    id: ASSET_ID,
    organizationId: ORG_A,
    fileName: 'hero.mp4',
    originalName: 'hero.mp4',
    mediaType: MediaType.VIDEO,
    mimeType: 'video/mp4',
    fileSize: 10 * 1024 * 1024,
    width: 1920,
    height: 1080,
    duration: 60,
    url: '',
    thumbnailUrl: null,
    storageKey: 'raw/' + ORG_A + '/' + ASSET_ID + '/hero.mp4',
    checksumSha256: 'a'.repeat(64),
    tags: [],
    status: MediaAssetStatus.READY,
    uploadedByUserId: USER_ALICE,
    renditions: [
      {
        width: 1280,
        height: 720,
        bitrateKbps: 1500,
        codec: 'h264',
        playlistKey: 'hls/' + ORG_A + '/' + ASSET_ID + '/720p/playlist.m3u8',
        segmentCount: 1,
        durationSeconds: 6,
      } satisfies MediaRendition,
    ],
    hlsManifestKey: 'hls/' + ORG_A + '/' + ASSET_ID + '/master.m3u8',
    transcodeStatus: 'succeeded',
    optimizedVariants: null,
    createdAt: now,
    updatedAt: now,
  };
  return Object.assign(base, overrides) as MediaAsset;
}

/**
 * Build a MediaController wired against:
 *   - a stub MediaService whose only used method is findOne()
 *   - a real MediaUrlSigner backed by an in-memory MediaStorage so the
 *     rewriteMasterManifest / rewriteVariantPlaylist paths run for real
 *     and we get to assert the on-the-wire output.
 */
function makeController(asset: MediaAsset | null): {
  controller: MediaController;
  storageCap: { getObjectCalls: string[]; presignCalls: string[] };
  serviceCap: { findOneCalls: Array<{ orgId: string; id: string; ownership?: unknown }> };
} {
  const masterText = [
    '#EXTM3U',
    '#EXT-X-VERSION:6',
    '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720',
    '720p/playlist.m3u8',
    '',
  ].join('\n');
  const variantText = [
    '#EXTM3U',
    '#EXT-X-TARGETDURATION:6',
    '#EXTINF:6.000,',
    'seg-001.ts',
    '#EXT-X-ENDLIST',
    '',
  ].join('\n');
  const masterKey = 'hls/' + ORG_A + '/' + ASSET_ID + '/master.m3u8';
  const variantKey = 'hls/' + ORG_A + '/' + ASSET_ID + '/720p/playlist.m3u8';

  const storageCap: { getObjectCalls: string[]; presignCalls: string[] } = {
    getObjectCalls: [],
    presignCalls: [],
  };

  const storage: MediaStorage = {
    async putObject() { throw new Error('not used'); },
    async putObjectStream() { throw new Error('not used'); },
    async getObject(key: string): Promise<Buffer> {
      storageCap.getObjectCalls.push(key);
      if (key === masterKey) return Buffer.from(masterText, 'utf-8');
      if (key === variantKey) return Buffer.from(variantText, 'utf-8');
      throw new Error('getObject: unknown key ' + key);
    },
    async deleteObject() { throw new Error('not used'); },
    async getPresignedUrl(key: string): Promise<string> {
      storageCap.presignCalls.push(key);
      return 'https://signed.test/' + key + '?X-Amz-Signature=stub';
    },
    async getPresignedUploadUrl() { throw new Error('not used'); },
    async headObject() { throw new Error('not used'); },
    async createMultipartUpload() { throw new Error('not used'); },
    async getPresignedPartUrl() { throw new Error('not used'); },
    async completeMultipartUpload() { throw new Error('not used'); },
    async abortMultipartUpload() { throw new Error('not used'); },
  };

  const signer = new MediaUrlSigner(storage);

  const serviceCap: {
    findOneCalls: Array<{ orgId: string; id: string; ownership?: unknown }>;
  } = { findOneCalls: [] };
  const mediaService: Partial<MediaService> = {
    async findOne(orgId: string, id: string, ownership?: unknown): Promise<MediaAsset> {
      serviceCap.findOneCalls.push({ orgId, id, ownership });
      if (!asset) throw new NotFoundException('Media asset ' + id + ' not found in this organization');
      if (orgId !== asset.organizationId) {
        throw new NotFoundException('Media asset ' + id + ' not found in this organization');
      }
      const scope = ownership as { userId: string; isSuperAdmin: boolean } | undefined;
      if (scope && !scope.isSuperAdmin && scope.userId !== asset.uploadedByUserId) {
        throw new NotFoundException('Media asset ' + id + ' not found in this organization');
      }
      return asset;
    },
  };

  const controller = new MediaController(
    mediaService as MediaService,
    signer,
  );

  return { controller, storageCap, serviceCap };
}

function makeResponseSpy(): {
  res: Response;
  spy: { headers: Record<string, string>; body: string | null; statusCode: number | null };
} {
  const spy: { headers: Record<string, string>; body: string | null; statusCode: number | null } = {
    headers: {},
    body: null,
    statusCode: null,
  };
  const res = {
    setHeader: (name: string, value: string) => {
      spy.headers[name] = value;
    },
    send: (body: string) => {
      spy.body = body;
    },
    status: (code: number) => {
      spy.statusCode = code;
      return res;
    },
  } as unknown as Response;
  return { res, spy };
}

describe('MediaController.getVariantPlaylist — anti-SSRF on ?key=', () => {
  it('rejects an empty key with 403 VARIANT_KEY_REQUIRED', async () => {
    const { controller } = makeController(makeAsset());
    const { res } = makeResponseSpy();

    await expect(
      controller.getVariantPlaylist(ORG_A, aliceUser(), ASSET_ID, '', res),
    ).rejects.toMatchObject({
      status: 403,
      response: { message: 'VARIANT_KEY_REQUIRED' },
    });
  });

  it('rejects a cross-asset key with 403 VARIANT_KEY_NOT_ALLOWED — THIS IS THE SSRF GUARD', async () => {
    const { controller, storageCap } = makeController(makeAsset());
    const { res } = makeResponseSpy();

    // Attacker is logged in, owns ASSET_ID, but crafts ?key= pointing at
    // a totally different asset (different org, even). The guard MUST
    // refuse before any storage.getObject call lands.
    const foreignKey = 'hls/00000000-0000-4000-8000-000000000002/some-other-asset/720p/seg.ts';

    await expect(
      controller.getVariantPlaylist(ORG_A, aliceUser(), ASSET_ID, foreignKey, res),
    ).rejects.toMatchObject({
      status: 403,
      response: { message: 'VARIANT_KEY_NOT_ALLOWED' },
    });
    expect(storageCap.getObjectCalls).toHaveLength(0);
  });

  it('rejects a path-traversal key with 403', async () => {
    const { controller, storageCap } = makeController(makeAsset());
    const { res } = makeResponseSpy();

    const traversalKey =
      'hls/' + ORG_A + '/' + ASSET_ID + '/../../../etc/passwd';

    await expect(
      controller.getVariantPlaylist(ORG_A, aliceUser(), ASSET_ID, traversalKey, res),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(storageCap.getObjectCalls).toHaveLength(0);
  });

  it('rejects an absolute key starting with / with 403', async () => {
    const { controller, storageCap } = makeController(makeAsset());
    const { res } = makeResponseSpy();

    await expect(
      controller.getVariantPlaylist(ORG_A, aliceUser(), ASSET_ID, '/etc/passwd', res),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(storageCap.getObjectCalls).toHaveLength(0);
  });

  it('rejects a key with an extension outside the HLS allow-list with 403', async () => {
    const { controller } = makeController(makeAsset());
    const { res } = makeResponseSpy();

    // Same directory as a legitimate rendition, but wrong extension —
    // would let a logged-in user fetch arbitrary file types inside the
    // HLS prefix if not gated.
    const wrongExt = 'hls/' + ORG_A + '/' + ASSET_ID + '/720p/secrets.txt';

    await expect(
      controller.getVariantPlaylist(ORG_A, aliceUser(), ASSET_ID, wrongExt, res),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('accepts a valid key and serves a rewritten playlist with signed segment URLs', async () => {
    const { controller, storageCap } = makeController(makeAsset());
    const { res, spy } = makeResponseSpy();

    const validKey = 'hls/' + ORG_A + '/' + ASSET_ID + '/720p/playlist.m3u8';
    await controller.getVariantPlaylist(ORG_A, aliceUser(), ASSET_ID, validKey, res);

    expect(spy.headers['Content-Type']).toBe('application/vnd.apple.mpegurl');
    expect(spy.headers['Cache-Control']).toBe('no-store');
    // Segment was signed via storage.getPresignedUrl …
    expect(storageCap.presignCalls).toContain(
      'hls/' + ORG_A + '/' + ASSET_ID + '/720p/seg-001.ts',
    );
    // … and the rewritten body carries the signed URL, no raw seg-001.ts.
    expect(spy.body).toContain('https://signed.test/hls/');
    expect(spy.body).not.toMatch(/(^|\n)seg-001\.ts/);
  });

  it('propagates a cross-client 404 from MediaService.findOne (Bob asking for Alice\'s asset)', async () => {
    // Same org, but Bob is the caller — the asset belongs to Alice.
    const { controller } = makeController(makeAsset({ uploadedByUserId: USER_ALICE }));
    const { res } = makeResponseSpy();
    const bob: AuthenticatedUser = {
      id: '00000000-0000-4000-8000-00000000bbbb',
      email: 'bob@example.com',
      systemRole: SystemRole.USER,
    } as AuthenticatedUser;

    await expect(
      controller.getVariantPlaylist(ORG_A, bob, ASSET_ID, 'hls/' + ORG_A + '/' + ASSET_ID + '/720p/playlist.m3u8', res),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('MediaController.getManifest — master playlist rewrite', () => {
  it('rewrites variant URIs to relative `playlist?key=…` callbacks (no raw S3 URL leaks)', async () => {
    const { controller, serviceCap, storageCap } = makeController(makeAsset());
    const { res, spy } = makeResponseSpy();

    await controller.getManifest(ORG_A, aliceUser(), ASSET_ID, res);

    expect(spy.headers['Content-Type']).toBe('application/vnd.apple.mpegurl');
    expect(spy.body).not.toBeNull();
    // The variant URI inside the master must point at our API, not S3.
    expect(spy.body).toContain('playlist?key=');
    expect(spy.body).not.toContain('https://signed.test/');
    // findOne was called with the per-client ownership scope.
    expect(serviceCap.findOneCalls).toHaveLength(1);
    expect(serviceCap.findOneCalls[0].ownership).toMatchObject({
      userId: USER_ALICE,
      isSuperAdmin: false,
    });
    // We read the master from storage; we did NOT presign anything (the
    // variants will presign on the next hop).
    expect(storageCap.presignCalls).toHaveLength(0);
  });

  it('rejects assets whose transcode is not succeeded with TRANSCODE_NOT_READY (409)', async () => {
    const { controller } = makeController(
      makeAsset({ transcodeStatus: 'processing', hlsManifestKey: null }),
    );
    const { res } = makeResponseSpy();

    await expect(
      controller.getManifest(ORG_A, aliceUser(), ASSET_ID, res),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('threads the SUPER_ADMIN scope into findOne so the uploader filter is bypassed', async () => {
    const { controller, serviceCap } = makeController(
      makeAsset({ uploadedByUserId: USER_ALICE }),
    );
    const { res } = makeResponseSpy();

    await controller.getManifest(ORG_A, superAdminUser(), ASSET_ID, res);

    expect(serviceCap.findOneCalls[0].ownership).toMatchObject({
      isSuperAdmin: true,
    });
  });
});
