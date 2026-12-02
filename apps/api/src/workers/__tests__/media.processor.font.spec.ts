import 'reflect-metadata';
import { MediaAssetStatus } from '@vewport/shared-types';
import { MediaProcessor } from '../media.processor';
import { MediaTokenService } from '../../modules/media/services/media-token.service';
import type { MediaAsset } from '../../modules/media/entities/media-asset.entity';
import type { MediaStorage } from '../storage/media-storage.interface';
import type { MediaJobData } from '../media.constants';

const WOFF2 = Buffer.concat([Buffer.from('wOF2', 'latin1'), Buffer.alloc(32, 0)]);
const NOT_A_FONT = Buffer.from('definitely not a font container', 'utf8');

function makeAsset(): MediaAsset {
  return {
    id: 'font-asset-1',
    organizationId: 'org-1',
    mimeType: 'font/woff2',
    storageKey: 'org/org-1/media/font-asset-1.woff2',
    contentId: null,
    status: MediaAssetStatus.PROCESSING,
    transcodeStatus: 'pending',
  } as unknown as MediaAsset;
}

interface Harness {
  proc: MediaProcessor;
  updates: Array<Partial<MediaAsset>>;
}

function buildProc(asset: MediaAsset, bytes: Buffer): Harness {
  const updates: Array<Partial<MediaAsset>> = [];
  const mediaRepo = {
    async findOne(): Promise<MediaAsset> {
      return asset;
    },
    async update(_where: unknown, patch: Partial<MediaAsset>): Promise<void> {
      updates.push(patch);
      Object.assign(asset, patch);
    },
  };
  const storage = {
    async getObject(): Promise<Buffer> {
      return bytes;
    },
  } as unknown as MediaStorage;
  const redis = { publish: async (): Promise<number> => 1 };
  const config = { get: (): unknown => undefined };

  const proc = new (MediaProcessor as unknown as new (
    r: unknown,
    c: unknown,
    s: MediaStorage,
    redis: unknown,
    t: MediaTokenService,
    cfg: unknown,
  ) => MediaProcessor)(
    mediaRepo,
    {} as never, // mediaContentRepo — unused on the no-blob font path
    storage,
    redis,
    MediaTokenService.disabled(),
    config,
  );
  return { proc, updates };
}

function job(asset: MediaAsset): MediaJobData {
  return {
    mediaId: asset.id,
    organizationId: asset.organizationId,
    mimeType: asset.mimeType,
    storageKey: asset.storageKey ?? '',
  };
}

describe('MediaProcessor — FONT arm (ADR 179)', () => {
  it('validates a woff2 container and marks READY with NO thumbnail', async () => {
    const asset = makeAsset();
    const { proc, updates } = buildProc(asset, WOFF2);

    const result = await proc.process({
      data: job(asset),
      id: 'j1',
    } as Parameters<MediaProcessor['process']>[0]);

    expect(result.status).toBe(MediaAssetStatus.READY);
    expect(asset.status).toBe(MediaAssetStatus.READY);
    expect(asset.transcodeStatus).toBe('skipped');
    // No thumbnail is ever authored for a font.
    expect(updates.every((p) => p.thumbnailUrl === undefined)).toBe(true);
  });

  it('marks a non-font payload FAILED (never lands READY)', async () => {
    const asset = makeAsset();
    const { proc } = buildProc(asset, NOT_A_FONT);

    const result = await proc.process({
      data: job(asset),
      id: 'j2',
    } as Parameters<MediaProcessor['process']>[0]);

    expect(result.status).toBe(MediaAssetStatus.FAILED);
    expect(asset.status).toBe(MediaAssetStatus.FAILED);
  });
});
