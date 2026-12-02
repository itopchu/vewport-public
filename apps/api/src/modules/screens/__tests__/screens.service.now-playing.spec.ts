import { AlertContentKind, AlertStatus, ScreenOrientation, ScreenStatus } from '@vewport/shared-types';
import type {
  PlayerPlayheadSample,
  ResolvedPlaylist,
  ResolvedPlaylistItem,
  ScreenContentPayload,
  ScreenMetadata,
  TransitionConfig,
} from '@vewport/shared-types';
import { Screen } from '../entities/screen.entity';
import type {
  ScreenPresenceBeat,
  ScreenPresenceService,
} from '../gateways/screen-presence.service';
import { ScreensService } from '../screens.service';

/**
 * getNowPlaying — playhead surfacing (deferred Sprint 4.1 follow-up +
 * the Phase 3.3 remainder's presence-first read).
 *
 * The player's heartbeat lands a `PlayerPlayheadSample` in the Redis
 * presence beat (Phase 3.3 remainder); getNowPlaying reads it presence-FIRST
 * and folds it into the ScreenNowPlaying snapshot when — and only when — the
 * sample is FRESH (server-stamped `lastSeenAt` within the 65s gate, never
 * the sample's player-clock `lastAdvanceAtMs`) and its `itemId` still
 * CORRELATES with the resolved playlist. A present beat is authoritative
 * INCLUDING its null-playhead tombstone; the legacy `metadata.playhead`
 * fossil + DB `lastSeenAt` is the fallback for an ABSENT record (pre-deploy
 * row / Redis flush) or a Redis error (fail open → historical DB behavior).
 * Everything else must degrade to the historical index-0 anchor with
 * `playhead: null` — a fossil/tombstone/mismatch can never surface as a
 * live position.
 *
 * Clock discipline (FX3b): `positionSec` is advanced to RESPONSE time on the
 * server clock — `elapsedMs` plus the sample's age since `lastSeenAt`,
 * clamped at a bounded item duration — so the wire position is
 * ready-to-render and clients never do clock math against `reportedAt`.
 * Time is frozen per test (`jest.setSystemTime`) so the age advance is
 * deterministic.
 *
 * `findOne` and `resolveActiveContentForScreen` are spied per test — the
 * value here is the mapping/gating logic, not the resolver or Postgres.
 * The metadata-path tests construct the service WITHOUT a presence stub
 * (the `@Optional()` production fallback), which IS the fallback coverage.
 */
describe('ScreensService — getNowPlaying playhead surfacing', () => {
  const ORG = 'org-1';
  const SCREEN_ID = '11111111-1111-4111-8111-111111111111';
  /** Frozen "server now" — every lastSeenAt below is relative to this. */
  const NOW = new Date('2026-07-16T12:00:00.000Z');

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function buildScreen(overrides: Partial<Screen> = {}): Screen {
    const s = new Screen();
    s.id = overrides.id ?? SCREEN_ID;
    s.organizationId = overrides.organizationId ?? ORG;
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
    s.currentPlaylistId = overrides.currentPlaylistId ?? 'pl-1';
    s.emergencyOverrideUrl = overrides.emergencyOverrideUrl ?? null;
    s.emergencyOverrideAlertId = overrides.emergencyOverrideAlertId ?? null;
    s.metadata = overrides.metadata ?? {};
    s.createdAt = overrides.createdAt ?? new Date('2026-07-01T00:00:00.000Z');
    s.updatedAt = overrides.updatedAt ?? new Date('2026-07-01T00:00:00.000Z');
    return s;
  }

  function makeService(
    presence?: Partial<ScreenPresenceService>,
    screenRepo: unknown = {},
    alertRepo: unknown = {},
  ): ScreensService {
    return new ScreensService(
      screenRepo as never, // screenRepo — findOne/resolve are spied below
      {} as never, // videoWallRepo
      {} as never, // organizations
      {} as never, // sites
      {} as never, // pairing
      {} as never, // gateway
      {} as never, // playlistsLookup
      {} as never, // schedulesLookup (never consulted — scheduleId stays null)
      {} as never, // scheduleResolver
      {} as never, // scheduleTicker
      {} as never, // auditLog
      {} as never, // playerConfigBuilder
      {} as never, // recorderTokens
      {} as never, // previewRecordings
      {} as never, // storageUsage
      {} as never, // screenRecordingQueue
      {} as never, // config
      alertRepo as never, // alertRepo (P2)
      undefined, // pairingBurstAlert (@Optional)
      undefined, // screenQuota (@Optional)
      presence as ScreenPresenceService | undefined, // presence (@Optional, Phase 3.3 remainder)
    );
  }

  function item(
    id: string,
    name: string,
    durationSeconds: number | null,
  ): ResolvedPlaylistItem {
    return {
      id,
      compositionId: `comp-${id}`,
      composition: {
        id: `comp-${id}`,
        name,
      } as ResolvedPlaylistItem['composition'],
      durationSeconds,
      transition: {} as TransitionConfig,
      advance: null,
    };
  }

  const ITEMS: ResolvedPlaylistItem[] = [
    item('item-1', 'Welcome', 10),
    item('item-2', 'Menu', 120),
    item('item-3', 'Promo', null),
  ];

  function playlistPayload(
    items: ResolvedPlaylistItem[] = ITEMS,
  ): ScreenContentPayload {
    const playlist = {
      id: 'pl-1',
      name: 'Morning loop',
      defaults: { durationSeconds: 10, transition: {} as TransitionConfig },
      items,
    } as unknown as ResolvedPlaylist;
    return {
      kind: 'playlist',
      playlist,
      playlistId: 'pl-1',
      playlistName: 'Morning loop',
      assignedAt: '2026-07-16T12:00:00.000Z',
      reason: 'assigned',
    };
  }

  function sample(
    overrides: Partial<PlayerPlayheadSample> = {},
  ): PlayerPlayheadSample {
    return {
      itemId: 'item-2',
      index: 1,
      elapsedMs: 43_000,
      lastAdvanceAtMs: 1_700_000_000_000,
      ...overrides,
    };
  }

  function setup(
    screen: Screen,
    payload: ScreenContentPayload | null,
    presence?: Partial<ScreenPresenceService>,
    alertRepo?: unknown,
  ): ScreensService {
    const svc = makeService(presence, {}, alertRepo);
    jest.spyOn(svc, 'findOne').mockResolvedValue(screen);
    jest.spyOn(svc, 'resolveActiveContentForScreen').mockResolvedValue({
      payload,
      scheduleId: null,
      nextBoundaryAt: null,
    });
    return svc;
  }

  function presenceStub(
    beat: ScreenPresenceBeat | null | Error,
  ): { readBeat: jest.Mock } {
    return {
      readBeat:
        beat instanceof Error
          ? jest.fn().mockRejectedValue(beat)
          : jest.fn().mockResolvedValue(beat),
    };
  }

  it('folds a FRESH, index-matching sample and advances positionSec by the sample age', async () => {
    // Sample beat 5s ago at 43s elapsed → served position is 48s.
    const lastSeenAt = new Date(NOW.getTime() - 5_000);
    const screen = buildScreen({
      lastSeenAt,
      metadata: { playhead: sample() } as ScreenMetadata,
    });
    const svc = setup(screen, playlistPayload());

    const result = await svc.getNowPlaying(ORG, SCREEN_ID);

    expect(result.source).toBe('playlist');
    expect(result.totalItems).toBe(3);
    expect(result.currentItemIndex).toBe(1);
    expect(result.currentCompositionId).toBe('comp-item-2');
    expect(result.currentCompositionName).toBe('Menu');
    expect(result.playhead).toEqual({
      itemIndex: 1,
      positionSec: 48,
      durationSec: 120,
      reportedAt: lastSeenAt.toISOString(),
    });
  });

  it('serves the raw elapsed when the sample has zero age (beat at response time)', async () => {
    const lastSeenAt = new Date(NOW.getTime());
    const screen = buildScreen({
      lastSeenAt,
      metadata: { playhead: sample() } as ScreenMetadata,
    });
    const svc = setup(screen, playlistPayload());

    const result = await svc.getNowPlaying(ORG, SCREEN_ID);

    expect(result.playhead).toEqual({
      itemIndex: 1,
      positionSec: 43,
      durationSec: 120,
      reportedAt: lastSeenAt.toISOString(),
    });
  });

  it('clamps the age-advanced position at a bounded item duration (never overshoots)', async () => {
    // 118s elapsed + 5s age = 123s raw, but item-2 is 120s long → parks at 120.
    const lastSeenAt = new Date(NOW.getTime() - 5_000);
    const screen = buildScreen({
      lastSeenAt,
      metadata: { playhead: sample({ elapsedMs: 118_000 }) } as ScreenMetadata,
    });
    const svc = setup(screen, playlistPayload());

    const result = await svc.getNowPlaying(ORG, SCREEN_ID);

    expect(result.playhead).toEqual({
      itemIndex: 1,
      positionSec: 120,
      durationSec: 120,
      reportedAt: lastSeenAt.toISOString(),
    });
  });

  it('rounds the advanced position and passes a null (unbounded) duration through unclamped', async () => {
    // 7.4s elapsed + 1s age = 8.4s → rounds to 8; null duration → no clamp.
    const lastSeenAt = new Date(NOW.getTime() - 1_000);
    const screen = buildScreen({
      lastSeenAt,
      metadata: {
        playhead: sample({ itemId: 'item-3', index: 2, elapsedMs: 7_400 }),
      } as ScreenMetadata,
    });
    const svc = setup(screen, playlistPayload());

    const result = await svc.getNowPlaying(ORG, SCREEN_ID);

    expect(result.playhead).toEqual({
      itemIndex: 2,
      positionSec: 8,
      durationSec: null,
      reportedAt: lastSeenAt.toISOString(),
    });
  });

  it('falls back to findIndex when the playlist was reordered since the beat', async () => {
    // The sample says index 0, but item-2 now lives at index 1.
    const lastSeenAt = new Date(Date.now() - 5_000);
    const screen = buildScreen({
      lastSeenAt,
      metadata: { playhead: sample({ index: 0 }) } as ScreenMetadata,
    });
    const svc = setup(screen, playlistPayload());

    const result = await svc.getNowPlaying(ORG, SCREEN_ID);

    expect(result.currentItemIndex).toBe(1);
    expect(result.currentCompositionId).toBe('comp-item-2');
    expect(result.playhead?.itemIndex).toBe(1);
  });

  it('degrades to the index-0 anchor when the reported item was deleted', async () => {
    const screen = buildScreen({
      lastSeenAt: new Date(Date.now() - 5_000),
      metadata: {
        playhead: sample({ itemId: 'item-gone', index: 1 }),
      } as ScreenMetadata,
    });
    const svc = setup(screen, playlistPayload());

    const result = await svc.getNowPlaying(ORG, SCREEN_ID);

    expect(result.currentItemIndex).toBe(0);
    expect(result.currentCompositionId).toBe('comp-item-1');
    expect(result.playhead).toBeNull();
  });

  it('nulls the playhead when the last heartbeat is older than the 65s gate', async () => {
    const screen = buildScreen({
      lastSeenAt: new Date(Date.now() - 120_000),
      metadata: { playhead: sample() } as ScreenMetadata,
    });
    const svc = setup(screen, playlistPayload());

    const result = await svc.getNowPlaying(ORG, SCREEN_ID);

    expect(result.playhead).toBeNull();
    expect(result.currentItemIndex).toBe(0);
    expect(result.currentCompositionId).toBe('comp-item-1');
  });

  it('nulls the playhead when the screen has never been seen (lastSeenAt null)', async () => {
    const screen = buildScreen({
      lastSeenAt: null,
      metadata: { playhead: sample() } as ScreenMetadata,
    });
    const svc = setup(screen, playlistPayload());

    const result = await svc.getNowPlaying(ORG, SCREEN_ID);

    expect(result.playhead).toBeNull();
    expect(result.currentItemIndex).toBe(0);
  });

  it.each<[label: string, metadata: ScreenMetadata]>([
    ['explicit null tombstone', { playhead: null }],
    ['absent key (pre-Sprint-4.1 player)', {}],
    [
      'malformed junk',
      { playhead: { itemId: 5, index: 'x', elapsedMs: 'y' } },
    ],
    ['non-finite numbers', { playhead: sample({ elapsedMs: Number.NaN }) }],
  ])(
    'the narrowing guard rejects %s — playhead null, anchor kept',
    async (_label, metadata) => {
      const screen = buildScreen({
        lastSeenAt: new Date(Date.now() - 5_000),
        metadata,
      });
      const svc = setup(screen, playlistPayload());

      const result = await svc.getNowPlaying(ORG, SCREEN_ID);

      expect(result.playhead).toBeNull();
      expect(result.currentItemIndex).toBe(0);
      expect(result.currentCompositionId).toBe('comp-item-1');
    },
  );

  it('leaves playhead null on a non-playlist arm even with a fresh sample fossil', async () => {
    const screen = buildScreen({
      lastSeenAt: new Date(Date.now() - 5_000),
      metadata: { playhead: sample() } as ScreenMetadata,
    });
    const svc = setup(screen, {
      kind: 'design',
      design: null,
      designId: 'design-1',
      designName: 'Poster',
      assignedAt: '2026-07-16T12:00:00.000Z',
      reason: 'assigned',
    });

    const result = await svc.getNowPlaying(ORG, SCREEN_ID);

    expect(result.source).toBe('design');
    expect(result.playhead).toBeNull();
    expect(result.currentItemIndex).toBeNull();
  });

  it.each([AlertContentKind.DESIGN, AlertContentKind.URL, AlertContentKind.MEDIA])('labels an active %s broadcast as emergency content', async kind => {
    const alertRepo = { findOne: jest.fn().mockResolvedValue({ id: 'alert-1', organizationId: ORG, status: AlertStatus.ACTIVE, contentKind: kind, contentUrl: 'https://example.com/takeover', contentMediaUrl: 'https://example.com/takeover.mp4' }) };
    const payload: ScreenContentPayload = kind === AlertContentKind.DESIGN
      ? { kind: 'design', design: null, designId: 'alert-1', designName: 'Emergency', assignedAt: NOW.toISOString(), reason: 'assigned' }
      : { kind: 'livestream', url: kind === AlertContentKind.URL ? 'https://example.com/takeover' : 'https://example.com/takeover.mp4', assignedAt: NOW.toISOString(), reason: 'assigned' };
    const svc = setup(buildScreen({ emergencyOverrideAlertId: 'alert-1' }), payload, undefined, alertRepo);
    expect((await svc.getNowPlaying(ORG, SCREEN_ID)).source).toBe('emergency-override');
    expect(alertRepo.findOne).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'alert-1', organizationId: ORG } }));
  });

  it.each([AlertStatus.CLEARED, AlertStatus.ACTIVE])('does not label ordinary content from a %s or mismatched alert pointer as emergency', async status => {
    const alertRepo = { findOne: jest.fn().mockResolvedValue({ id: 'alert-1', organizationId: ORG, status, contentKind: AlertContentKind.DESIGN }) };
    const svc = setup(buildScreen({ emergencyOverrideAlertId: 'alert-1' }), {
      kind: 'design', design: null, designId: 'ordinary-design', designName: 'Poster', assignedAt: NOW.toISOString(), reason: 'assigned',
    }, undefined, alertRepo);
    expect((await svc.getNowPlaying(ORG, SCREEN_ID)).source).toBe('design');
  });

  it('does not read alert storage when the screen has no alert pointer', async () => {
    const alertRepo = { findOne: jest.fn() };
    const svc = setup(buildScreen(), playlistPayload(), undefined, alertRepo);
    expect((await svc.getNowPlaying(ORG, SCREEN_ID)).source).toBe('playlist');
    expect(alertRepo.findOne).not.toHaveBeenCalled();
  });

  it('keeps playhead null for an empty playlist', async () => {
    const screen = buildScreen({
      lastSeenAt: new Date(Date.now() - 5_000),
      metadata: { playhead: sample() } as ScreenMetadata,
    });
    const svc = setup(screen, playlistPayload([]));

    const result = await svc.getNowPlaying(ORG, SCREEN_ID);

    expect(result.totalItems).toBe(0);
    expect(result.currentItemIndex).toBeNull();
    expect(result.playhead).toBeNull();
  });

  describe('presence-first read (Phase 3.3 remainder)', () => {
    function beat(overrides: Partial<ScreenPresenceBeat> = {}): ScreenPresenceBeat {
      return {
        lastSeenAt: new Date(NOW.getTime() - 5_000).toISOString(),
        status: 'online',
        beats: 7,
        playhead: sample(),
        ...overrides,
      };
    }

    it('prefers the presence beat over a conflicting metadata fossil', async () => {
      // The fossil says item-1@0s; presence says item-2@43s and wins.
      const screen = buildScreen({
        lastSeenAt: new Date(NOW.getTime() - 120_000), // DB long stale — must not matter
        metadata: {
          playhead: sample({ itemId: 'item-1', index: 0, elapsedMs: 0 }),
        } as ScreenMetadata,
      });
      const presence = presenceStub(beat());
      const svc = setup(screen, playlistPayload(), presence);

      const result = await svc.getNowPlaying(ORG, SCREEN_ID);

      expect(presence.readBeat).toHaveBeenCalledWith(ORG, SCREEN_ID);
      expect(result.currentItemIndex).toBe(1);
      expect(result.playhead).toEqual({
        itemIndex: 1,
        positionSec: 48, // 43s elapsed + 5s presence-beat age
        durationSec: 120,
        reportedAt: beat().lastSeenAt,
      });
    });

    it('treats a present beat as authoritative: its null-playhead tombstone does NOT fall back to the fossil', async () => {
      const screen = buildScreen({
        lastSeenAt: new Date(NOW.getTime() - 5_000),
        metadata: { playhead: sample() } as ScreenMetadata, // fresh-looking fossil
      });
      const svc = setup(screen, playlistPayload(), presenceStub(beat({ playhead: null })));

      const result = await svc.getNowPlaying(ORG, SCREEN_ID);

      expect(result.playhead).toBeNull();
      expect(result.currentItemIndex).toBe(0);
    });

    it('gates presence freshness on the BEAT lastSeenAt (a stale beat degrades to the anchor)', async () => {
      const screen = buildScreen({ lastSeenAt: new Date(NOW.getTime()) });
      const svc = setup(
        screen,
        playlistPayload(),
        presenceStub(
          beat({ lastSeenAt: new Date(NOW.getTime() - 120_000).toISOString() }),
        ),
      );

      const result = await svc.getNowPlaying(ORG, SCREEN_ID);

      expect(result.playhead).toBeNull();
      expect(result.currentItemIndex).toBe(0);
    });

    it('falls back to the metadata fossil when the presence record is ABSENT (pre-deploy row / Redis flush)', async () => {
      const lastSeenAt = new Date(NOW.getTime() - 5_000);
      const screen = buildScreen({
        lastSeenAt,
        metadata: { playhead: sample() } as ScreenMetadata,
      });
      const svc = setup(screen, playlistPayload(), presenceStub(null));

      const result = await svc.getNowPlaying(ORG, SCREEN_ID);

      expect(result.playhead).toEqual({
        itemIndex: 1,
        positionSec: 48,
        durationSec: 120,
        reportedAt: lastSeenAt.toISOString(),
      });
    });

    it('fails OPEN to the metadata fossil on a Redis error (historical DB behavior)', async () => {
      const lastSeenAt = new Date(NOW.getTime() - 5_000);
      const screen = buildScreen({
        lastSeenAt,
        metadata: { playhead: sample() } as ScreenMetadata,
      });
      const svc = setup(
        screen,
        playlistPayload(),
        presenceStub(new Error('redis gone')),
      );

      const result = await svc.getNowPlaying(ORG, SCREEN_ID);

      expect(result.playhead).toEqual({
        itemIndex: 1,
        positionSec: 48,
        durationSec: 120,
        reportedAt: lastSeenAt.toISOString(),
      });
    });
  });

  describe('single screen SELECT (Performance Plan 4.2 dedup)', () => {
    it('getNowPlaying hands its findOne row to the resolver as a preloaded screen', async () => {
      const screen = buildScreen();
      const svc = setup(screen, playlistPayload());

      await svc.getNowPlaying(ORG, SCREEN_ID);

      expect(svc.resolveActiveContentForScreen).toHaveBeenCalledWith(
        ORG,
        SCREEN_ID,
        { screen },
      );
    });

    it('the resolver core reuses a matching preloaded screen — screenRepo.findOne is never called', async () => {
      const repoFindOne = jest.fn();
      // enabled:false short-circuits the core to the sleep arm, so no other
      // collaborator is touched — perfect for isolating the SELECT count.
      const screen = buildScreen({ enabled: false });
      const svc = makeService(undefined, { findOne: repoFindOne });

      const resolved = await svc.resolveActiveContentForScreen(ORG, SCREEN_ID, {
        screen,
      });

      expect(repoFindOne).not.toHaveBeenCalled();
      expect(resolved.payload).toEqual(
        expect.objectContaining({ kind: 'sleep' }),
      );
    });

    it('a preloaded screen with a MISMATCHED identity is ignored (tenant isolation — the org-scoped lookup runs)', async () => {
      const foreign = buildScreen({
        enabled: false,
        organizationId: 'other-org',
      });
      const repoFindOne = jest.fn().mockResolvedValue(null);
      const svc = makeService(undefined, { findOne: repoFindOne });

      const resolved = await svc.resolveActiveContentForScreen(ORG, SCREEN_ID, {
        screen: foreign,
      });

      expect(repoFindOne).toHaveBeenCalledWith({
        where: { id: SCREEN_ID, organizationId: ORG },
      });
      expect(resolved.payload).toBeNull();
    });
  });
});
