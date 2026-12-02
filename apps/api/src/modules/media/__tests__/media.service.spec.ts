import 'reflect-metadata';
import { QueryFailedError } from 'typeorm';
import { MediaAssetStatus, MediaType } from '@vewport/shared-types';
import { MediaService, normalizeUploadMime } from '../media.service';
import type { MediaAsset } from '../entities/media-asset.entity';
import type { MediaContent } from '../entities/media-content.entity';
import type { StorageUsage } from '@vewport/shared-types';

/**
 * Content-addressed storage — `MediaService.create` over the blob layer.
 *
 * Upload now: hash the bytes → find-or-create the `media_contents` blob for
 * `(org, checksum)` → create a `media_assets` file-entry linked to the blob,
 * auto-suffixing its name on a `(org, folder, name)` collision.
 *
 * The cases below lock in:
 *   1. Blob dedupe — identical bytes reuse the existing blob (no new object, no
 *      processing job), and `create` returns `duplicate: true` with a usable
 *      new entry.
 *   2. The concurrent-store race at the BLOB layer — the loser of a
 *      `UQ_media_contents_org_checksum` violation re-queries the winner, drops
 *      the orphan object it wrote, and reuses the winner.
 *   3. Auto-suffix — a `(org, folder, name)` collision on the entry bumps the
 *      file name (`logo.png` → `logo (2).png`) deterministically.
 *
 * Hand-rolled mocks (no DB boot) — same style as the rest of the media specs.
 */

const ORG_ID = 'org-1';
const USER_ID = 'user-1';

function makeFile(name = 'logo.png', mimetype = 'image/png'): Express.Multer.File {
  return {
    fieldname: 'file',
    originalname: name,
    encoding: '7bit',
    mimetype,
    size: 1024,
    buffer: Buffer.from('the-exact-same-bytes-twice'),
    stream: undefined as never,
    destination: '',
    filename: '',
    path: '',
  };
}

/** A QueryFailedError shaped like the node-postgres unique_violation. */
function uniqueError(constraint: string): QueryFailedError {
  const driverError = Object.assign(
    new Error('duplicate key value violates unique constraint "' + constraint + '"'),
    { code: '23505', constraint },
  );
  return new QueryFailedError('INSERT ...', [], driverError);
}

interface Mocks {
  service: MediaService;
  mediaRepo: { findOne: jest.Mock; create: jest.Mock; save: jest.Mock };
  contentRepo: { findOne: jest.Mock; create: jest.Mock; save: jest.Mock };
  storage: { putObject: jest.Mock; deleteObject: jest.Mock };
  mediaQueue: { add: jest.Mock };
}

function buildService(): Mocks {
  const mediaRepo = {
    findOne: jest.fn(),
    create: jest.fn((input: Partial<MediaAsset>) => input as MediaAsset),
    save: jest.fn(async (e: MediaAsset) => e),
  };
  const contentRepo = {
    findOne: jest.fn(),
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
    {} as never, // streamConnectionRepo — unused on this path
    mediaQueue as never,
    {} as never, // officeQueue — not under test
    storage as never,
    {} as never, // organizations — getUsage is stubbed below
    {} as never, // cdnPurge
    {} as never, // secretCipher
    {} as never, // storageUsage — getUsage is stubbed below
    contentRepo as never,
    {} as never, // mediaFolderRepo — the move()/folders path is not exercised here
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

describe('MediaService.create — content-addressed blob layer', () => {
  it('reuses an existing blob (no new object, no processing job) and returns duplicate=true', async () => {
    const { service, contentRepo, mediaRepo, storage, mediaQueue } = buildService();

    const existingBlob = {
      id: 'blob-1',
      organizationId: ORG_ID,
      checksumSha256: 'abc',
      storageKey: 'org/org-1/media/blob-1.png',
      mimeType: 'image/png',
      fileSize: 1024,
      status: 'ready',
      renditions: [],
      transcodeStatus: 'skipped',
      thumbnailUrl: null,
      optimizedVariants: null,
      width: null,
      height: null,
      duration: null,
    } as unknown as MediaContent;
    contentRepo.findOne.mockResolvedValueOnce(existingBlob); // blob pre-check hit

    const result = await service.create(ORG_ID, USER_ID, makeFile());

    expect(result.duplicate).toBe(true);
    expect(result.asset.contentId).toBe('blob-1');
    // No new object stored, no blob saved, no processing enqueued.
    expect(storage.putObject).not.toHaveBeenCalled();
    expect(contentRepo.save).not.toHaveBeenCalled();
    expect(mediaQueue.add).not.toHaveBeenCalled();
    // A fresh file-entry WAS created + saved (the soft-link).
    expect(mediaRepo.save).toHaveBeenCalledTimes(1);
  });

  it('stores a new blob, links the entry, and enqueues processing (duplicate=false)', async () => {
    const { service, contentRepo, storage, mediaQueue, mediaRepo } = buildService();

    contentRepo.findOne.mockResolvedValueOnce(null); // no existing blob

    const result = await service.create(ORG_ID, USER_ID, makeFile());

    expect(result.duplicate).toBe(false);
    expect(storage.putObject).toHaveBeenCalledTimes(1);
    expect(contentRepo.save).toHaveBeenCalledTimes(1);
    expect(mediaRepo.save).toHaveBeenCalledTimes(1);
    expect(mediaQueue.add).toHaveBeenCalledTimes(1);
    // The job carries the blob id so the worker keys derived artifacts by it.
    expect(mediaQueue.add.mock.calls[0][1]).toMatchObject({
      mediaId: result.asset.id,
      contentId: expect.any(String),
    });
  });

  it('re-queries the winner blob and drops the orphan object on the concurrent-store race', async () => {
    const { service, contentRepo, storage } = buildService();

    const winnerBlob = {
      id: 'blob-winner',
      organizationId: ORG_ID,
      checksumSha256: 'abc',
      storageKey: 'org/org-1/media/blob-winner.png',
      mimeType: 'image/png',
      fileSize: 1024,
      status: 'processing',
      renditions: [],
      transcodeStatus: 'pending',
      thumbnailUrl: null,
      optimizedVariants: null,
      width: null,
      height: null,
      duration: null,
    } as unknown as MediaContent;

    contentRepo.findOne
      .mockResolvedValueOnce(null) // pre-check: nothing yet
      .mockResolvedValueOnce(winnerBlob); // re-query after the unique violation
    contentRepo.save.mockRejectedValueOnce(
      uniqueError('UQ_media_contents_org_checksum'),
    );

    const result = await service.create(ORG_ID, USER_ID, makeFile());

    // The winner's blob is adopted; this call's orphan object is cleaned up.
    expect(result.asset.contentId).toBe('blob-winner');
    expect(result.duplicate).toBe(true);
    expect(storage.putObject).toHaveBeenCalledTimes(1);
    expect(storage.deleteObject).toHaveBeenCalledWith(
      storage.putObject.mock.calls[0][0],
    );
  });

  it('auto-suffixes the file name on a (org, folder, name) collision', async () => {
    const { service, contentRepo, mediaRepo } = buildService();

    contentRepo.findOne.mockResolvedValueOnce(null); // new blob

    // First entry save collides on the name index; second (suffixed) succeeds.
    mediaRepo.save
      .mockRejectedValueOnce(uniqueError('UQ_media_assets_org_folder_name'))
      .mockImplementationOnce(async (e: MediaAsset) => e);

    const result = await service.create(ORG_ID, USER_ID, makeFile('logo.png'));

    expect(result.asset.fileName).toBe('logo (2).png');
    expect(mediaRepo.save).toHaveBeenCalledTimes(2);
  });
});

describe('MediaService.create — audio uploads (first-class audio type)', () => {
  it('accepts an audio/mpeg upload and resolves MediaType.AUDIO', async () => {
    const { service, contentRepo } = buildService();
    contentRepo.findOne.mockResolvedValueOnce(null); // new blob

    const result = await service.create(
      ORG_ID,
      USER_ID,
      makeFile('jingle.mp3', 'audio/mpeg'),
    );

    expect(result.asset.mediaType).toBe(MediaType.AUDIO);
    expect(result.asset.status).toBe(MediaAssetStatus.PROCESSING);
  });

  it('accepts an application/octet-stream upload by its trusted .mp3 extension (ext-fallback)', async () => {
    const { service, contentRepo } = buildService();
    contentRepo.findOne.mockResolvedValueOnce(null);

    // Browsers/multer often report audio as a bare octet-stream — the
    // extension fallback must still classify it as audio.
    const result = await service.create(
      ORG_ID,
      USER_ID,
      makeFile('jingle.mp3', 'application/octet-stream'),
    );

    expect(result.asset.mediaType).toBe(MediaType.AUDIO);
  });

  it('still rejects a genuinely unknown mime type with MEDIA_INVALID_MIME', async () => {
    const { service } = buildService();

    await expect(
      service.create(ORG_ID, USER_ID, makeFile('sketchy.bin', 'application/x-unknown')),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'MEDIA_INVALID_MIME' }),
    });
  });

  it('does not blanket-accept octet-stream — a non-audio extension is still rejected', async () => {
    const { service } = buildService();

    await expect(
      service.create(ORG_ID, USER_ID, makeFile('archive.zip', 'application/octet-stream')),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'MEDIA_INVALID_MIME' }),
    });
  });
});

describe('MediaAssetStatus enum sanity', () => {
  it('keeps the upload entry in PROCESSING for a freshly stored blob', async () => {
    const { service, contentRepo } = buildService();
    contentRepo.findOne.mockResolvedValueOnce(null);
    const result = await service.create(ORG_ID, USER_ID, makeFile());
    expect(result.asset.status).toBe(MediaAssetStatus.PROCESSING);
    expect(result.asset.mediaType).toBe(MediaType.IMAGE);
  });
});

describe('normalizeUploadMime — audio Content-Type recovery', () => {
  it('substitutes the canonical audio MIME when an octet-stream carries a trusted audio extension', () => {
    // The playability fix: a native <audio> served application/octet-stream may
    // not play, so the stored/served MIME becomes a real audio type.
    expect(normalizeUploadMime('application/octet-stream', 'song.mp3')).toBe('audio/mpeg');
    expect(normalizeUploadMime('', 'clip.m4a')).toBe('audio/mp4');
    expect(normalizeUploadMime('application/octet-stream', 'voice.weba')).toBe('audio/webm');
  });

  it('passes an already-declared MIME through unchanged', () => {
    expect(normalizeUploadMime('audio/mpeg', 'song.mp3')).toBe('audio/mpeg');
    expect(normalizeUploadMime('image/png', 'logo.png')).toBe('image/png');
  });

  it('does not fabricate an audio MIME for an octet-stream with a non-audio extension', () => {
    expect(normalizeUploadMime('application/octet-stream', 'archive.zip')).toBe(
      'application/octet-stream',
    );
    expect(normalizeUploadMime('application/octet-stream', 'noext')).toBe(
      'application/octet-stream',
    );
  });
});
