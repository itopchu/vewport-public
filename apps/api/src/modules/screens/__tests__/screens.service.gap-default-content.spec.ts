import { ScheduleContentType, ScreenOrientation, ScreenStatus } from '@vewport/shared-types';
import type { Repository } from 'typeorm';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';
import { ScreensGateway } from '../gateways/screens.gateway';

/**
 * ADR 181 follow-up — org-level schedule-gap default content.
 *
 * `resolveScreenContentCore` gained a NEW arm (tier 2.5): when a screen would
 * otherwise render NOTHING (no winning schedule AND no resolvable
 * currentPlaylistId — the terminal "nothing assigned" state) and the org has a
 * `defaultContentPlaylistId`, it plays that playlist instead of blanking.
 *
 * This suite is the precedence matrix that proves the default fills ONLY the
 * true terminal gap and never overrides an arm above it (blackout > emergency >
 * schedule > currentPlaylistId), plus its degradation + identity-phase
 * behaviour. Getting this wrong would change what plays across the live fleet,
 * so every tier is asserted.
 */
describe('ScreensService — schedule-gap default content (ADR 181)', () => {
  const ORG_ID = 'org-1';
  const SCREEN_ID = '11111111-1111-4111-8111-111111111111';
  const DEFAULT_PL = '22222222-2222-4222-8222-222222222222';
  const ASSIGNED_PL = '33333333-3333-4333-8333-333333333333';
  const SCHEDULED_PL = '44444444-4444-4444-8444-444444444444';

  function buildScreen(overrides: Partial<Screen> = {}): Screen {
    const s = new Screen();
    s.id = overrides.id ?? SCREEN_ID;
    s.organizationId = overrides.organizationId ?? ORG_ID;
    s.name = overrides.name ?? 'Lobby';
    s.slug = overrides.slug ?? 'lobby';
    s.orientation = overrides.orientation ?? ScreenOrientation.LANDSCAPE;
    s.resolutionW = overrides.resolutionW ?? 1920;
    s.resolutionH = overrides.resolutionH ?? 1080;
    s.status = overrides.status ?? ScreenStatus.ONLINE;
    s.enabled = overrides.enabled ?? true;
    s.moderationDisabledAt = overrides.moderationDisabledAt ?? null;
    s.tokenHash = overrides.tokenHash ?? null;
    s.currentGroupId = overrides.currentGroupId ?? null;
    s.currentPlaylistId = overrides.currentPlaylistId ?? null;
    s.emergencyOverrideUrl = overrides.emergencyOverrideUrl ?? null;
    s.emergencyOverrideAlertId = overrides.emergencyOverrideAlertId ?? null;
    s.metadata = overrides.metadata ?? {};
    s.createdAt = overrides.createdAt ?? new Date('2026-07-25T00:00:00.000Z');
    s.updatedAt = overrides.updatedAt ?? new Date('2026-07-25T00:00:00.000Z');
    return s;
  }

  interface WinningCandidate {
    id: string;
    contentType: ScheduleContentType | 'livestream';
    contentId: string;
  }

  interface HarnessOptions {
    screen: Screen;
    /** org.defaultContentPlaylistId (null = unset). */
    orgDefault: string | null;
    /** org.suspendedAt. */
    suspendedAt?: Date | null;
    /** The winning schedule candidate (null = a gap). */
    winning?: WinningCandidate | null;
    /** Whether there are ANY schedule candidates (drives the tz path). */
    hasCandidates?: boolean;
    /** Playlist ids that `resolveForPlayer` can resolve (else it returns null). */
    resolvablePlaylists?: string[];
  }

  interface Harness {
    svc: ScreensService;
    emitContentUpdated: jest.Mock;
    resolveForPlayer: jest.Mock;
    managerFindOne: jest.Mock;
  }

  function makeHarness(opts: HarnessOptions): Harness {
    const resolvable = new Set(opts.resolvablePlaylists ?? [DEFAULT_PL]);
    const emitContentUpdated = jest.fn((): void => undefined);
    const gateway = {
      emitContentUpdated,
      emitScreenContent: jest.fn((): void => undefined),
    } as unknown as ScreensGateway;

    // Identity-phase playlist existence probe (hydrate=false).
    const managerFindOne = jest.fn(async (_entity: unknown, args: unknown) => {
      const where = (args as { where?: { id?: string } }).where;
      const id = where?.id;
      return id && resolvable.has(id) ? { id } : null;
    });

    const screenRepo = {
      findOne: jest.fn(async () => opts.screen),
      save: jest.fn(async (s: Screen) => s),
      find: jest.fn(async () => [] as Array<{ id: string }>),
      manager: { findOne: managerFindOne },
    };

    const organizations = {
      findById: jest.fn(async () => ({
        id: ORG_ID,
        suspendedAt: opts.suspendedAt ?? null,
        settings: {},
        defaultContentPlaylistId: opts.orgDefault,
      })),
    };

    const schedulesLookup = {
      findCandidatesForScreen: jest.fn(async () => (opts.hasCandidates ? [{ id: 'cand' }] : [])),
    };
    const scheduleResolver = {
      resolveActive: jest.fn(() => ({
        winning: opts.winning ?? null,
        nextBoundaryAt: null,
      })),
    };

    // Full-phase playlist resolution (hydrate=true).
    const resolveForPlayer = jest.fn(async (_orgId: string, id: string) =>
      resolvable.has(id) ? { id, name: `PL ${id.slice(0, 4)}`, items: [] } : null,
    );
    const playlistsLookup = { resolveForPlayer };

    const config = { get: jest.fn(() => false) };

    const svc = new ScreensService(
      screenRepo as unknown as Repository<Screen>,
      {} as never, // videoWallRepo
      organizations as never, // organizations
      {} as never, // sites
      {} as never, // pairing
      gateway,
      playlistsLookup as never, // playlistsLookup
      schedulesLookup as never, // schedulesLookup
      scheduleResolver as never, // scheduleResolver
      {} as never, // scheduleTicker
      {} as never, // auditLog
      {} as never, // playerConfigBuilder
      {} as never, // recorderTokens
      {} as never, // previewRecordings
      {} as never, // storageUsage
      {} as never, // screenRecordingQueue
      config as never, // config
      {} as never, // alertRepo
    );

    return { svc, emitContentUpdated, resolveForPlayer, managerFindOne };
  }

  it('plays the org default when a scheduled screen is in a gap with no assigned playlist', async () => {
    const h = makeHarness({
      screen: buildScreen({ currentPlaylistId: null }),
      orgDefault: DEFAULT_PL,
      hasCandidates: true, // has schedules...
      winning: null, //          ...but none active right now (a GAP)
    });

    const res = await h.svc.resolveActiveContentForScreen(ORG_ID, SCREEN_ID);

    expect(res.payload?.kind).toBe('playlist');
    expect(res.payload && res.payload.kind === 'playlist' ? res.payload.playlistId : null).toBe(
      DEFAULT_PL,
    );
    expect(res.scheduleId).toBeNull();
  });

  it('plays the org default for a fully-unassigned screen (no schedules, no playlist)', async () => {
    const h = makeHarness({
      screen: buildScreen({ currentPlaylistId: null }),
      orgDefault: DEFAULT_PL,
      hasCandidates: false,
      winning: null,
    });

    const res = await h.svc.resolveActiveContentForScreen(ORG_ID, SCREEN_ID);
    expect(res.payload?.kind).toBe('playlist');
    expect(res.payload && res.payload.kind === 'playlist' ? res.payload.playlistId : null).toBe(
      DEFAULT_PL,
    );
  });

  it('stays blank on a gap when no org default is set (no regression)', async () => {
    const h = makeHarness({
      screen: buildScreen({ currentPlaylistId: null }),
      orgDefault: null,
      winning: null,
    });

    const res = await h.svc.resolveActiveContentForScreen(ORG_ID, SCREEN_ID);
    expect(res.payload).toBeNull();
  });

  it('an active schedule WINS over the default (default not reached)', async () => {
    const h = makeHarness({
      screen: buildScreen({ currentPlaylistId: null }),
      orgDefault: DEFAULT_PL,
      hasCandidates: true,
      winning: {
        id: 'sched-1',
        contentType: ScheduleContentType.PLAYLIST,
        contentId: SCHEDULED_PL,
      },
      resolvablePlaylists: [DEFAULT_PL, SCHEDULED_PL],
    });

    const res = await h.svc.resolveActiveContentForScreen(ORG_ID, SCREEN_ID);
    expect(res.payload && res.payload.kind === 'playlist' ? res.payload.playlistId : null).toBe(
      SCHEDULED_PL,
    );
    expect(res.scheduleId).toBe('sched-1');
  });

  it('an active SLEEP schedule blanks the screen — the default does NOT override it', async () => {
    const h = makeHarness({
      screen: buildScreen({ currentPlaylistId: null }),
      orgDefault: DEFAULT_PL,
      hasCandidates: true,
      winning: {
        id: 'sched-sleep',
        contentType: ScheduleContentType.SLEEP,
        contentId: '00000000-0000-0000-0000-000000000000',
      },
    });

    const res = await h.svc.resolveActiveContentForScreen(ORG_ID, SCREEN_ID);
    expect(res.payload?.kind).toBe('sleep');
    expect(res.scheduleId).toBe('sched-sleep');
  });

  it('an assigned + resolvable currentPlaylistId WINS over the default', async () => {
    const h = makeHarness({
      screen: buildScreen({ currentPlaylistId: ASSIGNED_PL }),
      orgDefault: DEFAULT_PL,
      winning: null,
      resolvablePlaylists: [DEFAULT_PL, ASSIGNED_PL],
    });

    const res = await h.svc.resolveActiveContentForScreen(ORG_ID, SCREEN_ID);
    expect(res.payload && res.payload.kind === 'playlist' ? res.payload.playlistId : null).toBe(
      ASSIGNED_PL,
    );
  });

  it('a disabled screen blacks out — the default does NOT override the blackout', async () => {
    const h = makeHarness({
      screen: buildScreen({ enabled: false, currentPlaylistId: null }),
      orgDefault: DEFAULT_PL,
      winning: null,
    });

    const res = await h.svc.resolveActiveContentForScreen(ORG_ID, SCREEN_ID);
    expect(res.payload?.kind).toBe('sleep');
  });

  it('a suspended org blacks out — the default does NOT override the blackout', async () => {
    const h = makeHarness({
      screen: buildScreen({ currentPlaylistId: null }),
      orgDefault: DEFAULT_PL,
      suspendedAt: new Date('2026-07-25T00:00:00.000Z'),
      winning: null,
    });

    const res = await h.svc.resolveActiveContentForScreen(ORG_ID, SCREEN_ID);
    expect(res.payload?.kind).toBe('sleep');
  });

  it('an emergency override URL WINS over the default', async () => {
    const h = makeHarness({
      screen: buildScreen({
        currentPlaylistId: null,
        emergencyOverrideUrl: 'https://example.com/alert',
      }),
      orgDefault: DEFAULT_PL,
      winning: null,
    });

    const res = await h.svc.resolveActiveContentForScreen(ORG_ID, SCREEN_ID);
    expect(res.payload?.kind).toBe('livestream');
  });

  it('degrades to blank (no throw) when the default playlist is unresolvable/deleted', async () => {
    const h = makeHarness({
      screen: buildScreen({ currentPlaylistId: null }),
      orgDefault: DEFAULT_PL,
      winning: null,
      resolvablePlaylists: [], // the default no longer resolves
    });

    const res = await h.svc.resolveActiveContentForScreen(ORG_ID, SCREEN_ID);
    expect(res.payload).toBeNull();
  });

  it('identity phase reports {scheduleId:null, contentKind:"playlist", contentId:default} for a gap+default', async () => {
    const h = makeHarness({
      screen: buildScreen({ currentPlaylistId: null }),
      orgDefault: DEFAULT_PL,
      winning: null,
    });

    const res = await h.svc.resolveContentIdentityForScreen(ORG_ID, SCREEN_ID);
    expect(res.scheduleId).toBeNull();
    expect(res.contentKind).toBe('playlist');
    expect(res.contentId).toBe(DEFAULT_PL);
    // Identity phase must NOT hydrate the full playlist graph.
    expect(h.resolveForPlayer).not.toHaveBeenCalled();
  });
});
