import {
  createParamDecorator,
  ExecutionContext,
  InternalServerErrorException,
} from '@nestjs/common';
import type { Request } from 'express';
import { VideoWallTile } from '../../video-walls/entities/video-wall-tile.entity';

/**
 * Parameter decorator returning the authenticated {@link VideoWallTile} attached
 * to the request by {@link TileTokenGuard}. Throws if the guard did not run.
 * The tile-side twin of {@link CurrentScreen}.
 */
export const CurrentTile = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): VideoWallTile => {
    const request = ctx.switchToHttp().getRequest<Request>();
    if (!request.tile) {
      throw new InternalServerErrorException(
        'CurrentTile decorator used without TileTokenGuard',
      );
    }
    return request.tile;
  },
);
