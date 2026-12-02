import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import type { Placement } from '@vewport/shared-types';
import { MediaType } from '@vewport/shared-types';
import type { Design } from '../../designs/entities/design.entity';
import type { MediaAsset } from '../../media/entities/media-asset.entity';
import type { StreamConnection } from '../../media/entities/stream-connection.entity';
import type { MediaTokenService } from '../../media/services/media-token.service';
import type { MediaUrlSigner } from '../../media/services/media-url-signer.service';
import type { PlayerHlsUrlSigner } from '../../media/services/player-hls-url-signer.service';
import type { StreamAuthResolver } from '../../media/services/stream-auth-resolver.service';
import type { PlaylistsService } from '../../playlists/playlists.service';
import type { Composition } from '../entities/composition.entity';
import { CompositionsService } from '../compositions.service';

/**
 * `CompositionsService.resolveManyForPlayer` (Performance Plan 3.4) —
 * the batch counterpart of `resolveForPlayer`.
 *
 * No real DB: the composition repository fake honours BOTH the batch
 * `find({ where: { id: In(...), organizationId } })` and the single-path
 * `findOne({ where: { id, organizationId } })`, so the equivalence test can
 * drive both forms against identical rows. Pins:
 *
 *  - requested ids are DEDUPED into one org-scoped batched load;
 *  - a missing id yields an `ok: false` outcome carrying the exact
 *    NotFoundException (type + message) the single form throws — while the
 *    other ids still resolve;
 *  - the batch outcome for an id deep-equals the single-form resolution of
 *    the same composition (identical resolved payload);
 *  - an empty id list resolves to an empty map without touching the repo.
 */

const ORG_ID = 'org-1';
const COMP_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const COMP_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MEDIA_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

function mediaPlacement(id: string, mediaAssetId: string): Placement {
  return {
    id,
    transform: { x: 0, y: 0, w: 100, h: 100, zIndex: 0 },
    content: { kind: 'media', mediaAssetId },
    fitMode: 'cover',
    opacity: 1,
  };
}

function makeCompositionRow(
  id: string,
  placements: Placement[] = [],
): Composition {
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

function makeMediaRow(): MediaAsset {
  return {
    id: MEDIA_ID,
    organizationId: ORG_ID,
    url: 'http://bucket/photo.jpg',
    mediaType: MediaType.IMAGE,
    mimeType: 'image/jpeg',
    thumbnailUrl: null,
    disabledAt: null,
    optimizedVariants: null,
  } as unknown as MediaAsset;
}

interface Harness {
  service: CompositionsService;
  compositionFind: jest.Mock;
  compositionFindOne: jest.Mock;
  mediaFind: jest.Mock;
}

function makeHarness(opts: {
  compositionRows: Composition[];
  mediaRows?: MediaAsset[];
}): Harness {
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
  const compositionFindOne = jest.fn(
    async (args: {
      where: { id: string; organizationId: string };
    }): Promise<Composition | null> =>
      opts.compositionRows.find(
        (row) =>
          row.id === args.where.id &&
          row.organizationId === args.where.organizationId,
      ) ?? null,
  );
  const mediaFind = jest.fn(
    async (args: { where: Record<string, unknown> }): Promise<MediaAsset[]> => {
      const idOp = args.where['id'] as { value?: string[] } | undefined;
      const ids = idOp?.value ?? [];
      const orgId = args.where['organizationId'];
      return (opts.mediaRows ?? []).filter(
        (row) => ids.includes(row.id) && row.organizationId === orgId,
      );
    },
  );

  const service = new CompositionsService(
    {
      find: compositionFind,
      findOne: compositionFindOne,
    } as unknown as Repository<Composition>,
    { find: jest.fn(async (): Promise<Design[]> => []) } as unknown as Repository<Design>,
    { find: mediaFind } as unknown as Repository<MediaAsset>,
    { find: jest.fn(async (): Promise<StreamConnection[]> => []) } as unknown as Repository<StreamConnection>,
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

  return { service, compositionFind, compositionFindOne, mediaFind };
}

describe('CompositionsService.resolveManyForPlayer', () => {
  it('dedupes requested ids into one org-scoped batched load', async () => {
    const h = makeHarness({
      compositionRows: [makeCompositionRow(COMP_A), makeCompositionRow(COMP_B)],
    });

    const outcomes = await h.service.resolveManyForPlayer(ORG_ID, [
      COMP_A,
      COMP_A,
      COMP_B,
      COMP_A,
    ]);

    expect(h.compositionFind).toHaveBeenCalledTimes(1);
    const call = h.compositionFind.mock.calls[0]?.[0] as {
      where: Record<string, unknown>;
    };
    expect(call.where['organizationId']).toBe(ORG_ID);
    const idOp = call.where['id'] as { value?: string[] };
    expect(idOp.value).toEqual([COMP_A, COMP_B]);

    expect(outcomes.size).toBe(2);
    expect(outcomes.get(COMP_A)?.ok).toBe(true);
    expect(outcomes.get(COMP_B)?.ok).toBe(true);
  });

  it('marks a missing id with the single-form NotFoundException while the rest resolve', async () => {
    const h = makeHarness({ compositionRows: [makeCompositionRow(COMP_A)] });

    const outcomes = await h.service.resolveManyForPlayer(ORG_ID, [
      COMP_A,
      COMP_B,
    ]);

    const good = outcomes.get(COMP_A);
    expect(good?.ok).toBe(true);
    if (good?.ok) {
      expect(good.composition.id).toBe(COMP_A);
    }

    const missing = outcomes.get(COMP_B);
    expect(missing?.ok).toBe(false);
    if (missing && !missing.ok) {
      expect(missing.error).toBeInstanceOf(NotFoundException);
      expect(missing.error.message).toBe(
        'Composition ' + COMP_B + ' not found in this organization',
      );
    }
  });

  it('produces the exact payload the single-form resolveForPlayer emits for the same composition', async () => {
    const rows = [
      makeCompositionRow(COMP_A, [mediaPlacement('p-m', MEDIA_ID)]),
    ];
    const h = makeHarness({ compositionRows: rows, mediaRows: [makeMediaRow()] });

    const single = await h.service.resolveForPlayer(ORG_ID, COMP_A);
    const outcome = (
      await h.service.resolveManyForPlayer(ORG_ID, [COMP_A])
    ).get(COMP_A);

    expect(outcome).toEqual({ ok: true, composition: single });
  });

  it('resolves an empty id list to an empty map without touching the repository', async () => {
    const h = makeHarness({ compositionRows: [] });

    const outcomes = await h.service.resolveManyForPlayer(ORG_ID, []);

    expect(outcomes.size).toBe(0);
    expect(h.compositionFind).not.toHaveBeenCalled();
    expect(h.compositionFindOne).not.toHaveBeenCalled();
  });
});
