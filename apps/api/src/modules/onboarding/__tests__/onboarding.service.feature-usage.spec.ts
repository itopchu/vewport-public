import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { DataSource, Repository } from 'typeorm';
import { IsNull, Not } from 'typeorm';
import type { Organization } from '../../organizations/entities/organization.entity';
import type { Design } from '../../designs/entities/design.entity';
import type { Composition } from '../../compositions/entities/composition.entity';
import type { Playlist } from '../../playlists/entities/playlist.entity';
import type { Screen } from '../../screens/entities/screen.entity';
import type { MediaAsset } from '../../media/entities/media-asset.entity';
import type { VideoWall } from '../../video-walls/entities/video-wall.entity';
import type { Schedule } from '../../schedules/entities/schedule.entity';
import type { ScreenGroup } from '../../screen-groups/entities/screen-group.entity';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';
import type { ScreensGateway } from '../../screens/gateways/screens.gateway';
import { OnboardingService } from '../onboarding.service';

/**
 * Unit tests for {@link OnboardingService.getFeatureUsage} — the existence
 * probes that gate the contextual tips.
 *
 * Two properties matter and are asserted directly, because getting either
 * wrong is invisible in the UI until a customer complains:
 *
 *   1. **Tenant scoping (Rule 6).** Every probe must filter by `organizationId`.
 *      A probe that leaked would silently hide another org's tips.
 *   2. **`animations` means "has animation DATA"**, not "has designs". The
 *      probe must carry `animationData: Not(IsNull())`, or the animations tip
 *      would vanish the moment a user created their first (un-animated) design.
 */

/** Records the `where` each repo was probed with so scoping can be asserted. */
interface ProbeLog {
  where: Record<string, unknown>;
}

function fakeRepo(exists: boolean, log: ProbeLog[]): Repository<never> {
  return {
    exist: jest.fn((opts: { where: Record<string, unknown> }): Promise<boolean> => {
      log.push({ where: opts.where });
      return Promise.resolve(exists);
    }),
  } as unknown as Repository<never>;
}

interface Harness {
  service: OnboardingService;
  scheduleLog: ProbeLog[];
  groupLog: ProbeLog[];
  designLog: ProbeLog[];
  wallLog: ProbeLog[];
}

function makeService(flags: {
  schedules: boolean;
  screenGroups: boolean;
  animations: boolean;
  videoWalls: boolean;
}): Harness {
  const scheduleLog: ProbeLog[] = [];
  const groupLog: ProbeLog[] = [];
  const designLog: ProbeLog[] = [];
  const wallLog: ProbeLog[] = [];
  const noop = {} as unknown as Repository<never>;

  const service = new OnboardingService(
    noop as unknown as Repository<Organization>,
    fakeRepo(flags.animations, designLog) as unknown as Repository<Design>,
    noop as unknown as Repository<Composition>,
    noop as unknown as Repository<Playlist>,
    noop as unknown as Repository<Screen>,
    noop as unknown as Repository<MediaAsset>,
    fakeRepo(flags.videoWalls, wallLog) as unknown as Repository<VideoWall>,
    fakeRepo(flags.schedules, scheduleLog) as unknown as Repository<Schedule>,
    fakeRepo(flags.screenGroups, groupLog) as unknown as Repository<ScreenGroup>,
    {} as unknown as MediaStorage,
    {} as unknown as ScreensGateway,
    {} as unknown as DataSource,
    // Media queue — never touched by the feature-usage probes.
    { add: jest.fn(async () => undefined) } as never,
  );

  return { service, scheduleLog, groupLog, designLog, wallLog };
}

describe('OnboardingService.getFeatureUsage', () => {
  it('reports every feature as unused for a brand-new org', async () => {
    const { service } = makeService({
      schedules: false,
      screenGroups: false,
      animations: false,
      videoWalls: false,
    });

    await expect(service.getFeatureUsage(randomUUID())).resolves.toEqual({
      schedules: false,
      screenGroups: false,
      animations: false,
      videoWalls: false,
    });
  });

  it('reports each feature independently once it is in use', async () => {
    const { service } = makeService({
      schedules: true,
      screenGroups: false,
      animations: true,
      videoWalls: false,
    });

    await expect(service.getFeatureUsage(randomUUID())).resolves.toEqual({
      schedules: true,
      screenGroups: false,
      animations: true,
      videoWalls: false,
    });
  });

  it('scopes every probe to the calling org (Rule 6 — tenant isolation)', async () => {
    const orgId = randomUUID();
    const h = makeService({
      schedules: true,
      screenGroups: true,
      animations: true,
      videoWalls: true,
    });

    await h.service.getFeatureUsage(orgId);

    for (const log of [h.scheduleLog, h.groupLog, h.designLog, h.wallLog]) {
      expect(log).toHaveLength(1);
      expect(log[0]?.where).toMatchObject({ organizationId: orgId });
    }
  });

  it('probes designs for animation DATA, not merely for designs existing', async () => {
    const h = makeService({
      schedules: false,
      screenGroups: false,
      animations: false,
      videoWalls: false,
    });

    await h.service.getFeatureUsage(randomUUID());

    // Without this the animations tip would disappear as soon as the user
    // created any design, animated or not.
    expect(h.designLog[0]?.where).toEqual({
      organizationId: expect.any(String) as unknown as string,
      animationData: Not(IsNull()),
    });
  });
});
