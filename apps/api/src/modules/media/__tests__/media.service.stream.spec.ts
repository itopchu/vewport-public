import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import type { Queue } from 'bullmq';
import type { Repository } from 'typeorm';
import {
  MediaAssetStatus,
  MediaType,
  StreamAuthType,
  StreamProtocol,
} from '@vewport/shared-types';
import { MediaService } from '../media.service';
import type { CdnPurgeService } from '../cdn-purge.service';
import type { MediaAsset } from '../entities/media-asset.entity';
import type { StreamConnection } from '../entities/stream-connection.entity';
import { CreateStreamDto } from '../dto/create-stream.dto';
import { StreamConnectionResponseDto } from '../dto/stream-connection-response.dto';
import type { OrganizationsService } from '../../organizations/organizations.service';
import type { MediaJobData } from '../../../workers/media.constants';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';
import {
  fakeMediaContentRepo,
  fakeMediaFolderRepo,
  fakeSecretCipher,
} from './stream-test-helpers';

const ENC_KEY = 'unit-test-stream-secret-key-0123456789abcdef';

interface RepoCapture {
  saved: MediaAsset[];
}
interface ConnCapture {
  saved: StreamConnection[];
}
interface QueueCapture {
  added: Array<{ name: string; data: MediaJobData }>;
}

function makeService(): {
  service: MediaService;
  repoCap: RepoCapture;
  connCap: ConnCapture;
  queueCap: QueueCapture;
} {
  const repoCap: RepoCapture = { saved: [] };
  const connCap: ConnCapture = { saved: [] };
  const queueCap: QueueCapture = { added: [] };

  const repo: Partial<Repository<MediaAsset>> = {
    create: ((input: Partial<MediaAsset>): MediaAsset =>
      input as MediaAsset) as Repository<MediaAsset>['create'],
    save: (async (entity: MediaAsset): Promise<MediaAsset> => {
      repoCap.saved.push(entity);
      return entity;
    }) as unknown as Repository<MediaAsset>['save'],
    async delete() {
      return { affected: 1, raw: [] };
    },
  };

  const streamConnRepo: Partial<Repository<StreamConnection>> = {
    create: ((input: Partial<StreamConnection>): StreamConnection =>
      ({
        createdAt: new Date(),
        updatedAt: new Date(),
        ...input,
      } as StreamConnection)) as Repository<StreamConnection>['create'],
    save: (async (entity: StreamConnection): Promise<StreamConnection> => {
      connCap.saved.push(entity);
      return entity;
    }) as unknown as Repository<StreamConnection>['save'],
    async findOne(): Promise<StreamConnection | null> {
      return connCap.saved[connCap.saved.length - 1] ?? null;
    },
  };

  const storage: Partial<MediaStorage> = {
    async putObject(): Promise<never> {
      throw new Error('storage should not be touched for streams');
    },
  };

  const queue: Partial<Queue<MediaJobData>> = {
    add: (async (name: string, data: MediaJobData): Promise<unknown> => {
      queueCap.added.push({ name, data });
      return { id: 'job' };
    }) as unknown as Queue<MediaJobData>['add'],
  };

  const organizations: Partial<OrganizationsService> = {
    async findById(): Promise<never> {
      throw new Error('OrganizationsService.findById should not be called for streams');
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
    streamConnRepo as Repository<StreamConnection>,
    queue as Queue<MediaJobData>,
    queue as unknown as never, // officeQueue — not exercised on the stream path
    storage as MediaStorage,
    organizations as OrganizationsService,
    cdnPurge as CdnPurgeService,
    fakeSecretCipher(ENC_KEY),
    // Storage usage is not exercised by stream creation.
    ({ breakdown: async () => ({ media: 0, designs: 0, compositions: 0, playlists: 0, videoWalls: 0, recordings: 0 }), usedBytes: async () => 0 }) as never,
    fakeMediaContentRepo(),
    fakeMediaFolderRepo(),
    undefined as never, // ConfigService is not exercised by this fixture.
  );

  return { service, repoCap, connCap, queueCap };
}

describe('MediaService.createStream', () => {
  it('creates a READY HLS stream asset with no bucket object and no worker job', async () => {
    const { service, repoCap, queueCap, connCap } = makeService();
    const dto: CreateStreamDto = {
      url: 'https://cdn.example.com/live/stream.m3u8',
      protocol: StreamProtocol.HLS,
    };
    const { asset, connection } = await service.createStream('org-1', 'user-1', dto);

    expect(asset.mediaType).toBe(MediaType.STREAM);
    expect(asset.status).toBe(MediaAssetStatus.READY);
    expect(asset.streamProtocol).toBe(StreamProtocol.HLS);
    expect(asset.externalUrl).toBe(dto.url);
    expect(asset.storageKey).toBeNull();
    expect(asset.checksumSha256).toBeNull();
    expect(asset.fileSize).toBe(0);
    // No worker job for an external stream.
    expect(queueCap.added).toHaveLength(0);
    // No connection for a public (none-auth, no-secret) stream.
    expect(connection).toBeNull();
    expect(connCap.saved).toHaveLength(0);
    expect(repoCap.saved).toHaveLength(1);
  });

  it('encrypts the secret at rest: secret_ciphertext !== plaintext and round-trips', async () => {
    const { service, connCap } = makeService();
    const SECRET = 'my-bearer-token-shhh';
    const dto: CreateStreamDto = {
      url: 'https://cdn.example.com/live/s.m3u8',
      protocol: StreamProtocol.HLS,
      authType: StreamAuthType.BEARER,
      secret: SECRET,
    };
    const { connection } = await service.createStream('org-1', 'user-1', dto);
    expect(connection).not.toBeNull();
    // The stored ciphertext is NOT the plaintext.
    expect(connection?.secretCiphertext).toBeTruthy();
    expect(connection?.secretCiphertext).not.toContain(SECRET);
    // The masked hint is the last 4 chars only.
    expect(connection?.secretHint).toBe('shhh');
    // The cipher round-trips the stored ciphertext back to the plaintext.
    const cipher = fakeSecretCipher(ENC_KEY);
    expect(cipher.decrypt(connection!.secretCiphertext as string)).toBe(SECRET);
    expect(connCap.saved).toHaveLength(1);
  });

  it('rejects a non-browser-native protocol with the gateway message', async () => {
    const { service } = makeService();
    for (const protocol of [
      StreamProtocol.DASH,
      StreamProtocol.RTSP,
      StreamProtocol.WEBRTC,
    ]) {
      const dto: CreateStreamDto = {
        url: 'https://example.com/x',
        protocol,
      };
      await expect(service.createStream('org-1', 'user-1', dto)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(
        service.createStream('org-1', 'user-1', dto),
      ).rejects.toThrow(/restream gateway/i);
    }
  });

  it('rejects the reserved cookie auth type', async () => {
    const { service } = makeService();
    const dto: CreateStreamDto = {
      url: 'https://example.com/s.m3u8',
      protocol: StreamProtocol.HLS,
      authType: StreamAuthType.COOKIE,
    };
    await expect(service.createStream('org-1', 'user-1', dto)).rejects.toThrow(
      /not supported yet/i,
    );
  });
});

describe('StreamConnectionResponseDto — secret never serialized', () => {
  it('exposes hasSecret + secretHint but no secret/ciphertext field', async () => {
    const { service } = makeService();
    const { connection } = await service.createStream('org-1', 'user-1', {
      url: 'https://cdn.example.com/live/s.m3u8',
      protocol: StreamProtocol.HLS,
      authType: StreamAuthType.BEARER,
      secret: 'token-abcd1234',
    });
    const dto = StreamConnectionResponseDto.from(connection!);
    const json = JSON.parse(JSON.stringify(dto));
    expect(json.hasSecret).toBe(true);
    expect(json.secretHint).toBe('1234');
    // No secret material in the serialized shape.
    expect(json).not.toHaveProperty('secret');
    expect(json).not.toHaveProperty('secretCiphertext');
    expect(JSON.stringify(json)).not.toContain('token-abcd1234');
  });
});

describe('CreateStreamDto validation', () => {
  it('rejects a non-http(s) url', async () => {
    const dto = plainToInstance(CreateStreamDto, {
      url: 'ftp://example.com/x',
      protocol: StreamProtocol.HLS,
    });
    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'url')).toBe(true);
  });

  it('rejects an unknown protocol value at the enum layer', async () => {
    const dto = plainToInstance(CreateStreamDto, {
      url: 'https://example.com/s.m3u8',
      protocol: 'magnet',
    });
    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'protocol')).toBe(true);
  });

  it('accepts a valid HLS stream with bearer auth', async () => {
    const dto = plainToInstance(CreateStreamDto, {
      url: 'https://example.com/s.m3u8',
      protocol: StreamProtocol.HLS,
      authType: StreamAuthType.BEARER,
      secret: 'tok',
    });
    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
  });
});
