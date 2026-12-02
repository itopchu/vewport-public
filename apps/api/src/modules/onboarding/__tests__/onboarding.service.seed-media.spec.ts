import 'reflect-metadata';
import type { Repository } from 'typeorm';
import type { DataSource } from 'typeorm';
import type { Queue } from 'bullmq';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';
import type { MediaJobData } from '../../../workers/media.constants';
import { MediaAsset } from '../../media/entities/media-asset.entity';
import type { Organization } from '../../organizations/entities/organization.entity';
import type { Design } from '../../designs/entities/design.entity';
import type { Composition } from '../../compositions/entities/composition.entity';
import type { Playlist } from '../../playlists/entities/playlist.entity';
import type { Screen } from '../../screens/entities/screen.entity';
import type { Schedule } from '../../schedules/entities/schedule.entity';
import type { ScreenGroup } from '../../screen-groups/entities/screen-group.entity';
import type { VideoWall } from '../../video-walls/entities/video-wall.entity';
import type { ScreensGateway } from '../../screens/gateways/screens.gateway';
import { SAMPLE_MEDIA_ASSETS } from '../sample-media.assets';
import { OnboardingService } from '../onboarding.service';

/**
 * Low-res preview program — sample media seeding must produce REAL derivative
 * tiers via the normal media worker, never `thumbnailUrl = url` (the root
 * cause behind 62% of dev image rows carrying the full-resolution original as
 * their own "thumbnail"). Pins:
 *
 *  1. every seeded image/video row is persisted with `thumbnailUrl: null`;
 *  2. one media `process` job (queue-name-compatible payload incl. contentId)
 *     is collected per seeded asset;
 *  3. `enqueueSeededMediaJobs` adds each job under a stable colon-free jobId
 *     and swallows queue failures (onboarding must never fail on Redis).
 */

const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';

interface MediaRepoFake {
  repo: Repository<MediaAsset>;
  savedAssets: Array<Partial<MediaAsset>>;
}

function makeMediaRepoFake(): MediaRepoFake {
  const savedAssets: Array<Partial<MediaAsset>> = [];
  const contentRepo = {
    findOne: jest.fn(async () => null),
    create: jest.fn((partial: Record<string, unknown>) => partial),
    save: jest.fn(async (entity: Record<string, unknown>) => entity),
  };
  const repo = {
    create: jest.fn((partial: Partial<MediaAsset>) => partial as MediaAsset),
    save: jest.fn(async (entity: Partial<MediaAsset>) => {
      savedAssets.push(entity);
      return entity as MediaAsset;
    }),
    manager: {
      getRepository: jest.fn(() => contentRepo),
    },
  } as unknown as Repository<MediaAsset>;
  return { repo, savedAssets };
}

function makeStorage(): MediaStorage {
  return {
    putObject: jest.fn(async (key: string) => ({
      url: 'http://bucket/' + key,
      storageKey: key,
    })),
    getPresignedUrl: jest.fn(async (key: string) => 'http://signed/' + key),
  } as unknown as MediaStorage;
}

interface QueueFake {
  queue: Queue<MediaJobData>;
  adds: Array<{ name: string; data: MediaJobData; opts: { jobId?: string } }>;
  add: jest.Mock;
}

function makeQueueFake(fail = false): QueueFake {
  const adds: QueueFake['adds'] = [];
  const add = jest.fn(
    async (name: string, data: MediaJobData, opts: { jobId?: string }) => {
      if (fail) throw new Error('redis down');
      adds.push({ name, data, opts });
    },
  );
  return { queue: { add } as unknown as Queue<MediaJobData>, adds, add };
}

function makeService(queue: Queue<MediaJobData>): OnboardingService {
  const noop = {} as never;
  return new OnboardingService(
    noop as unknown as Repository<Organization>,
    noop as unknown as Repository<Design>,
    noop as unknown as Repository<Composition>,
    noop as unknown as Repository<Playlist>,
    noop as unknown as Repository<Screen>,
    noop as unknown as Repository<MediaAsset>,
    noop as unknown as Repository<VideoWall>,
    noop as unknown as Repository<Schedule>,
    noop as unknown as Repository<ScreenGroup>,
    makeStorage(),
    noop as unknown as ScreensGateway,
    noop as unknown as DataSource,
    queue,
  );
}

/** Typed accessors for the private seeding methods (no `any`, no DB). */
type PrivateSeedMediaLibrary = (
  mediaRepo: Repository<MediaAsset>,
  orgId: string,
  userId: string,
  pendingMediaJobs: MediaJobData[],
) => Promise<Record<string, { id: string; url: string }>>;

type PrivateSeedSampleVideo = (
  mediaRepo: Repository<MediaAsset>,
  orgId: string,
  userId: string,
  pendingMediaJobs: MediaJobData[],
) => Promise<{ id: string; url: string } | null>;

type PrivateEnqueue = (
  orgId: string,
  jobs: ReadonlyArray<MediaJobData>,
) => Promise<void>;

const IMAGE_COUNT = SAMPLE_MEDIA_ASSETS.filter(
  (a) => a.mediaType === 'image',
).length;
const HAS_VIDEO = SAMPLE_MEDIA_ASSETS.some((a) => a.mediaType === 'video');

describe('OnboardingService — sample media seeding produces real derivative tiers', () => {
  it('persists every seeded sample IMAGE with thumbnailUrl null (never the full-res url) and collects one process job each', async () => {
    const { queue } = makeQueueFake();
    const service = makeService(queue);
    const { repo, savedAssets } = makeMediaRepoFake();
    const jobs: MediaJobData[] = [];

    const fn = (
      service as unknown as { seedMediaLibrary: PrivateSeedMediaLibrary }
    ).seedMediaLibrary.bind(service);
    await fn(repo, ORG, USER, jobs);

    expect(savedAssets.length).toBe(IMAGE_COUNT);
    for (const asset of savedAssets) {
      // The root-cause bug: thumbnailUrl stamped as the original URL. It must
      // now be NULL until the media worker authors the real 640w thumbnail.
      expect(asset.thumbnailUrl).toBeNull();
      expect(asset.thumbnailUrl).not.toBe(asset.url);
      expect(asset.isSample).toBe(true);
    }

    expect(jobs.length).toBe(IMAGE_COUNT);
    for (const job of jobs) {
      expect(job.organizationId).toBe(ORG);
      expect(typeof job.mediaId).toBe('string');
      expect(job.storageKey.length).toBeGreaterThan(0);
      // Blob-linked so writeDerived stamps media_contents AND the entry.
      expect(typeof job.contentId).toBe('string');
    }
  });

  (HAS_VIDEO ? it : it.skip)(
    'persists the seeded sample VIDEO with thumbnailUrl null and collects its process job',
    async () => {
      const { queue } = makeQueueFake();
      const service = makeService(queue);
      const { repo, savedAssets } = makeMediaRepoFake();
      const jobs: MediaJobData[] = [];

      const fn = (
        service as unknown as { seedSampleVideo: PrivateSeedSampleVideo }
      ).seedSampleVideo.bind(service);
      const ref = await fn(repo, ORG, USER, jobs);

      expect(ref).not.toBeNull();
      expect(savedAssets.length).toBe(1);
      expect(savedAssets[0]?.thumbnailUrl).toBeNull();
      expect(jobs.length).toBe(1);
      expect(jobs[0]?.mimeType.startsWith('video/')).toBe(true);
      expect(typeof jobs[0]?.contentId).toBe('string');
    },
  );

  it('enqueues each collected job under a stable colon-free onboarding jobId', async () => {
    const { queue, adds } = makeQueueFake();
    const service = makeService(queue);
    const jobs: MediaJobData[] = [
      {
        mediaId: 'media-a',
        organizationId: ORG,
        mimeType: 'image/webp',
        storageKey: 'org/' + ORG + '/media/media-a.webp',
        contentId: 'blob-a',
      },
    ];

    const fn = (
      service as unknown as { enqueueSeededMediaJobs: PrivateEnqueue }
    ).enqueueSeededMediaJobs.bind(service);
    await fn(ORG, jobs);

    expect(adds).toHaveLength(1);
    expect(adds[0]?.name).toBe('process');
    expect(adds[0]?.data).toEqual(jobs[0]);
    expect(adds[0]?.opts.jobId).toBe('onboarding-media-media-a');
    expect(adds[0]?.opts.jobId).not.toContain(':');
  });

  it('swallows a queue failure — onboarding must never fail on a dead Redis', async () => {
    const { queue, add } = makeQueueFake(true);
    const service = makeService(queue);
    const jobs: MediaJobData[] = [
      {
        mediaId: 'media-b',
        organizationId: ORG,
        mimeType: 'image/webp',
        storageKey: 'org/' + ORG + '/media/media-b.webp',
      },
    ];

    const fn = (
      service as unknown as { enqueueSeededMediaJobs: PrivateEnqueue }
    ).enqueueSeededMediaJobs.bind(service);

    await expect(fn(ORG, jobs)).resolves.toBeUndefined();
    expect(add).toHaveBeenCalledTimes(1);
  });
});
