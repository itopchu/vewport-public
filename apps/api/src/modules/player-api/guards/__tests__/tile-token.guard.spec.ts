import 'reflect-metadata';
import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { SCREEN_SLUG_HEADER } from '@vewport/shared-types';
import { hashToken } from '../../../../common/tokens/screen-token.util';
import type { VideoWallTile } from '../../../video-walls/entities/video-wall-tile.entity';
import { TileTokenGuard } from '../tile-token.guard';

/**
 * Unit tests for {@link TileTokenGuard} — the tile twin of ScreenTokenGuard.
 * Always live since the P7 cutover (the pre-cutover `VIDEOWALL_TILES` dark
 * gate was removed with the legacy screen-binding model). Focus:
 *  - token+slug binding pins a single tile (wrong slug ⇒ 401);
 *  - a missing/invalid token ⇒ 401;
 *  - a verified tile is attached to request.tile;
 *  - slug-less requests fall back to a token-only (legacy player) lookup.
 */

function makeContext(headers: Record<string, string | undefined>): {
  ctx: ExecutionContext;
  request: Request;
} {
  const request = { headers } as unknown as Request;
  const ctx = {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return { ctx, request };
}

const TOKEN = 'a'.repeat(43);
const TILE = { id: 'tile-1', slug: 'lobby-tile-abcd' } as VideoWallTile;

describe('TileTokenGuard', () => {
  it('attaches the tile when the token + slug pin a row', async () => {
    const tileRepo = { findOne: jest.fn(async () => TILE) };
    const guard = new TileTokenGuard(tileRepo as never);
    const { ctx, request } = makeContext({
      authorization: 'Bearer ' + TOKEN,
      [SCREEN_SLUG_HEADER]: 'lobby-tile-abcd',
    });

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(tileRepo.findOne).toHaveBeenCalledWith({
      where: { tokenHash: hashToken(TOKEN), slug: 'lobby-tile-abcd' },
    });
    expect(request.tile).toBe(TILE);
  });

  it('401s when the token does not match the claimed slug', async () => {
    const tileRepo = { findOne: jest.fn(async () => null) };
    const guard = new TileTokenGuard(tileRepo as never);
    const { ctx } = makeContext({
      authorization: 'Bearer ' + TOKEN,
      [SCREEN_SLUG_HEADER]: 'someone-elses-slug',
    });

    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('401s when the authorization header is missing', async () => {
    const tileRepo = { findOne: jest.fn() };
    const guard = new TileTokenGuard(tileRepo as never);
    const { ctx } = makeContext({});

    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(tileRepo.findOne).not.toHaveBeenCalled();
  });

  it('401s on a malformed authorization scheme without hitting the DB', async () => {
    const tileRepo = { findOne: jest.fn() };
    const guard = new TileTokenGuard(tileRepo as never);
    const { ctx } = makeContext({ authorization: 'Basic ' + TOKEN });

    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(tileRepo.findOne).not.toHaveBeenCalled();
  });

  it('falls back to a token-only lookup when no slug header is present (legacy)', async () => {
    const tileRepo = { findOne: jest.fn(async () => TILE) };
    const guard = new TileTokenGuard(tileRepo as never);
    const { ctx, request } = makeContext({ authorization: 'Bearer ' + TOKEN });

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(tileRepo.findOne).toHaveBeenCalledWith({
      where: { tokenHash: hashToken(TOKEN) },
    });
    expect(request.tile).toBe(TILE);
  });
});
