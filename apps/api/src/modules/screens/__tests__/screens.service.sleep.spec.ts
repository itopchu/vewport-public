import {
  ScheduleContentType,
  ScreenOrientation,
  ScreenStatus,
} from '@vewport/shared-types';
import type { Repository } from 'typeorm';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';

/**
 * Feature 8 — schedule-driven screen SLEEP resolution.
 *
 * A schedule whose `contentType === 'sleep'` blanks the screen for the
 * duration of its active window. The resolver returns a `kind:'sleep'`
 * payload with NO content lookup, the winning schedule id, and the
 * resolver's `nextBoundaryAt` so a polling player knows when sleep ends.
 *
 * Repos/collaborators are stubbed — the value here is the resolver branch
 * wiring (sleep sits in the schedule arm, same precedence as any other
 * scheduled content), not Postgres.
 */
describe('ScreensService — SLEEP schedule resolution (Feature 8)', () => {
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
    playlistsLookup: unknown = {},
  ): ScreensService {
    return new ScreensService(
      screenRepo,
      {} as never, // layoutRepo
      {} as never, // organizations
      {} as never, // sites
      {} as never, // pairing
      {} as never, // gateway
      playlistsLookup as never,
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

  it('returns a kind:"sleep" payload for a winning SLEEP schedule (no content lookup)', async () => {
    const screen = buildScreen({ currentPlaylistId: 'playlist-1' });
    const screenRepo = {
      findOne: jest.fn(async () => screen),
    } as unknown as Repository<Screen>;
    const boundary = new Date('2026-05-18T18:00:00.000Z');
    const schedulesLookup = {
      findCandidatesForScreen: jest.fn(async () => [{ id: 'sched-sleep' }]),
    };
    // resolveForPlayer must NOT be reached — sleep returns before any
    // playlist lookup.
    const playlistsLookup = {
      resolveForPlayer: jest.fn(async () => {
        throw new Error('resolveForPlayer should not be called for SLEEP');
      }),
    };
    const scheduleResolver = {
      resolveActive: jest.fn(() => ({
        winning: {
          id: 'sched-sleep',
          contentType: ScheduleContentType.SLEEP,
          // A sentinel content id rides along but must never be consulted.
          contentId: '00000000-0000-0000-0000-000000000000',
        },
        nextBoundaryAt: boundary,
      })),
    };

    const svc = makeService(
      screenRepo,
      schedulesLookup,
      scheduleResolver,
      playlistsLookup,
    );
    const { payload, scheduleId, nextBoundaryAt } =
      await svc.resolveActiveContentForScreen('org-1', screen.id);

    expect(payload?.kind).toBe('sleep');
    if (payload?.kind === 'sleep') {
      expect(payload.reason).toBe('assigned');
      expect(typeof payload.assignedAt).toBe('string');
      expect(new Date(payload.assignedAt).toISOString()).toBe(
        payload.assignedAt,
      );
    }
    expect(scheduleId).toBe('sched-sleep');
    expect(nextBoundaryAt).toBe(boundary);
    expect(playlistsLookup.resolveForPlayer).not.toHaveBeenCalled();
  });

  it('emergency override still wins over a SLEEP schedule (priority 0)', async () => {
    const screen = buildScreen({
      emergencyOverrideUrl: 'https://alerts.example/evacuation',
    });
    const screenRepo = {
      findOne: jest.fn(async () => screen),
    } as unknown as Repository<Screen>;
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
    expect(scheduleId).toBeNull();
    expect(schedulesLookup.findCandidatesForScreen).not.toHaveBeenCalled();
  });

  it('falls through to the currentPlaylistId when no SLEEP window is active', async () => {
    const screen = buildScreen({ currentPlaylistId: 'playlist-1' });
    const screenRepo = {
      findOne: jest.fn(async () => screen),
    } as unknown as Repository<Screen>;
    const schedulesLookup = {
      findCandidatesForScreen: jest.fn(async () => []),
    };
    const playlistsLookup = {
      resolveForPlayer: jest.fn(async () => ({
        id: 'playlist-1',
        name: 'Daytime loop',
        items: [],
      })),
    };
    const scheduleResolver = {
      resolveActive: jest.fn(() => ({ winning: null, nextBoundaryAt: null })),
    };

    const svc = makeService(
      screenRepo,
      schedulesLookup,
      scheduleResolver,
      playlistsLookup,
    );
    const { payload } = await svc.resolveActiveContentForScreen(
      'org-1',
      screen.id,
    );

    expect(payload?.kind).toBe('playlist');
  });
});
