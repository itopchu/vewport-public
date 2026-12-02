import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { Repository } from 'typeorm';
import { MediaAssetStatus, MediaType } from '@vewport/shared-types';
import { MediaService } from '../media.service';
import type { CdnPurgeService } from '../cdn-purge.service';
import type { MediaAsset } from '../entities/media-asset.entity';
import type { CreateEmbedDto } from '../dto/create-embed.dto';
import type { OrganizationsService } from '../../organizations/organizations.service';
import type { MediaJobData } from '../../../workers/media.constants';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';
import {
  fakeMediaContentRepo,
  fakeMediaFolderRepo,
  fakeSecretCipher,
  fakeStreamConnectionRepo,
} from './stream-test-helpers';

/**
 * `MediaService.createEmbed` — external embed (YouTube / Vimeo / generic)
 * asset creation. Same hand-rolled mock style as the other media service
 * specs (no DB boot, no Nest TestingModule). We capture the saved entity
 * and every queue add so we can assert:
 *
 *   1. an embed asset is shaped correctly (EMBED type, externalUrl,
 *      embedProvider, NULL storageKey/checksum, fileSize 0, READY status),
 *   2. a non-http URL is rejected with 400 and nothing is persisted,
 *   3. NO media-worker job is enqueued (embeds have no object to process).
 */

interface RepoCapture {
  saved: MediaAsset[];
}

interface QueueCapture {
  added: Array<{ name: string; data: MediaJobData }>;
}

function makeService(): {
  service: MediaService;
  repoCap: RepoCapture;
  queueCap: QueueCapture;
} {
  const repoCap: RepoCapture = { saved: [] };
  const queueCap: QueueCapture = { added: [] };

  const repo: Partial<Repository<MediaAsset>> = {
    // `create` merges its argument into a partial entity — mirror TypeORM by
    // returning the input verbatim.
    create: ((entity: Partial<MediaAsset>): MediaAsset =>
      entity as MediaAsset) as unknown as Repository<MediaAsset>['create'],
    save: (async (entity: MediaAsset): Promise<MediaAsset> => {
      const persisted = {
        ...entity,
        createdAt: new Date('2026-06-01T12:00:00.000Z'),
        updatedAt: new Date('2026-06-01T12:00:00.000Z'),
      } as MediaAsset;
      repoCap.saved.push(persisted);
      return persisted;
    }) as unknown as Repository<MediaAsset>['save'],
  };

  const storage: Partial<MediaStorage> = {
    async putObject() {
      throw new Error('storage should not be touched for embeds');
    },
  };

  const queue: Partial<Queue<MediaJobData>> = {
    add: (async (name: string, data: MediaJobData): Promise<unknown> => {
      queueCap.added.push({ name, data });
      return { id: 'job-' + String(queueCap.added.length) };
    }) as unknown as Queue<MediaJobData>['add'],
  };

  // No quota / plan lookup on the embed path — an embed costs no storage.
  const organizations: Partial<OrganizationsService> = {
    async findById(): Promise<never> {
      throw new Error('OrganizationsService.findById should not be called for embeds');
    },
  };

  const cdnPurge: Pick<CdnPurgeService, 'purge' | 'providerName'> = {
    providerName: 'none',
    async purge(): Promise<void> {
      return;
    },
  };

  const service = new MediaService(
    repo as Repository<MediaAsset>,
    fakeStreamConnectionRepo(),
    queue as Queue<MediaJobData>,
    queue as unknown as never, // officeQueue — not exercised on the embed path
    storage as MediaStorage,
    organizations as OrganizationsService,
    cdnPurge as CdnPurgeService,
    fakeSecretCipher(),
    // Storage usage is not exercised by embed creation.
    ({ breakdown: async () => ({ media: 0, designs: 0, compositions: 0, playlists: 0, videoWalls: 0, recordings: 0 }), usedBytes: async () => 0 }) as never,
    fakeMediaContentRepo(),
    fakeMediaFolderRepo(),
    undefined as never, // ConfigService is not exercised by this fixture.
  );

  return { service, repoCap, queueCap };
}

describe('MediaService — createEmbed', () => {
  it('creates a READY embed asset with no bucket object and no worker job (YouTube → youtube provider)', async () => {
    const { service, repoCap, queueCap } = makeService();
    const dto: CreateEmbedDto = {
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    };

    const asset = await service.createEmbed('org-1', 'user-1', dto);

    expect(asset.mediaType).toBe(MediaType.EMBED);
    expect(asset.externalUrl).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(asset.embedProvider).toBe('youtube');
    expect(asset.storageKey).toBeNull();
    expect(asset.checksumSha256).toBeNull();
    expect(asset.fileSize).toBe(0);
    expect(asset.mimeType).toBe('text/html');
    expect(asset.status).toBe(MediaAssetStatus.READY);
    expect(asset.organizationId).toBe('org-1');
    expect(asset.uploadedByUserId).toBe('user-1');
    // The library card reads `url`; surface the external URL.
    expect(asset.url).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');

    // Exactly one row persisted.
    expect(repoCap.saved).toHaveLength(1);
    // CRITICAL: an embed has no object — NO media-worker job is enqueued.
    expect(queueCap.added).toHaveLength(0);
  });

  it('detects a Vimeo URL as the vimeo provider', async () => {
    const { service } = makeService();
    const asset = await service.createEmbed('org-1', 'user-1', {
      url: 'https://vimeo.com/123456789',
    });
    expect(asset.embedProvider).toBe('vimeo');
  });

  it('falls back to the generic provider for an arbitrary webpage', async () => {
    const { service } = makeService();
    const asset = await service.createEmbed('org-1', 'user-1', {
      url: 'https://example.com/dashboard',
    });
    expect(asset.embedProvider).toBe('generic');
  });

  it('uses the supplied name when given, else derives one from the URL', async () => {
    const { service } = makeService();
    const named = await service.createEmbed('org-1', 'user-1', {
      url: 'https://example.com/x',
      name: '  Lobby Feed  ',
    });
    expect(named.fileName).toBe('Lobby Feed');

    const derived = await service.createEmbed('org-1', 'user-1', {
      url: 'https://www.youtube.com/watch?v=abc',
    });
    expect(derived.fileName).toBe('youtube.com/watch');
  });

  it('rejects a non-http(s) URL with 400 and persists nothing', async () => {
    const { service, repoCap, queueCap } = makeService();

    await expect(
      service.createEmbed('org-1', 'user-1', {
        url: 'javascript:alert(1)' as unknown as string,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(repoCap.saved).toHaveLength(0);
    expect(queueCap.added).toHaveLength(0);
  });
});
