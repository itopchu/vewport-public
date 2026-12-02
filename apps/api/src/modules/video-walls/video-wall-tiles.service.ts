import {
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import type { VideoWallPhysical, VideoWallRect } from '@vewport/shared-types';
import { nextTiledViewport } from '@vewport/shared-types';
import { VideoWall } from './entities/video-wall.entity';
import { VideoWallTile } from './entities/video-wall-tile.entity';
import { CreateVideoWallTileDto } from './dto/create-video-wall-tile.dto';
import { UpdateVideoWallTileDto } from './dto/update-video-wall-tile.dto';
import { buildTileSlug } from './utils/tile-slug.util';
import {
  PairingService,
  type PairingIssueResult,
} from '../pairing/pairing.service';
import { ScreensGateway } from '../screens/gateways/screens.gateway';

/** Default tile aspect ratio when the create body omits one (16:9). */
const DEFAULT_ASPECT_W = 16;
const DEFAULT_ASPECT_H = 9;
/** Tiles are normalized to a 1920-wide native panel; height follows the aspect. */
const NORMALIZED_RESOLUTION_W = 1920;
/** Retry budget for the random-suffix slug allocation on a unique-index clash. */
const MAX_SLUG_ATTEMPTS = 5;

/**
 * Resolution derived from an aspect ratio. `resolutionW` is fixed at 1920 and
 * `resolutionH` follows the aspect, guarded to be at least 1px so a degenerate
 * (e.g. extreme) aspect never produces a zero-height panel.
 */
interface DerivedResolution {
  resolutionW: number;
  resolutionH: number;
}

/**
 * Business logic for the wall-native `video_wall_tiles` resource — the
 * video-wall "full fork". A tile is a first-class, viewport-only member of a
 * video wall, structurally separate from `screens`, and — since the P7
 * cutover — the ONLY way a wall reaches a physical panel.
 *
 * Every query is tenant-isolated — both the parent-wall load and each tile
 * read filter by `organizationId`, so a wall id or tile id from another org
 * reads as a 404 and never leaks the row. Mirrors {@link VideoWallsService}:
 * `QueryFailedError` unwrapping, a `Logger` line on every mutation, and the
 * shared {@link nextTiledViewport} auto-tiling math (the SAME helper the
 * web editor uses).
 */
@Injectable()
export class VideoWallTilesService {
  private readonly logger = new Logger(VideoWallTilesService.name);

  constructor(
    @InjectRepository(VideoWallTile)
    private readonly tileRepo: Repository<VideoWallTile>,
    @InjectRepository(VideoWall)
    private readonly videoWallRepo: Repository<VideoWall>,
    // Video-wall full fork Phase 3: issue wall-native tile pairing codes. The
    // device token is minted on the player side (TilePlayerService) when the
    // device exchanges this code — exactly mirroring the screen split.
    private readonly pairing: PairingService,
    // P7 cutover: standalone tile mutations (enabled toggle on the wall
    // detail page, admin geometry PATCH, remove) must reach live panels
    // without waiting for a wall-level save — same wall-room push the
    // wall save path uses.
    private readonly screensGateway: ScreensGateway,
  ) {}

  // ---- Reads ----

  /**
   * List the tiles of a wall, ordered by `positionIndex` then `createdAt`.
   * The wall is resolved tenant-isolated first (404 for a cross-org id), so a
   * foreign wall never lists its tiles.
   */
  async listTiles(orgId: string, wallId: string): Promise<VideoWallTile[]> {
    await this.findWall(orgId, wallId);
    return this.tileRepo.find({
      where: { organizationId: orgId, videoWallId: wallId },
      order: { positionIndex: 'ASC', createdAt: 'ASC' },
    });
  }

  /**
   * Tenant- and wall-isolated single tile read. A tile id from another org, a
   * tile that belongs to a different wall, or a missing id all read as a 404.
   */
  async getTile(
    orgId: string,
    wallId: string,
    tileId: string,
  ): Promise<VideoWallTile> {
    await this.findWall(orgId, wallId);
    return this.findTile(orgId, wallId, tileId);
  }

  // ---- Writes ----

  /**
   * Create a wall-native tile.
   *
   * The parent wall is resolved tenant-isolated first (404 for a cross-org /
   * missing id). The tile's native resolution is derived from the supplied (or
   * default 16:9) aspect normalized to a 1920-wide panel; its on-canvas
   * `viewport` is computed by the shared {@link nextTiledViewport} helper from
   * the wall's existing tiles, so each new tile lands in the next free,
   * non-overlapping grid slot (the first tile fills the whole virtual canvas).
   * The slug is globally unique with a random-suffix collision retry, exactly
   * like a screen slug. `organizationId` is ALWAYS taken from the wall, never
   * from the client; `positionIndex` is the current tile count.
   */
  async createTile(
    orgId: string,
    userId: string,
    wallId: string,
    dto: CreateVideoWallTileDto,
  ): Promise<VideoWallTile> {
    const wall = await this.findWall(orgId, wallId);

    const aspectW = dto.aspectW ?? DEFAULT_ASPECT_W;
    const aspectH = dto.aspectH ?? DEFAULT_ASPECT_H;
    const { resolutionW, resolutionH } = deriveResolution(aspectW, aspectH);

    const existing = await this.tileRepo.find({
      where: { organizationId: orgId, videoWallId: wallId },
    });
    // A VideoWallTile carries `viewport` directly, satisfying the helper's
    // structural PlacedViewport input — no mapping needed.
    const viewport = nextTiledViewport(
      existing,
      { resolutionW, resolutionH },
      wall.virtualW,
      wall.virtualH,
    );

    let lastSlugError: unknown = null;
    for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt += 1) {
      const entity = this.tileRepo.create({
        // organizationId comes from the WALL, never the client — the tile
        // inherits its wall's tenant.
        organizationId: wall.organizationId,
        videoWallId: wall.id,
        name: dto.name,
        slug: buildTileSlug(dto.name),
        aspectW,
        aspectH,
        resolutionW,
        resolutionH,
        viewport,
        positionIndex: existing.length,
        createdByUserId: userId,
      });
      try {
        const saved = await this.tileRepo.save(entity);
        this.logger.log(
          'Created video-wall tile ' +
            saved.id +
            ' (name="' +
            saved.name +
            '") on wall ' +
            wallId +
            ' in org ' +
            orgId,
        );
        return saved;
      } catch (error: unknown) {
        if (error instanceof QueryFailedError && /slug/i.test(error.message)) {
          lastSlugError = error;
          this.logger.warn(
            'Video-wall tile slug collision on attempt ' +
              String(attempt + 1) +
              ' for name "' +
              dto.name +
              '"; retrying with a fresh suffix',
          );
          continue;
        }
        throw this.wrapPersistError(error, 'createTile');
      }
    }

    const err =
      lastSlugError instanceof Error
        ? lastSlugError
        : new Error('Slug generation failed');
    this.logger.error(
      'Failed to allocate a unique tile slug after ' +
        String(MAX_SLUG_ATTEMPTS) +
        ' attempts: ' +
        err.message,
      err.stack,
    );
    throw new InternalServerErrorException('Failed to allocate a unique tile slug');
  }

  /**
   * Patch a tile. Only the supplied fields change. Changing `aspectW`/`aspectH`
   * recomputes the native resolution from the new ratio. `organizationId` and
   * `videoWallId` can NEVER be mutated — the tile stays on its wall, in its
   * org. Tenant- and wall-isolated via {@link findTile} (404 for a foreign id).
   */
  async updateTile(
    orgId: string,
    userId: string,
    wallId: string,
    tileId: string,
    dto: UpdateVideoWallTileDto,
  ): Promise<VideoWallTile> {
    await this.findWall(orgId, wallId);
    const tile = await this.findTile(orgId, wallId, tileId);

    if (dto.name !== undefined) tile.name = dto.name;

    // Recompute the native resolution whenever EITHER aspect dimension changes,
    // using the new value(s) merged with the persisted ones.
    if (dto.aspectW !== undefined || dto.aspectH !== undefined) {
      const aspectW = dto.aspectW ?? tile.aspectW;
      const aspectH = dto.aspectH ?? tile.aspectH;
      const { resolutionW, resolutionH } = deriveResolution(aspectW, aspectH);
      tile.aspectW = aspectW;
      tile.aspectH = aspectH;
      tile.resolutionW = resolutionW;
      tile.resolutionH = resolutionH;
    }

    if (dto.viewport !== undefined) {
      tile.viewport = dto.viewport as VideoWallRect;
    }
    if (dto.physical !== undefined) {
      tile.physical = (dto.physical ?? null) as VideoWallPhysical | null;
    }
    if (dto.positionIndex !== undefined) tile.positionIndex = dto.positionIndex;
    if (dto.enabled !== undefined) tile.enabled = dto.enabled;

    let saved: VideoWallTile;
    try {
      saved = await this.tileRepo.save(tile);
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'updateTile');
    }

    this.logger.log(
      'Updated video-wall tile ' +
        saved.id +
        ' on wall ' +
        wallId +
        ' in org ' +
        orgId +
        ' (editor ' +
        userId +
        ')',
    );
    this.notifyWall(wallId, 'tile update');
    return saved;
  }

  /**
   * Hard-delete a tile. The row also cascade-deletes with its wall (FK
   * `onDelete: 'CASCADE'`), but this gives the operator an explicit remove.
   * Tenant- and wall-isolated via {@link findTile} — a cross-org or
   * different-wall id reads as a 404 before anything is deleted.
   */
  async removeTile(
    orgId: string,
    wallId: string,
    tileId: string,
  ): Promise<void> {
    await this.findWall(orgId, wallId);
    const tile = await this.findTile(orgId, wallId, tileId);
    try {
      await this.tileRepo.remove(tile);
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'removeTile');
    }
    this.logger.log(
      'Deleted video-wall tile ' +
        tileId +
        ' from wall ' +
        wallId +
        ' in org ' +
        orgId,
    );
    this.notifyWall(wallId, 'tile delete');
  }

  /**
   * Push one `config:updated` to the wall's room so live panels react to a
   * STANDALONE tile mutation (enabled toggle, geometry/name PATCH, remove)
   * immediately instead of on the next incidental config refresh. Mirrors
   * {@link VideoWallsService}'s wall-save push. Defensive by design: the
   * mutation has already persisted, so a gateway failure is logged and
   * swallowed — a missed push degrades to poll latency, never a failed save.
   */
  private notifyWall(videoWallId: string, op: string): void {
    try {
      this.screensGateway.emitConfigUpdatedToWall(videoWallId);
      this.logger.log(
        'Notified wall room of video wall ' + videoWallId + ' ' + op,
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to emit config:updated to wall room on ' +
          op +
          ' for video-wall ' +
          videoWallId +
          ': ' +
          err.message,
        err.stack,
      );
    }
  }

  // ---- Pairing (full fork Phase 3) ----

  /**
   * Issue a wall-native tile pairing code (video-wall full fork Phase 3).
   *
   * The tile + its wall are resolved tenant-isolated first (404 for a cross-org
   * / missing id), so a code can never be minted for a foreign tile. The code is
   * a `kind:'tile'` {@link PairingService} code carrying the tile id + org + the
   * issuing user (consumed at the player `pair()` exchange to stamp the
   * CK-enforced owner). The device token itself is minted only when the device
   * exchanges this code — the same operator-shows-code → device-types-it split
   * the screen flow uses.
   *
   * Issuing on an already-paired tile is allowed (mirrors screens): the exchange
   * endpoint refuses to re-pair a locked target, and codes expire by TTL.
   *
   * No paired-display QUOTA check runs here, by design — the authoritative gate
   * is at the exchange (`TilePlayerService.mintAndBuild` calls
   * `assertCanPairWithinQuota` in the mint txn), exactly as the screen issuance
   * paths (`ScreensService.create` / `regeneratePairingCode`) gate at
   * `completeBind` / `enrollScreen`, NOT at code-issue time. Pre-checking here
   * would make a dark tile stricter than a live screen.
   */
  async issueTilePairingCode(
    orgId: string,
    wallId: string,
    tileId: string,
    issuedByUserId: string,
  ): Promise<PairingIssueResult> {
    await this.findWall(orgId, wallId);
    const tile = await this.findTile(orgId, wallId, tileId);
    const result = await this.pairing.issue(
      tile.id,
      tile.organizationId,
      issuedByUserId,
      'tile',
    );
    this.logger.log(
      'Issued tile pairing code for tile ' +
        tile.id +
        ' on wall ' +
        wallId +
        ' in org ' +
        orgId,
    );
    return result;
  }

  // ---- Internals ----

  /**
   * Resolve the parent wall tenant-isolated. A wall id from another org or a
   * missing id reads as a 404 — the same posture as
   * {@link VideoWallsService.findOne}, so a tile route can never operate on a
   * foreign wall. The wall is needed for `organizationId` (never trust the
   * client) and the `virtualW`/`virtualH` the tiler reads.
   */
  private async findWall(orgId: string, wallId: string): Promise<VideoWall> {
    const wall = await this.videoWallRepo.findOne({
      where: { id: wallId, organizationId: orgId },
    });
    if (!wall) {
      throw new NotFoundException(
        'VideoWall ' + wallId + ' not found in this organization',
      );
    }
    return wall;
  }

  /**
   * Tenant- and wall-isolated single tile read. Filters by `organizationId`
   * AND `videoWallId`, so a tile owned by another org, or one that belongs to
   * a different wall in the same org, or a missing id all read as a 404 —
   * never leaking the row.
   */
  private async findTile(
    orgId: string,
    wallId: string,
    tileId: string,
  ): Promise<VideoWallTile> {
    const tile = await this.tileRepo.findOne({
      where: { id: tileId, organizationId: orgId, videoWallId: wallId },
    });
    if (!tile) {
      throw new NotFoundException(
        'Tile ' + tileId + ' not found for video wall ' + wallId,
      );
    }
    return tile;
  }

  /**
   * Normalize a persistence failure into a typed NestJS exception. A
   * unique-constraint violation surfaces as a 409; anything else is logged
   * with its stack and surfaced as a generic 500. Mirrors
   * {@link VideoWallsService.wrapPersistError}.
   */
  private wrapPersistError(error: unknown, op: string): Error {
    if (error instanceof QueryFailedError) {
      const msg = error.message.toLowerCase();
      if (msg.includes('duplicate') || msg.includes('unique')) {
        return new ConflictException(
          'Tile already exists with a conflicting unique field',
        );
      }
    }
    const err = error instanceof Error ? error : new Error(String(error));
    this.logger.error(
      'VideoWallTilesService.' + op + ' failed: ' + err.message,
      err.stack,
    );
    return new InternalServerErrorException('Failed to ' + op + ' video-wall tile');
  }
}

/**
 * Derive a tile's native pixel resolution from a reduced aspect ratio,
 * normalized to a 1920-wide panel. `resolutionH` is `round(1920 * h / w)`,
 * floored at 1 so a degenerate ratio can never yield a zero-height panel.
 * Pure + deterministic.
 */
function deriveResolution(aspectW: number, aspectH: number): DerivedResolution {
  const w = aspectW > 0 ? aspectW : DEFAULT_ASPECT_W;
  const h = aspectH > 0 ? aspectH : DEFAULT_ASPECT_H;
  const resolutionH = Math.max(1, Math.round((NORMALIZED_RESOLUTION_W * h) / w));
  return { resolutionW: NORMALIZED_RESOLUTION_W, resolutionH };
}
