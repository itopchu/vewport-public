import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Request } from 'express';
import { Repository } from 'typeorm';
import { SCREEN_SLUG_HEADER } from '@vewport/shared-types';
import { hashToken } from '../../../common/tokens/screen-token.util';
import { VideoWallTile } from '../../video-walls/entities/video-wall-tile.entity';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      tile?: VideoWallTile;
    }
  }
}

/**
 * Authenticates a wall-native video-wall TILE device by its participation token
 * — the tile-side twin of {@link ScreenTokenGuard}. Always live since the P7
 * cutover (tiles are the ONLY way a wall reaches a physical panel). Tiles stay
 * a separate guard on separate routes, never a branch in the screen hot path.
 *
 * The token-hash + slug binding is IDENTICAL to the screen guard: tile slugs are
 * globally unique, so `{ tokenHash, slug }` pins a single tile; an absent
 * {@link SCREEN_SLUG_HEADER} falls back to a token-only lookup (and logs) so a
 * rolling deploy never 401s a correctly-paired tile. There is NO recorder-token
 * path — server-side recording is a screen-only capability.
 */
@Injectable()
export class TileTokenGuard implements CanActivate {
  private readonly logger = new Logger(TileTokenGuard.name);

  constructor(
    @InjectRepository(VideoWallTile)
    private readonly tileRepo: Repository<VideoWallTile>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const authHeader = request.headers.authorization;
    if (!authHeader || typeof authHeader !== 'string') {
      throw new UnauthorizedException('Missing tile token');
    }
    const [scheme, token] = authHeader.split(' ');
    if (scheme !== 'Bearer' || !token) {
      throw new UnauthorizedException('Invalid authorization header');
    }

    const tokenHash = hashToken(token);
    const headerSlug = this.readScreenSlug(request);
    try {
      const where = headerSlug ? { tokenHash, slug: headerSlug } : { tokenHash };
      const tile = await this.tileRepo.findOne({ where });
      if (!tile) {
        if (headerSlug) {
          this.logger.warn(
            'Tile token rejected: token does not match claimed tile slug "' +
              headerSlug +
              '" (URL/token mismatch or invalid token)',
          );
        }
        throw new UnauthorizedException('Invalid tile token');
      }
      if (!headerSlug) {
        this.logger.warn(
          'Tile ' +
            tile.id +
            ' authenticated without ' +
            SCREEN_SLUG_HEADER +
            ' header — legacy player bundle; URL binding not enforced for this request',
        );
      }
      request.tile = tile;
      return true;
    } catch (error: unknown) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('Tile token lookup failed: ' + err.message, err.stack);
      throw new UnauthorizedException('Tile token verification failed');
    }
  }

  /**
   * Read the slug the player claims its kiosk URL is rendering, from the
   * {@link SCREEN_SLUG_HEADER} header (tiles reuse the same header as screens —
   * the binding semantics are identical). Returns null when absent/blank so the
   * caller falls back to a token-only (legacy) lookup.
   */
  private readScreenSlug(request: Request): string | null {
    const raw = request.headers[SCREEN_SLUG_HEADER];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
}
