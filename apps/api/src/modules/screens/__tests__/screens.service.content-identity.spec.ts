import 'reflect-metadata';
import { AlertContentKind, AlertStatus, ScheduleContentType } from '@vewport/shared-types';
import type { Repository } from 'typeorm';
import type { Organization } from '../../organizations/entities/organization.entity';
import type { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';

/**
 * Performance Plan 3.1 — two-phase content resolution.
 *
 * `resolveContentIdentityForScreen` (the schedule ticker's identity phase)
 * must emit EXACTLY the {scheduleId, contentKind, contentId, nextBoundaryAt}
 * tuple the full `resolveActiveContentForScreen` would — for EVERY arm the
 * resolver can take — while never loading playlist items / compositions
 * (asserted via the `resolveForPlayer` mock staying untouched). A drifting
 * identity tuple would make the ticker's Redis diff disagree with the full
 * resolve and re-push every 60s, which is worse than the waste it replaces.
 *
 * Repos/collaborators are stubbed positionally, mirroring
 * screens.service.sleep.spec.ts — the value here is the shared-arbiter
 * wiring, not Postgres.
 */
describe('ScreensService — two-phase content resolution (identity ≡ full)', () => {
  const ORG = 'org-1';
  const SID = '11111111-1111-4111-8111-111111111111';
  const BOUNDARY = new Date('2026-07-21T18:00:00.000Z');

  function makeScreen(overrides: Partial<Screen> = {}): Screen {
    return {
      id: SID,
      organizationId: ORG,
      enabled: true,
      moderationDisabledAt: null,
      emergencyOverrideAlertId: null,
      emergencyOverrideUrl: null,
      currentPlaylistId: null,
      ...overrides,
    } as unknown as Screen;
  }

  interface HarnessOpts {
    screen: Screen | null;
    /** Org row returned by organizations.findById; 'throws' simulates a read error. */
    org?: { id: string; suspendedAt: Date | null; settings?: Record<string, unknown> } | 'throws';
    /** Row returned by alertRepo.findOne (the alert-pointer arm). */
    alert?: Record<string, unknown> | null;
    candidates?: Array<{ id: string }>;
    resolveActive?: {
      winning: {
        id: string;
        contentType: ScheduleContentType;
        contentId: string;
      } | null;
      nextBoundaryAt: Date | null;
    };
    /**
     * Playlist ids that resolve. Drives BOTH gates consistently — the full
     * phase's `resolveForPlayer` and the identity phase's row probe — the
     * agreement production guarantees (resolveForPlayer's only null
     * condition is the row itself missing).
     */
    resolvableIds?: string[];
  }

  interface Harness {
    svc: ScreensService;
    resolveForPlayer: jest.Mock;
    managerFindOne: jest.Mock;
    findById: jest.Mock;
    findCandidates: jest.Mock;
    resolveActive: jest.Mock;
    screenFindOne: jest.Mock;
  }

  function makeHarness(opts: HarnessOpts): Harness {
    const resolvable = new Set(opts.resolvableIds ?? []);

    const screenFindOne = jest.fn(async () => opts.screen);
    const managerFindOne = jest.fn(async (_entity: unknown, findOpts: { where: { id: string } }) =>
      resolvable.has(findOpts.where.id) ? { id: findOpts.where.id } : null,
    );
    const screenRepo = {
      findOne: screenFindOne,
      manager: { findOne: managerFindOne },
    } as unknown as Repository<Screen>;

    const findById = jest.fn(async () => {
      if (opts.org === 'throws') throw new Error('db hiccup');
      return opts.org ?? { id: ORG, suspendedAt: null, settings: {} };
    });

    const resolveForPlayer = jest.fn(async (_orgId: string, id: string) =>
      resolvable.has(id)
        ? {
            id,
            name: 'Loop ' + id,
            defaults: { itemDurationSeconds: 10 },
            items: [],
          }
        : null,
    );

    const findCandidates = jest.fn(async () => opts.candidates ?? []);
    const resolveActive = jest.fn(
      () => opts.resolveActive ?? { winning: null, nextBoundaryAt: null },
    );

    const alertRepo = {
      findOne: jest.fn(async () => opts.alert ?? null),
    };

    const svc = new ScreensService(
      screenRepo,
      {} as never, // videoWallRepo
      { findById } as never, // organizations
      {} as never, // sites
      {} as never, // pairing
      {} as never, // gateway
      { resolveForPlayer } as never, // playlistsLookup
      { findCandidatesForScreen: findCandidates } as never, // schedulesLookup
      { resolveActive } as never, // scheduleResolver
      {} as never, // scheduleTicker
      {} as never, // auditLog
      {} as never, // playerConfigBuilder
      {} as never, // recorderTokens
      {} as never, // previewRecordings
      {} as never, // storageUsage
      {} as never, // screenRecordingQueue
      {} as never, // config
      alertRepo as never, // alertRepo (P2)
    );

    return {
      svc,
      resolveForPlayer,
      managerFindOne,
      findById,
      findCandidates,
      resolveActive,
      screenFindOne,
    };
  }

  function activeAlert(overrides: Record<string, unknown>): Record<string, unknown> {
    return {
      id: 'alert-1',
      organizationId: ORG,
      status: AlertStatus.ACTIVE,
      contentKind: AlertContentKind.DESIGN,
      contentDesign: { pages: [] },
      contentUrl: null,
      contentMediaUrl: null,
      contentWithSound: false,
      contentLabel: 'Evacuation',
      ...overrides,
    };
  }

  /**
   * (c) Identity ≡ full: run both phases over the same harness and assert
   * the identity tuple equals the ticker's mapping of the full result.
   * `expectKind` pins which arm the scenario actually reached, so a
   * mis-wired scenario can never pass vacuously as null === null.
   */
  async function expectIdentityMatchesFull(h: Harness, expectKind: string | null): Promise<void> {
    const full = await h.svc.resolveActiveContentForScreen(ORG, SID);
    const identity = await h.svc.resolveContentIdentityForScreen(ORG, SID);

    expect(full.payload?.kind ?? null).toBe(expectKind);
    expect(identity.contentKind ?? null).toBe(full.payload?.kind ?? null);
    expect(identity.scheduleId).toBe(full.scheduleId);
    expect(identity.contentId).toBe(ScreensService.contentIdentityIdOf(full.payload));
    expect(identity.nextBoundaryAt).toEqual(full.nextBoundaryAt);
  }

  // ── (c) parameterized arm-equivalence over every resolver arm ──

  const scenarios: Array<{
    name: string;
    opts: HarnessOpts;
    expectKind: string | null;
  }> = [
    {
      name: 'screen missing',
      opts: { screen: null },
      expectKind: null,
    },
    {
      name: 'disabled screen (sleep blank)',
      opts: {
        screen: makeScreen({
          enabled: false,
          emergencyOverrideUrl: 'https://example.com/alert',
        }),
      },
      expectKind: 'sleep',
    },
    {
      name: 'moderation-disabled screen (sleep blank)',
      opts: {
        screen: makeScreen({
          moderationDisabledAt: new Date('2026-07-01T00:00:00Z'),
          emergencyOverrideUrl: 'https://example.com/alert',
        }),
      },
      expectKind: 'sleep',
    },
    {
      name: 'suspended org (sleep blank)',
      opts: {
        screen: makeScreen({
          emergencyOverrideUrl: 'https://example.com/alert',
        }),
        org: {
          id: ORG,
          suspendedAt: new Date('2026-07-01T00:00:00Z'),
          settings: {},
        },
      },
      expectKind: 'sleep',
    },
    {
      name: 'active URL alert (livestream arm)',
      opts: {
        screen: makeScreen({ emergencyOverrideAlertId: 'alert-1' }),
        alert: activeAlert({
          contentKind: AlertContentKind.URL,
          contentUrl: 'https://alerts.example/cap',
        }),
      },
      expectKind: 'livestream',
    },
    {
      name: 'active MEDIA alert (livestream arm, media URL id)',
      opts: {
        screen: makeScreen({ emergencyOverrideAlertId: 'alert-1' }),
        alert: activeAlert({
          contentKind: AlertContentKind.MEDIA,
          contentMediaUrl: 'https://cdn.example/alert.mp4',
          contentWithSound: true,
        }),
      },
      expectKind: 'livestream',
    },
    {
      name: 'active DESIGN alert (design arm, alert id as designId)',
      opts: {
        screen: makeScreen({ emergencyOverrideAlertId: 'alert-1' }),
        alert: activeAlert({ contentKind: AlertContentKind.DESIGN }),
      },
      expectKind: 'design',
    },
    {
      name: 'stale alert pointer falls through to the URL override',
      opts: {
        screen: makeScreen({
          emergencyOverrideAlertId: 'alert-1',
          emergencyOverrideUrl: 'https://example.com/panic',
        }),
        alert: activeAlert({ status: AlertStatus.CLEARED }),
      },
      expectKind: 'livestream',
    },
    {
      name: 'single-screen URL emergency override',
      opts: {
        screen: makeScreen({
          emergencyOverrideUrl: 'https://example.com/panic',
        }),
      },
      expectKind: 'livestream',
    },
    {
      name: 'winning SLEEP schedule',
      opts: {
        screen: makeScreen({ currentPlaylistId: 'pl-cur' }),
        candidates: [{ id: 'sched-sleep' }],
        resolveActive: {
          winning: {
            id: 'sched-sleep',
            contentType: ScheduleContentType.SLEEP,
            contentId: '00000000-0000-0000-0000-000000000000',
          },
          nextBoundaryAt: BOUNDARY,
        },
        resolvableIds: ['pl-cur'],
      },
      expectKind: 'sleep',
    },
    {
      name: 'winning livestream schedule',
      opts: {
        screen: makeScreen(),
        candidates: [{ id: 'sched-live' }],
        resolveActive: {
          winning: {
            id: 'sched-live',
            contentType: ScheduleContentType.LIVESTREAM,
            contentId: 'https://stream.example/live.m3u8',
          },
          nextBoundaryAt: BOUNDARY,
        },
      },
      expectKind: 'livestream',
    },
    {
      name: 'winning playlist schedule',
      opts: {
        screen: makeScreen(),
        candidates: [{ id: 'sched-pl' }],
        resolveActive: {
          winning: {
            id: 'sched-pl',
            contentType: ScheduleContentType.PLAYLIST,
            contentId: 'pl-sched',
          },
          nextBoundaryAt: BOUNDARY,
        },
        resolvableIds: ['pl-sched'],
      },
      expectKind: 'playlist',
    },
    {
      name: 'winning playlist schedule with a MISSING playlist row falls to currentPlaylistId',
      opts: {
        screen: makeScreen({ currentPlaylistId: 'pl-cur' }),
        candidates: [{ id: 'sched-pl' }],
        resolveActive: {
          winning: {
            id: 'sched-pl',
            contentType: ScheduleContentType.PLAYLIST,
            contentId: 'pl-gone',
          },
          nextBoundaryAt: BOUNDARY,
        },
        resolvableIds: ['pl-cur'],
      },
      expectKind: 'playlist',
    },
    {
      name: 'currentPlaylistId fallback',
      opts: {
        screen: makeScreen({ currentPlaylistId: 'pl-cur' }),
        resolvableIds: ['pl-cur'],
      },
      expectKind: 'playlist',
    },
    {
      name: 'currentPlaylistId pointing at a missing playlist → nothing',
      opts: {
        screen: makeScreen({ currentPlaylistId: 'pl-gone' }),
      },
      expectKind: null,
    },
    {
      name: 'nothing assigned',
      opts: { screen: makeScreen() },
      expectKind: null,
    },
  ];

  it.each(scenarios)(
    'identity tuple ≡ full resolver tuple: $name',
    async ({ opts, expectKind }) => {
      const h = makeHarness(opts);
      await expectIdentityMatchesFull(h, expectKind);
    },
  );

  // ── (a) identity phase loads no playlist / composition content ──

  it('identity phase never calls resolveForPlayer — the playlist arm uses an id-only row probe', async () => {
    const h = makeHarness({
      screen: makeScreen({ currentPlaylistId: 'pl-cur' }),
      resolvableIds: ['pl-cur'],
    });

    const identity = await h.svc.resolveContentIdentityForScreen(ORG, SID);

    expect(identity.contentKind).toBe('playlist');
    expect(identity.contentId).toBe('pl-cur');
    // The heavy loader was never touched…
    expect(h.resolveForPlayer).not.toHaveBeenCalled();
    // …while the cheap inputs still were: screen row, org row, candidates,
    // and the id-only playlist probe (select: { id: true }).
    expect(h.screenFindOne).toHaveBeenCalledTimes(1);
    expect(h.findById).toHaveBeenCalledTimes(1);
    expect(h.findCandidates).toHaveBeenCalledTimes(1);
    expect(h.managerFindOne).toHaveBeenCalledTimes(1);
    const [, probeOpts] = h.managerFindOne.mock.calls[0] as [
      unknown,
      { where: { id: string }; select: { id: boolean } },
    ];
    expect(probeOpts.where.id).toBe('pl-cur');
    expect(probeOpts.where).toEqual({ id: 'pl-cur', organizationId: ORG });
    expect(probeOpts.select).toEqual({ id: true });
  });

  it('full phase still resolves the whole playlist graph via resolveForPlayer', async () => {
    const h = makeHarness({
      screen: makeScreen({ currentPlaylistId: 'pl-cur' }),
      resolvableIds: ['pl-cur'],
    });

    const full = await h.svc.resolveActiveContentForScreen(ORG, SID);

    expect(full.payload?.kind).toBe('playlist');
    if (full.payload?.kind === 'playlist') {
      expect(full.payload.playlist?.id).toBe('pl-cur');
      expect(full.payload.playlistName).toBe('Loop pl-cur');
    }
    expect(h.resolveForPlayer).toHaveBeenCalledTimes(1);
    expect(h.resolveForPlayer).toHaveBeenCalledWith(ORG, 'pl-cur');
    expect(h.managerFindOne).not.toHaveBeenCalled();
  });

  // ── org-row reuse: the suspension-check load feeds the timezone lookup ──

  it('loads the org ONCE per resolve even when schedule candidates need the timezone', async () => {
    const h = makeHarness({
      screen: makeScreen(),
      org: { id: ORG, suspendedAt: null, settings: { timezone: 'Europe/Amsterdam' } },
      candidates: [{ id: 'sched-live' }],
      resolveActive: {
        winning: {
          id: 'sched-live',
          contentType: ScheduleContentType.LIVESTREAM,
          contentId: 'https://stream.example/live.m3u8',
        },
        nextBoundaryAt: BOUNDARY,
      },
    });

    await h.svc.resolveActiveContentForScreen(ORG, SID);

    // Previously: one findById for the suspension check + one inside
    // resolveOrgTimeZone. Now the first load is reused.
    expect(h.findById).toHaveBeenCalledTimes(1);
    // …and the reused row's timezone reached the schedule resolver.
    expect(h.resolveActive).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(Date),
      'Europe/Amsterdam',
    );
  });

  it('a preloaded org row (ticker path) removes the org lookup entirely, in both phases', async () => {
    const h = makeHarness({
      screen: makeScreen({ currentPlaylistId: 'pl-cur' }),
      candidates: [{ id: 'sched-x' }],
      resolvableIds: ['pl-cur'],
    });
    const preloaded = {
      id: ORG,
      suspendedAt: null,
      settings: { timezone: 'Europe/Amsterdam' },
    } as unknown as Organization;

    await h.svc.resolveContentIdentityForScreen(ORG, SID, { org: preloaded });
    await h.svc.resolveActiveContentForScreen(ORG, SID, { org: preloaded });

    expect(h.findById).not.toHaveBeenCalled();
    expect(h.resolveActive).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(Date),
      'Europe/Amsterdam',
    );
  });

  it('ignores a preloaded org whose id does not match orgId (tenant isolation)', async () => {
    const h = makeHarness({ screen: makeScreen() });
    const foreignOrg = {
      id: 'org-OTHER',
      suspendedAt: new Date('2026-07-01T00:00:00Z'),
      settings: {},
    } as unknown as Organization;

    const full = await h.svc.resolveActiveContentForScreen(ORG, SID, {
      org: foreignOrg,
    });

    // The foreign row was NOT trusted: the real org (not suspended) was
    // looked up, so no blackout.
    expect(h.findById).toHaveBeenCalledTimes(1);
    expect(full.payload).toBeNull();
  });

  // ── (e) fail-open suspension semantics preserved in both phases ──

  it('fails OPEN in BOTH phases when the org lookup throws (never blanks a healthy fleet)', async () => {
    const h = makeHarness({
      screen: makeScreen({ currentPlaylistId: 'pl-cur' }),
      org: 'throws',
      resolvableIds: ['pl-cur'],
    });

    const full = await h.svc.resolveActiveContentForScreen(ORG, SID);
    const identity = await h.svc.resolveContentIdentityForScreen(ORG, SID);

    expect(full.payload?.kind).toBe('playlist');
    expect(identity.contentKind).toBe('playlist');
    expect(identity.contentId).toBe('pl-cur');
  });
});
