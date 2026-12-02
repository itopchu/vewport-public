import { ScreenOrientation, ScreenStatus } from '@vewport/shared-types';
import type { Repository } from 'typeorm';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';

/**
 * Livestream resolution after Phase 7.
 *
 * The screen-level direct livestream slot (`current_livestream_url`) and
 * its `assignLivestream` mutator were dropped in Phase 7 — a livestream now
 * reaches a screen one of two ways:
 *   1. via an active SCHEDULE whose contentType is 'livestream' (the URL
 *      travels in the rule's contentId), or
 *   2. via the emergency-override URL (priority 0), rendered through the
 *      same `kind:'livestream'` payload arm.
 *
 * Repos/collaborators are stubbed — the value here is the resolver branch
 * wiring, not Postgres.
 */
describe('ScreensService — livestream resolution (Phase 7)', () => {
  function buildScreen(overrides: Partial<Screen> = {}): Screen {
    const s = new Screen();
    s.id = overrides.id ?? '11111111-1111-4111-8111-111111111111';
    s.organizationId = overrides.organizationId ?? 'org-1';
    s.name = overrides.name ?? 'Lobby';
    s.slug = overrides.slug ?? 'lobby';
    s.orientation = overrides.orientation ?? ScreenOrientation.LANDSCAPE;
    s.resolutionW = overrides.resolutionW ?? 1920;
    s.resolutionH = overrides.resolutionH ?? 1080;
    s.status = overrides.status ?? ScreenStatus.ONLINE;
    s.enabled = overrides.enabled ?? true;
    s.tokenHash = overrides.tokenHash ?? null;
    s.tokenIssuedAt = overrides.tokenIssuedAt ?? null;
    s.lastSeenAt = overrides.lastSeenAt ?? null;
    s.lastIp = overrides.lastIp ?? null;
    s.userAgent = overrides.userAgent ?? null;
    s.currentGroupId = overrides.currentGroupId ?? null;
    s.currentPlaylistId = overrides.currentPlaylistId ?? null;
    s.emergencyOverrideUrl = overrides.emergencyOverrideUrl ?? null;
    s.metadata = overrides.metadata ?? {};
    s.createdAt = overrides.createdAt ?? new Date('2026-05-18T00:00:00.000Z');
    s.updatedAt = overrides.updatedAt ?? new Date('2026-05-18T00:00:00.000Z');
    return s;
  }

  function makeService(
    screenRepo: Repository<Screen>,
    schedulesLookup: unknown,
    scheduleResolver: unknown,
  ): ScreensService {
    return new ScreensService(
      screenRepo,
      {} as never, // layoutRepo
      {} as never, // organizations
      {} as never, // sites
      {} as never, // pairing
      {} as never, // gateway
      {} as never, // playlistsLookup
      schedulesLookup as never,
      scheduleResolver as never,
      {} as never, // scheduleTicker
      {} as never, // auditLog
      {} as never, // playerConfigBuilder
      {} as never, // recorderTokens
      {} as never, // previewRecordings
      {} as never, // storageUsage
      {} as never, // screenRecordingQueue
      {} as never, // config
      {} as never, // alertRepo (P2)
    );
  }

  it('resolves a scheduled livestream (contentType=livestream, URL in contentId)', async () => {
    const screen = buildScreen();
    const screenRepo = {
      findOne: jest.fn(async () => screen),
    } as unknown as Repository<Screen>;
    const schedulesLookup = {
      findCandidatesForScreen: jest.fn(async () => [{ id: 'sched-1' }]),
    };
    const scheduleResolver = {
      resolveActive: jest.fn(() => ({
        winning: {
          id: 'sched-1',
          contentType: 'livestream',
          contentId: 'https://cdn.example/live/master.m3u8',
        },
        nextBoundaryAt: null,
      })),
    };

    const svc = makeService(screenRepo, schedulesLookup, scheduleResolver);
    const { payload, scheduleId } = await svc.resolveActiveContentForScreen(
      'org-1',
      screen.id,
    );

    expect(payload?.kind).toBe('livestream');
    if (payload?.kind === 'livestream') {
      expect(payload.url).toBe('https://cdn.example/live/master.m3u8');
    }
    expect(scheduleId).toBe('sched-1');
  });

  it('emergency override wins at priority 0 with a livestream payload', async () => {
    const screen = buildScreen({
      emergencyOverrideUrl: 'https://alerts.example/evacuation',
      currentPlaylistId: 'playlist-1',
    });
    const screenRepo = {
      findOne: jest.fn(async () => screen),
    } as unknown as Repository<Screen>;
    // Schedule collaborators must never be consulted — the override
    // short-circuits before the schedule arm.
    const schedulesLookup = {
      findCandidatesForScreen: jest.fn(async () => {
        throw new Error('should not be called — override wins first');
      }),
    };
    const scheduleResolver = { resolveActive: jest.fn() };

    const svc = makeService(screenRepo, schedulesLookup, scheduleResolver);
    const { payload, scheduleId } = await svc.resolveActiveContentForScreen(
      'org-1',
      screen.id,
    );

    expect(payload?.kind).toBe('livestream');
    if (payload?.kind === 'livestream') {
      expect(payload.url).toBe('https://alerts.example/evacuation');
    }
    expect(scheduleId).toBeNull();
    expect(schedulesLookup.findCandidatesForScreen).not.toHaveBeenCalled();
  });

  it('falls through to null when nothing is assigned', async () => {
    const screen = buildScreen();
    const screenRepo = {
      findOne: jest.fn(async () => screen),
    } as unknown as Repository<Screen>;
    const schedulesLookup = {
      findCandidatesForScreen: jest.fn(async () => []),
    };
    const scheduleResolver = {
      resolveActive: jest.fn(() => ({ winning: null, nextBoundaryAt: null })),
    };

    const svc = makeService(screenRepo, schedulesLookup, scheduleResolver);
    const { payload } = await svc.resolveActiveContentForScreen(
      'org-1',
      screen.id,
    );

    expect(payload).toBeNull();
  });
});
