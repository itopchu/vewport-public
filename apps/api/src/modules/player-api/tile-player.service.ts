import {
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, type QueryDeepPartialEntity } from 'typeorm';
import { ScreenStatus, type VideoWallTileStatus } from '@vewport/shared-types';
import {
  generateScreenToken,
  hashToken,
} from '../../common/tokens/screen-token.util';
import { Organization } from '../organizations/entities/organization.entity';
import { ScreenQuotaService } from '../screens/screen-quota.service';
import { VideoWallTile } from '../video-walls/entities/video-wall-tile.entity';
import type { PairingConsumeResult } from '../pairing/pairing.service';
import { PlayerConfigBuilder } from './player-config.builder';
import { PairResponseDto } from './dto/pair-response.dto';
import { PlayerConfigDto } from './dto/player-config.dto';

interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
}

/**
 * Device-side orchestration for wall-native TILE pairing — the tile twin of the
 * screen logic inlined in {@link PlayerApiController.pair} +
 * {@link ScreensService.enrollScreen}. Video-wall "full fork" Phase 3.
 *
 * Lives inside {@link PlayerApiModule} (which registers the `VideoWallTile`
 * repo) rather than the video-walls module, so the player module never imports
 * the video-walls module — avoiding a new module cycle through ScreensModule.
 * A device reaches it by exchanging a `kind:'tile'` pairing code minted from
 * the wall editor's tile routes.
 *
 * The token mint mirrors the screen path EXACTLY: quota asserted FIRST, inside
 * the same transaction, BEFORE any token field is stamped, so an over-cap pair
 * leaves the tile untouched (tokenHash stays null) and the
 * `CK_video_wall_tiles_no_token_without_owner` constraint is always satisfied
 * (createdByUserId + tokenHash stamped together in one save).
 */
@Injectable()
export class TilePlayerService {
  private readonly logger = new Logger(TilePlayerService.name);

  constructor(
    @InjectRepository(VideoWallTile)
    private readonly tileRepo: Repository<VideoWallTile>,
    @InjectRepository(Organization)
    private readonly organizationRepo: Repository<Organization>,
    private readonly screenQuota: ScreenQuotaService,
    private readonly configBuilder: PlayerConfigBuilder,
  ) {}

  /**
   * Resolve the tile a consumed `kind:'tile'` pairing code claims, tenant-scoped
   * by the code's org. Returns null when the tile is missing (deleted between
   * code issue and exchange) — a recoverable "invalid code" state for the caller.
   */
  async findTileForPairing(
    consumed: PairingConsumeResult,
  ): Promise<VideoWallTile | null> {
    return this.tileRepo.findOne({
      where: { id: consumed.screenId, organizationId: consumed.organizationId },
    });
  }

  /**
   * Mint a device token onto an UNPAIRED tile and return the full pairing bundle.
   * The caller has already resolved the tile, refused an already-paired tile,
   * and verified a non-null issuer — exactly the guard order the screen `pair()`
   * path uses. The quota gate runs inside the mint transaction under the per-org
   * advisory lock, so the count→mint window cannot race a concurrent pair/bind.
   */
  async mintAndBuild(
    tile: VideoWallTile,
    issuedByUserId: string,
    meta: RequestMeta,
  ): Promise<PairResponseDto> {
    const rawToken = generateScreenToken();
    const tokenHash = hashToken(rawToken);

    try {
      await this.tileRepo.manager.transaction(async (manager) => {
        // Paired-display cap asserted FIRST, before any token field is stamped,
        // so an over-cap pair throws Forbidden(PlanLimitError) with the row left
        // untouched (tokenHash stays null). Tiles count toward the SAME org cap
        // as screens (ScreenQuotaService already unions both tables).
        await this.screenQuota.assertCanPairWithinQuota(
          tile.organizationId,
          manager,
        );
        tile.tokenHash = tokenHash;
        // Stamp the issue clock for the (future) WS gateway max-token-age check;
        // every fresh pair resets the age window.
        tile.tokenIssuedAt = new Date();
        // CK_video_wall_tiles_no_token_without_owner: owner + token stamped in the
        // SAME save so the constraint can never be momentarily violated.
        tile.createdByUserId = issuedByUserId;
        tile.lastIp = meta.ip;
        tile.userAgent = meta.userAgent;
        // status stays 'pairing' until the first heartbeat flips it online.
        await manager.getRepository(VideoWallTile).save(tile);
      });
    } catch (error: unknown) {
      // The quota gate throws a structured Forbidden(PlanLimitError); surface it
      // verbatim so the device sees the upgrade prompt, not a generic 500.
      if (error instanceof HttpException) {
        throw error;
      }
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to persist tile token for ' + tile.id + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to complete pairing');
    }

    this.logger.log(
      'Tile ' +
        tile.id +
        ' paired from ip=' +
        (meta.ip ?? 'unknown') +
        ' ua="' +
        (meta.userAgent ?? 'unknown') +
        '"',
    );

    const config = await this.buildConfigForTile(tile);
    return {
      screen: this.configBuilder.toTileScreenResponse(tile),
      token: rawToken,
      config,
    };
  }

  /**
   * Build the player config for an already-authenticated tile (the
   * `GET /v1/player/tile/config` path). Loads the tile's org (a missing org is a
   * data-integrity 404) and delegates to the tile config builder.
   */
  async getConfig(tile: VideoWallTile): Promise<PlayerConfigDto> {
    return this.buildConfigForTile(tile);
  }

  /**
   * Record a tile heartbeat: stamp liveness + network metadata and flip status.
   * A heartbeat means the device is alive, so any non-OFFLINE report maps to
   * `online`; an explicit OFFLINE maps to `offline`. Tiles carry no free-form
   * `metadata` column (unlike screens), so `deviceInfo` is validated by the
   * caller but not persisted. Persists via a targeted, tenant-scoped `update()`
   * of only the heartbeat-owned columns — never a full-entity save (ADR 168).
   */
  async recordHeartbeat(
    tile: VideoWallTile,
    status: ScreenStatus | undefined,
    meta: RequestMeta,
  ): Promise<Date> {
    const now = new Date();
    const tileStatus: VideoWallTileStatus =
      status === ScreenStatus.OFFLINE ? 'offline' : 'online';

    try {
      // Targeted update of ONLY the heartbeat-owned columns, mirroring the HTTP
      // screen heartbeat fix: a full `save(tile)` rewrites EVERY column from
      // the guard's connect-time snapshot and clobbers anything written
      // concurrently (viewport edits, renames) — the snapshot-clobber bug
      // class. The WHERE is tenant-scoped (id + organizationId), so a stale or
      // cross-org entity can never write another tile's row.
      const heartbeatUpdate: QueryDeepPartialEntity<VideoWallTile> = {
        lastSeenAt: now,
        status: tileStatus,
        lastIp: meta.ip,
        userAgent: meta.userAgent,
      };
      await this.tileRepo.update(
        { id: tile.id, organizationId: tile.organizationId },
        heartbeatUpdate,
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to persist heartbeat for tile ' + tile.id + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to record heartbeat');
    }

    this.logger.log('Heartbeat from tile ' + tile.id + ' status=' + tileStatus);
    return now;
  }

  /**
   * Shared tail for {@link mintAndBuild} + {@link getConfig}: load the tile's org
   * (tenant integrity) and build the tile-flavored {@link PlayerConfigDto}.
   */
  private async buildConfigForTile(
    tile: VideoWallTile,
  ): Promise<PlayerConfigDto> {
    const organization = await this.organizationRepo.findOne({
      where: { id: tile.organizationId },
    });
    if (!organization) {
      this.logger.error(
        'Tile ' + tile.id + ' has missing org ' + tile.organizationId,
      );
      throw new NotFoundException('Organization not found');
    }
    return this.configBuilder.buildTileConfig(tile, organization);
  }
}
