import { EventEmitter } from 'node:events';
import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { envSchema } from '../../../config/app.config';
import { MediaUploadHttpService } from '../services/media-upload-http.service';
import { grantAdoptionFixture, adoptionPrincipal as actor, adoptionGrantId as id } from './media-upload-grant-adoption.fixture';

function fixture(http: boolean, video: boolean, mimeType = 'video/mp4') {
  const settings: Record<string, unknown> = { UPLOAD_HTTP_ENABLED: http,
    UPLOAD_HTTP_VIDEO_ENABLED: video, UPLOAD_HTTP_MAX_FILE_BYTES: 52_428_800,
    UPLOAD_HTTP_LOCAL_CONCURRENCY: 2, UPLOAD_HTTP_LEASE_MS: 120_000,
    UPLOAD_TRANSPORT_METADATA_BYTES: 16_384 };
  const config = { get: (key: string) => settings[key] };
  const duplicate = Object.assign(new EventEmitter(), { disconnect: jest.fn(), eval: jest.fn(async () => 1) });
  const redis = Object.assign(new EventEmitter(), { status: 'ready', duplicate: () => duplicate });
  const snapshot = { mimeType, expectedBytes: 128 };
  const grants = { read: jest.fn(async () => snapshot), cancel: jest.fn(async () => ({ ...snapshot,
    cancellationRequestedAt: '2026-11-04T00:00:00Z', progress: { phase: 'cancellation-requested' } })) };
  const transport = { createForGrant: jest.fn(async () => snapshot), cancelForGrant: jest.fn(async () => snapshot) };
  const service = new MediaUploadHttpService(config as never, grants as never, transport as never, redis as never);
  return { service, transport, duplicate };
}

describe('separately enabled controlled MP4 profile', () => {
  it.each([[false, false], [false, true], [true, false], [true, true]])(
    'advertises MP4 only with HTTP=%s and video=%s', (http, video) => {
      const f = fixture(http, video);
      expect(f.service.capabilities().enabled).toBe(http);
      expect(f.service.capabilities().mimeTypes.includes('video/mp4')).toBe(http && video);
      expect(f.service.capabilities().mimeTypes).toContain('image/png');
      f.service.onApplicationShutdown();
    },
  );
  it('denies a prepared MP4 before Redis/provider admission when video is off', async () => {
    const f = fixture(true, false);
    await expect(f.service.start(actor, id)).rejects.toBeInstanceOf(BadRequestException);
    expect(f.duplicate.eval).not.toHaveBeenCalled(); expect(f.transport.createForGrant).not.toHaveBeenCalled();
    f.service.onApplicationShutdown();
  });
  it('the video flag cannot enable a disabled HTTP transport', async () => {
    const f = fixture(false, true);
    await expect(f.service.start(actor, id)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(f.transport.createForGrant).not.toHaveBeenCalled(); f.service.onApplicationShutdown();
  });
  it('retains admitted retirement after video is disabled for an existing MP4', async () => {
    const f = fixture(true, false);
    await expect(f.service.cancel(actor, id)).resolves.toMatchObject({ mimeType: 'video/mp4' });
    expect(f.transport.cancelForGrant).toHaveBeenCalledTimes(1);
    expect(f.transport.createForGrant).not.toHaveBeenCalled(); f.service.onApplicationShutdown();
  });
  it.each([['video/mp4', true], ['image/png', false]] as const)('admits %s through existing capacity ownership', async (mime, video) => {
    const f = fixture(true, video, mime);
    await expect(f.service.start(actor, id)).resolves.toMatchObject({ mimeType: mime });
    expect(f.transport.createForGrant).toHaveBeenCalledTimes(1); f.service.onApplicationShutdown();
  });
  it('does not broaden to other video containers', async () => {
    const f = fixture(true, true, 'video/webm');
    await expect(f.service.start(actor, id)).rejects.toBeInstanceOf(BadRequestException);
    expect(f.transport.createForGrant).not.toHaveBeenCalled(); f.service.onApplicationShutdown();
  });
  it.each([[true, false, false], [false, true, false], [true, true, true]])(
    'reports durable grant permission with HTTP=%s video=%s', async (http, video, expected) => {
      const rig = grantAdoptionFixture({ copyObjectVerified: jest.fn(), verifyObjectDigest: jest.fn(), headObject: jest.fn() }, 128, 'a'.repeat(64), { enabled: http, video });
      rig.row.mimeType = 'video/mp4'; rig.row.filename = 'clip.mp4';
      expect((await rig.grants.read(actor, { id })).canUpload).toBe(expected);
    },
  );
  it('defaults video off and rejects an invalid switch value', () => {
    expect(envSchema.shape.UPLOAD_HTTP_VIDEO_ENABLED.parse(undefined)).toBe(false);
    expect(envSchema.shape.UPLOAD_HTTP_VIDEO_ENABLED.parse('true')).toBe(true);
    expect(envSchema.shape.UPLOAD_HTTP_VIDEO_ENABLED.safeParse('yes').success).toBe(false);
  });
});
