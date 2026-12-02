import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { MediaType, type StorageUsage } from '@vewport/shared-types';
import { MediaService, normalizeUploadMime } from '../media.service';
import type { MediaAsset } from '../entities/media-asset.entity';
import type { MediaContent } from '../entities/media-content.entity';

const ORG_ID = 'org-1';
const USER_ID = 'user-1';

/** A minimal valid font container for each format (first 4 bytes = signature). */
const WOFF2_BYTES = Buffer.concat([Buffer.from('wOF2', 'latin1'), Buffer.alloc(64, 0)]);
const TTF_BYTES = Buffer.concat([
  Buffer.from([0x00, 0x01, 0x00, 0x00]),
  Buffer.alloc(64, 0),
]);
const NOT_A_FONT = Buffer.from('this is not a font at all, just text', 'utf8');

function makeFontFile(
  name: string,
  mimetype: string,
  buffer: Buffer,
): Express.Multer.File {
  return {
    fieldname: 'file',
    originalname: name,
    encoding: '7bit',
    mimetype,
    size: buffer.length,
    buffer,
    stream: undefined as never,
    destination: '',
    filename: '',
    path: '',
  };
}

interface Mocks {
  service: MediaService;
  mediaRepo: {
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
  };
  contentRepo: { findOne: jest.Mock; create: jest.Mock; save: jest.Mock };
  storage: { putObject: jest.Mock; deleteObject: jest.Mock };
  mediaQueue: { add: jest.Mock };
}

function buildService(): Mocks {
  const mediaRepo = {
    findOne: jest.fn(),
    create: jest.fn((input: Partial<MediaAsset>) => input as MediaAsset),
    save: jest.fn(async (e: MediaAsset) => e),
    update: jest.fn(async () => ({ affected: 1 })),
  };
  const contentRepo = {
    findOne: jest.fn(async () => null), // no existing blob → new blob path
    create: jest.fn((input: Partial<MediaContent>) => input as MediaContent),
    save: jest.fn(async (e: MediaContent) => e),
  };
  const storage = {
    putObject: jest.fn(async (key: string) => ({
      url: 'https://cdn.example/' + key,
      storageKey: key,
    })),
    deleteObject: jest.fn(async () => undefined),
  };
  const mediaQueue = { add: jest.fn(async () => ({ id: 'job-1' })) };

  const service = new MediaService(
    mediaRepo as never,
    {} as never, // streamConnectionRepo
    mediaQueue as never,
    {} as never, // officeQueue
    storage as never,
    {} as never, // organizations
    {} as never, // cdnPurge
    {} as never, // secretCipher
    {} as never, // storageUsage
    contentRepo as never,
    {} as never, // mediaFolderRepo
    undefined as never, // ConfigService is not exercised by this fixture.
  );

  const usage: StorageUsage = {
    usedBytes: 0,
    limitBytes: 100 * 1024 * 1024,
    percentUsed: 0,
    breakdown: {
      media: 0,
      designs: 0,
      compositions: 0,
      playlists: 0,
      videoWalls: 0,
      recordings: 0,
    },
  };
  jest.spyOn(service, 'getUsage').mockResolvedValue(usage);

  return { service, mediaRepo, contentRepo, storage, mediaQueue };
}

describe('MediaService.create — FONT ingestion (ADR 179)', () => {
  it('accepts a woff2 (valid magic bytes) as FONT, stores the canonical font MIME, records family', async () => {
    const { service, mediaRepo } = buildService();

    const result = await service.create(
      ORG_ID,
      USER_ID,
      makeFontFile('brand.woff2', 'font/woff2', WOFF2_BYTES),
      undefined,
      'Acme Brand Sans',
    );

    expect(result.asset.mediaType).toBe(MediaType.FONT);
    // The stored/served MIME is the canonical font MIME (drives the gateway
    // Content-Type the FontFace fetch reads).
    expect(result.asset.mimeType).toBe('font/woff2');
    // The operator family is persisted onto the FONT row (org-scoped update).
    expect(mediaRepo.update).toHaveBeenCalledWith(
      { id: result.asset.id, organizationId: ORG_ID },
      { fontFamily: 'Acme Brand Sans' },
    );
  });

  it('rejects a .woff2 whose bytes are NOT a font with 400 MEDIA_INVALID_FONT', async () => {
    const { service, storage, mediaRepo } = buildService();

    await expect(
      service.create(
        ORG_ID,
        USER_ID,
        makeFontFile('fake.woff2', 'font/woff2', NOT_A_FONT),
        undefined,
        'Fake',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    // The reject is synchronous, BEFORE any bytes are stored or row written.
    expect(storage.putObject).not.toHaveBeenCalled();
    expect(mediaRepo.save).not.toHaveBeenCalled();
  });

  it('accepts application/octet-stream + a .ttf extension as FONT (ext-fallback), canonical MIME', async () => {
    const { service } = buildService();

    const result = await service.create(
      ORG_ID,
      USER_ID,
      makeFontFile('brand.ttf', 'application/octet-stream', TTF_BYTES),
      undefined,
      'Acme Serif',
    );

    expect(result.asset.mediaType).toBe(MediaType.FONT);
    expect(result.asset.mimeType).toBe('font/ttf');
  });

  it('normalizeUploadMime canonicalises legacy font MIMEs + octet-stream+ext', () => {
    expect(normalizeUploadMime('application/x-font-ttf', 'x.ttf')).toBe('font/ttf');
    expect(normalizeUploadMime('application/vnd.ms-opentype', 'x.otf')).toBe('font/otf');
    expect(normalizeUploadMime('application/octet-stream', 'x.woff2')).toBe('font/woff2');
    // A non-font ambiguous upload is untouched (audio path still wins its exts).
    expect(normalizeUploadMime('application/octet-stream', 'x.unknown')).toBe(
      'application/octet-stream',
    );
  });
});
