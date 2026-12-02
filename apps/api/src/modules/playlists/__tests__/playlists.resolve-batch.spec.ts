import 'reflect-metadata';
import type { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource, Repository } from 'typeorm';
import type { Placement } from '@vewport/shared-types';
import type { EnvConfig } from '../../../config/app.config';
import { CompositionsService } from '../../compositions/compositions.service';
import type { Composition } from '../../compositions/entities/composition.entity';
import type { Design } from '../../designs/entities/design.entity';
import type { MediaAsset } from '../../media/entities/media-asset.entity';
import type { StreamConnection } from '../../media/entities/stream-connection.entity';
import type { MediaTokenService } from '../../media/services/media-token.service';
import type { MediaUrlSigner } from '../../media/services/media-url-signer.service';
import type { PlayerHlsUrlSigner } from '../../media/services/player-hls-url-signer.service';
import type { StreamAuthResolver } from '../../media/services/stream-auth-resolver.service';
import type { ScreensService } from '../../screens/screens.service';
import type { PlaylistItem } from '../entities/playlist-item.entity';
import type { Playlist } from '../entities/playlist.entity';
import { PlaylistsService } from '../playlists.service';

/**
 * PERFORMANCE PLAN 3.4 — batched composition resolution inside
 * `PlaylistsService.resolveForPlayer`.
 *
 * No real DB: a REAL PlaylistsService is wired to a REAL CompositionsService
 * whose repositories are hand-rolled jest.fn fakes, so the assertions pin the
 * actual query behaviour of the shared player path:
 *
 *  - a 10-item playlist referencing 3 distinct compositions issues exactly
 *    ONE composition load (org-scoped `find` with `In(distinct ids)`) — not
 *    one `findOne` per item;
 *  - the batched where-clause carries `organizationId` (Rule 6 — tenant
 *    isolation on the batch, never a bare-id lookup);
 *  - duplicate items share a single resolution (same resolved object);
 *  - a dangling composition id drops ONLY its items — the rest of the
 *    playlist resolves, order preserved, with the same per-item warn as the
 *    old sequential path.
 */

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const PLAYLIST_ID = '22222222-2222-4222-8222-222222222222';
const COMP_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const COMP_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const COMP_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const DESIGN_ID = '99999999-9999-4999-8999-999999999999';

/** 10 items cycling through 3 distinct compositions (A appears 4×). */
const SEQUENCE: string[] = [
  COMP_A,
  COMP_B,
  COMP_C,
  COMP_A,
  COMP_B,
  COMP_C,
  COMP_A,
  COMP_B,
  COMP_C,
  COMP_A,
];

function designPlacement(id: string, designId: string): Placement {
  return {
    id,
    transform: { x: 0, y: 0, w: 1920, h: 1080, zIndex: 0 },
    content: { kind: 'design', designId },
    fitMode: 'cover',
    opacity: 1,
  };
}

function makeCompositionRow(id: string, placements: Placement[] = []): Composition {
  return {
    id,
    organizationId: ORG_ID,
    name: 'comp-' + id.slice(0, 8),
    canvasW: 1920,
    canvasH: 1080,
    backgroundColor: null,
    placements,
    audioTrack: null,
  } as unknown as Composition;
}

function makeDesignRow(): Design {
  return {
    id: DESIGN_ID,
    organizationId: ORG_ID,
    canvasData: { canvasJSON: { objects: [] } },
    disabledAt: null,
  } as unknown as Design;
}

function makeItems(sequence: Array<string | null>): Array<Partial<PlaylistItem>> {
  return sequence.map((compositionId, i) => ({
    id: 'item-' + String(i),
    playlistId: PLAYLIST_ID,
    compositionId,
    position: i,
    durationSecondsOverride: null,
    transitionOverride: null,
    advance: null,
  }));
}

interface Harness {
  service: PlaylistsService;
  compositionsService: CompositionsService;
  playlistFindOne: jest.Mock;
  itemFind: jest.Mock;
  compositionFind: jest.Mock;
  designFind: jest.Mock;
  mediaFind: jest.Mock;
  streamFind: jest.Mock;
}

function makeHarness(opts: {
  items: Array<Partial<PlaylistItem>>;
  compositionRows: Composition[];
  designRows?: Design[];
}): Harness {
  const playlistFindOne = jest.fn(
    async (): Promise<Playlist> =>
      ({
        id: PLAYLIST_ID,
        organizationId: ORG_ID,
        name: 'batch-pl',
        createdAt: new Date('2024-01-01T00:00:00.000Z'),
        defaults: {
          itemDurationSeconds: 10,
          transition: { type: 'fade', durationMs: 400 },
        },
      }) as unknown as Playlist,
  );
  const itemFind = jest.fn(async (): Promise<PlaylistItem[]> => opts.items as PlaylistItem[]);

  // Org-scoped batched load: honours BOTH the In(ids) operator and the
  // organizationId filter, so a cross-org row can never leak through.
  const compositionFind = jest.fn(
    async (args: { where: Record<string, unknown> }): Promise<Composition[]> => {
      const idOp = args.where['id'] as { value?: string[] } | undefined;
      const ids = idOp?.value ?? [];
      const orgId = args.where['organizationId'];
      return opts.compositionRows.filter(
        (row) => ids.includes(row.id) && row.organizationId === orgId,
      );
    },
  );
  const designFind = jest.fn(async (): Promise<Design[]> => opts.designRows ?? []);
  const mediaFind = jest.fn(async (): Promise<MediaAsset[]> => []);
  const streamFind = jest.fn(async (): Promise<StreamConnection[]> => []);

  const compositionsService = new CompositionsService(
    { find: compositionFind } as unknown as Repository<Composition>,
    { find: designFind } as unknown as Repository<Design>,
    { find: mediaFind } as unknown as Repository<MediaAsset>,
    { find: streamFind } as unknown as Repository<StreamConnection>,
    {
      notifyCompositionUpdated: jest.fn(async (): Promise<void> => undefined),
    } as unknown as PlaylistsService,
    { add: jest.fn(async (): Promise<void> => undefined) } as never,
    { resolve: jest.fn() } as unknown as StreamAuthResolver,
    {
      signKey: jest.fn(async (key: string): Promise<string> => 'https://signed/' + key),
    } as unknown as MediaUrlSigner,
    {
      manifestUrl: jest.fn((): string => 'https://api.test/hls-stub'),
    } as unknown as PlayerHlsUrlSigner,
    {
      isEnabled: jest.fn((): boolean => false),
      tokenUrl: jest.fn(),
    } as unknown as MediaTokenService,
  );

  const screensService = {
    notifyPlaylistUpdated: jest.fn(async (): Promise<void> => undefined),
    findScreenIdsByPlaylistId: jest.fn(async (): Promise<string[]> => []),
  } as unknown as ScreensService;

  const config = {
    get: jest.fn((): boolean => false),
  } as unknown as ConfigService<EnvConfig, true>;

  const service = new PlaylistsService(
    { findOne: playlistFindOne, update: jest.fn() } as unknown as Repository<Playlist>,
    { find: itemFind } as unknown as Repository<PlaylistItem>,
    {} as unknown as Repository<Design>,
    {} as unknown as DataSource,
    screensService,
    compositionsService,
    config,
    {} as never, // mediaRepo (P3)
  );

  return {
    service,
    compositionsService,
    playlistFindOne,
    itemFind,
    compositionFind,
    designFind,
    mediaFind,
    streamFind,
  };
}

describe('PlaylistsService.resolveForPlayer — batched composition resolution (3.4)', () => {
  it('rejects a foreign or missing playlist before loading its children', async () => {
    const h = makeHarness({ items: makeItems(SEQUENCE), compositionRows: [] });
    h.playlistFindOne.mockResolvedValueOnce(null);
    expect(await h.service.resolveForPlayer('another-org', PLAYLIST_ID)).toBeNull();
    expect(h.playlistFindOne).toHaveBeenCalledWith({
      where: { id: PLAYLIST_ID, organizationId: 'another-org' },
    });
    expect(h.itemFind).not.toHaveBeenCalled();
    expect(h.compositionFind).not.toHaveBeenCalled();
  });

  it('rejects a missing organization before TypeORM can omit an undefined filter', async () => {
    const h = makeHarness({ items: [], compositionRows: [] });
    await expect(h.service.resolveForPlayer(undefined as never, PLAYLIST_ID)).rejects.toThrow(
      'Organization and playlist are required',
    );
    expect(h.playlistFindOne).not.toHaveBeenCalled();
    expect(h.itemFind).not.toHaveBeenCalled();
  });

  it('resolves a 10-item / 3-composition playlist through ONE org-scoped batched load', async () => {
    const h = makeHarness({
      items: makeItems(SEQUENCE),
      compositionRows: [
        makeCompositionRow(COMP_A, [designPlacement('p-a', DESIGN_ID)]),
        makeCompositionRow(COMP_B),
        makeCompositionRow(COMP_C),
      ],
      designRows: [makeDesignRow()],
    });
    const singleResolve = jest.spyOn(h.compositionsService, 'resolveForPlayer');

    const resolved = await h.service.resolveForPlayer(ORG_ID, PLAYLIST_ID);

    // Full playlist resolves: all 10 items, in stored position order.
    expect(resolved).not.toBeNull();
    expect(resolved!.items.map((i) => i.compositionId)).toEqual(SEQUENCE);
    expect(resolved!.items.map((i) => i.id)).toEqual(SEQUENCE.map((_, i) => 'item-' + String(i)));

    // (a) ONE batched composition load — never one lookup per item — and the
    // single-composition resolver is bypassed entirely on this path.
    expect(h.compositionFind).toHaveBeenCalledTimes(1);
    expect(singleResolve).not.toHaveBeenCalled();

    // (d) The batched where-clause is org-scoped (Rule 6) and carries
    // exactly the distinct ids in first-seen order.
    const call = h.compositionFind.mock.calls[0]?.[0] as {
      where: Record<string, unknown>;
    };
    expect(call.where['organizationId']).toBe(ORG_ID);
    const idOp = call.where['id'] as { value?: string[] };
    expect(idOp.value).toEqual([COMP_A, COMP_B, COMP_C]);

    // Whole-fetch query tally: 1 playlist + 1 items + 1 compositions +
    // 1 designs (the only non-empty collection) = 4 repository reads for a
    // 10-item playlist. The old sequential path issued 16 for this exact
    // fixture (2 + one composition findOne per item (10) + one design find
    // per item referencing the design-bearing COMP_A (4)) — and 2 + 10×2 = 22
    // had all three compositions carried a design placement.
    expect(h.playlistFindOne).toHaveBeenCalledTimes(1);
    expect(h.playlistFindOne).toHaveBeenCalledWith({
      where: { id: PLAYLIST_ID, organizationId: ORG_ID },
    });
    expect(h.itemFind).toHaveBeenCalledTimes(1);
    expect(h.designFind).toHaveBeenCalledTimes(1);
    expect(h.mediaFind).not.toHaveBeenCalled();
    expect(h.streamFind).not.toHaveBeenCalled();
  });

  it('duplicate items share a single resolution of their composition', async () => {
    const h = makeHarness({
      items: makeItems(SEQUENCE),
      compositionRows: [
        makeCompositionRow(COMP_A, [designPlacement('p-a', DESIGN_ID)]),
        makeCompositionRow(COMP_B),
        makeCompositionRow(COMP_C),
      ],
      designRows: [makeDesignRow()],
    });

    const resolved = await h.service.resolveForPlayer(ORG_ID, PLAYLIST_ID);

    // Items 0 and 3 both reference COMP_A: one resolution, one object —
    // safe to share because no consumer mutates the resolved tree in place
    // (the player-api payload signer clones as it walks).
    const first = resolved!.items[0]!;
    const fourth = resolved!.items[3]!;
    expect(first.compositionId).toBe(COMP_A);
    expect(fourth.compositionId).toBe(COMP_A);
    expect(first.composition).toBe(fourth.composition);
    expect(first.composition.id).toBe(COMP_A);
    // Distinct compositions stay distinct objects.
    expect(resolved!.items[1]!.composition).not.toBe(first.composition);
    // The design collection load also ran once for the whole playlist.
    expect(h.designFind).toHaveBeenCalledTimes(1);
  });

  it('a dangling composition id drops only its items — others intact, order preserved, same warn', async () => {
    // COMP_B has no row (dangling reference) — its 3 items must be skipped,
    // the 7 items referencing A and C must survive in position order.
    const h = makeHarness({
      items: makeItems(SEQUENCE),
      compositionRows: [
        makeCompositionRow(COMP_A, [designPlacement('p-a', DESIGN_ID)]),
        makeCompositionRow(COMP_C),
      ],
      designRows: [makeDesignRow()],
    });
    const logger = (h.service as unknown as { logger: Logger }).logger;
    const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const resolved = await h.service.resolveForPlayer(ORG_ID, PLAYLIST_ID);

    const surviving = SEQUENCE.map((compositionId, i) => ({
      compositionId,
      itemId: 'item-' + String(i),
    })).filter((e) => e.compositionId !== COMP_B);
    expect(resolved!.items.map((i) => i.compositionId)).toEqual(
      surviving.map((e) => e.compositionId),
    );
    expect(resolved!.items.map((i) => i.id)).toEqual(surviving.map((e) => e.itemId));

    // One warn per skipped ITEM (3 items reference COMP_B), carrying the
    // same not-found message the sequential path's findOne threw.
    expect(warnSpy).toHaveBeenCalledTimes(3);
    for (const call of warnSpy.mock.calls) {
      expect(String(call[0])).toContain('references unresolvable composition ' + COMP_B);
      expect(String(call[0])).toContain(
        'Composition ' + COMP_B + ' not found in this organization',
      );
    }
  });

  it('skips the composition load entirely when no item carries a compositionId', async () => {
    const h = makeHarness({
      items: makeItems([null, null]),
      compositionRows: [],
    });

    const resolved = await h.service.resolveForPlayer(ORG_ID, PLAYLIST_ID);

    expect(resolved!.items).toEqual([]);
    expect(h.compositionFind).not.toHaveBeenCalled();
  });
});
