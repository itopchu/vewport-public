import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type { DataSource, Repository } from 'typeorm';
import type { PlaylistItemAdvance, ResolvedComposition } from '@vewport/shared-types';
import type { EnvConfig } from '../../../config/app.config';
import type { CompositionsService } from '../../compositions/compositions.service';
import type { Design } from '../../designs/entities/design.entity';
import type { ScreensService } from '../../screens/screens.service';
import { PlaylistItem } from '../entities/playlist-item.entity';
import { Playlist } from '../entities/playlist.entity';
import { PlaylistsService } from '../playlists.service';

/**
 * PLAYLIST ADVANCE CONDITIONS — service-level persistence + resolver invariant.
 *
 * No real DB: every dependency is a hand-rolled stub. The assertions cover:
 *  - addItem persists `dto.advance` (and treats omitted as null);
 *  - updateItem persists an advance, and an explicit null clears it while
 *    undefined leaves it unchanged;
 *  - resolveForPlayer ALWAYS populates `durationSeconds` (the safety net) and
 *    passes `advance` through for every mode — including a non-duration mode
 *    where the per-item duration override is null (the playlist default fills
 *    the net), proving an onEnd/replays item never resolves to a null timer.
 */

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const PLAYLIST_ID = '33333333-3333-4333-8333-333333333333';
const COMPOSITION_ID = '22222222-2222-4222-8222-222222222222';

function makeComposition(): ResolvedComposition {
  return {
    id: COMPOSITION_ID,
    name: 'comp',
    canvasW: 1920,
    canvasH: 1080,
    backgroundColor: null,
    placements: [],
    audioTrack: null,
  };
}

interface Harness {
  service: PlaylistsService;
  itemRepo: { create: jest.Mock; save: jest.Mock; find: jest.Mock; findOne: jest.Mock };
  playlistRepo: { findOne: jest.Mock; update: jest.Mock };
  compositions: {
    findOne: jest.Mock;
    resolveForPlayer: jest.Mock;
    resolveManyForPlayer: jest.Mock;
  };
  savedItems: PlaylistItem[];
}

/** Per-id outcome shape mirrored from `CompositionsService.resolveManyForPlayer`. */
type StubOutcome = { ok: true; composition: ResolvedComposition } | { ok: false; error: Error };

function makeHarness(opts?: {
  /** Existing item returned by itemRepo.findOne (for updateItem). */
  existingItem?: Partial<PlaylistItem>;
  /** Items returned by itemRepo.find (for resolveForPlayer / recomputeTotals). */
  items?: Array<Partial<PlaylistItem>>;
  /** Playlist defaults used by resolveForPlayer. */
  defaultDurationSeconds?: number;
}): Harness {
  const savedItems: PlaylistItem[] = [];

  const itemRepo = {
    // create() just echoes the entity-shaped object.
    create: jest.fn((entity: Partial<PlaylistItem>): PlaylistItem => entity as PlaylistItem),
    save: jest.fn(async (item: PlaylistItem): Promise<PlaylistItem> => {
      const persisted = { ...item, id: item.id ?? 'item-1' } as PlaylistItem;
      savedItems.push(persisted);
      return persisted;
    }),
    find: jest.fn(async (): Promise<PlaylistItem[]> => (opts?.items ?? []) as PlaylistItem[]),
    findOne: jest.fn(
      async (): Promise<PlaylistItem | null> =>
        (opts?.existingItem as PlaylistItem | undefined) ?? null,
    ),
    // For addItem's position query.
    createQueryBuilder: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getRawOne: jest.fn(async (): Promise<{ next: string }> => ({ next: '0' })),
    })),
  };

  const playlistRepo = {
    findOne: jest.fn(
      async (): Promise<Playlist> =>
        ({
          id: PLAYLIST_ID,
          organizationId: ORG_ID,
          name: 'pl',
          // Persisted playlists always carry a createdAt (the global-clock
          // sync anchor); the fixture must too.
          createdAt: new Date('2024-01-01T00:00:00.000Z'),
          defaults: {
            itemDurationSeconds: opts?.defaultDurationSeconds ?? 10,
            transition: { type: 'fade', durationMs: 400 },
          },
        }) as unknown as Playlist,
    ),
    update: jest.fn(async (): Promise<void> => undefined),
  };

  const compositions = {
    findOne: jest.fn(async (): Promise<{ id: string }> => ({ id: COMPOSITION_ID })),
    resolveForPlayer: jest.fn(
      async (_orgId: string, _id: string, _options?: unknown): Promise<ResolvedComposition> =>
        makeComposition(),
    ),
    // Batch form (Performance Plan 3.4) — the service resolves playlist items
    // through this. The stub funnels each distinct id through the single
    // resolveForPlayer mock (options included) so per-test overrides of that
    // mock keep driving the resolved output.
    resolveManyForPlayer: jest.fn(
      async (
        orgId: string,
        ids: string[],
        options?: unknown,
      ): Promise<Map<string, StubOutcome>> => {
        const out = new Map<string, StubOutcome>();
        for (const id of Array.from(new Set(ids))) {
          try {
            const composition = (await compositions.resolveForPlayer(
              orgId,
              id,
              options,
            )) as ResolvedComposition;
            out.set(id, { ok: true, composition });
          } catch (error: unknown) {
            const err = error instanceof Error ? error : new Error(String(error));
            out.set(id, { ok: false, error: err });
          }
        }
        return out;
      },
    ),
  };

  const screensService = {
    notifyPlaylistUpdated: jest.fn(async (): Promise<void> => undefined),
    findScreenIdsByPlaylistId: jest.fn(async (): Promise<string[]> => []),
  } as unknown as ScreensService;

  const config = {
    get: jest.fn((): boolean => false),
  } as unknown as ConfigService<EnvConfig, true>;

  const service = new PlaylistsService(
    playlistRepo as unknown as Repository<Playlist>,
    itemRepo as unknown as Repository<PlaylistItem>,
    {} as unknown as Repository<Design>,
    {} as unknown as DataSource,
    screensService,
    compositions as unknown as CompositionsService,
    config,
    {} as never, // mediaRepo (P3)
  );

  return { service, itemRepo, playlistRepo, compositions, savedItems };
}

describe('PlaylistsService advance persistence', () => {
  const onEnd: PlaylistItemAdvance = { mode: 'onEnd', durationSeconds: 30 };

  it('addItem persists the advance policy', async () => {
    const h = makeHarness();
    await h.service.addItem(ORG_ID, PLAYLIST_ID, {
      compositionId: COMPOSITION_ID,
      advance: onEnd,
    } as never);
    expect(h.savedItems[0]?.advance).toEqual(onEnd);
  });

  it('addItem defaults advance to null when omitted (legacy duration behaviour)', async () => {
    const h = makeHarness();
    await h.service.addItem(ORG_ID, PLAYLIST_ID, {
      compositionId: COMPOSITION_ID,
    } as never);
    expect(h.savedItems[0]?.advance).toBeNull();
  });

  it('updateItem sets the advance policy', async () => {
    const h = makeHarness({
      existingItem: { id: 'item-1', playlistId: PLAYLIST_ID, advance: null },
    });
    await h.service.updateItem(ORG_ID, PLAYLIST_ID, 'item-1', {
      advance: onEnd,
    } as never);
    expect(h.savedItems[0]?.advance).toEqual(onEnd);
  });

  it('updateItem with explicit null clears the advance policy', async () => {
    const h = makeHarness({
      existingItem: { id: 'item-1', playlistId: PLAYLIST_ID, advance: onEnd },
    });
    await h.service.updateItem(ORG_ID, PLAYLIST_ID, 'item-1', {
      advance: null,
    } as never);
    expect(h.savedItems[0]?.advance).toBeNull();
  });

  it('updateItem leaves advance unchanged when undefined', async () => {
    const h = makeHarness({
      existingItem: { id: 'item-1', playlistId: PLAYLIST_ID, advance: onEnd },
    });
    await h.service.updateItem(ORG_ID, PLAYLIST_ID, 'item-1', {
      durationSecondsOverride: 5,
    } as never);
    // The pre-existing onEnd policy survives a duration-only patch.
    expect(h.savedItems[0]?.advance).toEqual(onEnd);
  });
});

describe('PlaylistsService.resolveForPlayer advance invariant', () => {
  it('passes advance through and always populates a safety-net durationSeconds', async () => {
    // onEnd item with NO per-item duration override → the playlist default
    // (10s) must fill the safety net so the runner never has a null timer.
    const h = makeHarness({
      defaultDurationSeconds: 10,
      items: [
        {
          id: 'item-1',
          playlistId: PLAYLIST_ID,
          compositionId: COMPOSITION_ID,
          position: 0,
          durationSecondsOverride: null,
          transitionOverride: null,
          advance: { mode: 'onEnd' },
        },
      ],
    });

    const resolved = await h.service.resolveForPlayer(ORG_ID, PLAYLIST_ID);
    expect(resolved).not.toBeNull();
    const item = resolved!.items[0]!;
    // Invariant: durationSeconds is always a positive number, never null.
    expect(item.durationSeconds).toBe(10);
    expect(item.advance).toEqual({ mode: 'onEnd' });
  });

  it('uses replays × base duration as the safety net for replays mode', async () => {
    const h = makeHarness({
      defaultDurationSeconds: 10,
      items: [
        {
          id: 'item-1',
          playlistId: PLAYLIST_ID,
          compositionId: COMPOSITION_ID,
          position: 0,
          durationSecondsOverride: 20,
          transitionOverride: null,
          advance: { mode: 'replays', replays: 3 },
        },
      ],
    });

    const resolved = await h.service.resolveForPlayer(ORG_ID, PLAYLIST_ID);
    const item = resolved!.items[0]!;
    // base override 20 × 3 replays = 60s safety net.
    expect(item.durationSeconds).toBe(60);
    expect(item.advance).toEqual({ mode: 'replays', replays: 3 });
  });

  it('uses the item base duration (not a per-advance maxSeconds) as the cap for maxTimeOrReplays', async () => {
    // override null → base = playlist default (10). A legacy advance.maxSeconds
    // is now IGNORED by the resolver (the row Duration is authoritative), so the
    // resolved cap is 10, not 600 — even though the stored advance still carries
    // the deprecated field (it passes through untouched).
    const h = makeHarness({
      defaultDurationSeconds: 10,
      items: [
        {
          id: 'item-1',
          playlistId: PLAYLIST_ID,
          compositionId: COMPOSITION_ID,
          position: 0,
          durationSecondsOverride: null,
          transitionOverride: null,
          advance: { mode: 'maxTimeOrReplays', maxSeconds: 600, replays: 10 },
        },
      ],
    });

    const resolved = await h.service.resolveForPlayer(ORG_ID, PLAYLIST_ID);
    const item = resolved!.items[0]!;
    expect(item.durationSeconds).toBe(10);
    expect(item.advance).toEqual({
      mode: 'maxTimeOrReplays',
      maxSeconds: 600,
      replays: 10,
    });
  });

  it('uses the item duration override as the maxTimeOrReplays cap when set', async () => {
    // override 30 → base = 30 drives the cap, regardless of advance fields.
    const h = makeHarness({
      defaultDurationSeconds: 10,
      items: [
        {
          id: 'item-1',
          playlistId: PLAYLIST_ID,
          compositionId: COMPOSITION_ID,
          position: 0,
          durationSecondsOverride: 30,
          transitionOverride: null,
          advance: { mode: 'maxTimeOrReplays', replays: 4 },
        },
      ],
    });

    const resolved = await h.service.resolveForPlayer(ORG_ID, PLAYLIST_ID);
    const item = resolved!.items[0]!;
    expect(item.durationSeconds).toBe(30);
    expect(item.advance).toEqual({ mode: 'maxTimeOrReplays', replays: 4 });
  });

  it('a legacy (advance: null) item keeps exactly today behaviour', async () => {
    const h = makeHarness({
      defaultDurationSeconds: 10,
      items: [
        {
          id: 'item-1',
          playlistId: PLAYLIST_ID,
          compositionId: COMPOSITION_ID,
          position: 0,
          durationSecondsOverride: 25,
          transitionOverride: null,
          advance: null,
        },
      ],
    });

    const resolved = await h.service.resolveForPlayer(ORG_ID, PLAYLIST_ID);
    const item = resolved!.items[0]!;
    expect(item.durationSeconds).toBe(25);
    expect(item.advance).toBeNull();
  });

  it('threads the consumer options (includeHls) into CompositionsService.resolveManyForPlayer', async () => {
    const h = makeHarness({
      items: [
        {
          id: 'item-hls',
          compositionId: COMPOSITION_ID,
          position: 0,
          durationSecondsOverride: null,
          transitionOverride: null,
          advance: null,
        },
      ],
    });

    // DASHBOARD form — the options object travels verbatim into the batch
    // resolver (Performance Plan 3.4 rewired the per-item single calls into
    // one resolveManyForPlayer call).
    await h.service.resolveForPlayer(ORG_ID, PLAYLIST_ID, { includeHls: false });
    expect(h.compositions.resolveManyForPlayer).toHaveBeenLastCalledWith(ORG_ID, [COMPOSITION_ID], {
      includeHls: false,
    });

    // PLAYER form (default) — no options, compositions resolve defaults to
    // HLS emission.
    await h.service.resolveForPlayer(ORG_ID, PLAYLIST_ID);
    expect(h.compositions.resolveManyForPlayer).toHaveBeenLastCalledWith(
      ORG_ID,
      [COMPOSITION_ID],
      undefined,
    );
  });
});
