import {
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { In, QueryFailedError, Repository } from 'typeorm';
import type { DirectElement, Zone } from '@vewport/shared-types';
import { assertNoForeignMediaRefs } from '../../common/media-ownership/media-ref-extractor';
import { likeContains } from '../../common/util/like-escape';
import {
  THUMBNAIL_QUEUE,
  type ThumbnailJobData,
} from '../../workers/thumbnail.constants';
import { MediaAsset } from '../media/entities/media-asset.entity';
import { ScreensGateway } from '../screens/gateways/screens.gateway';
import { CreateVideoWallDto } from './dto/create-video-wall.dto';
import { VideoWallQueryDto } from './dto/video-wall-query.dto';
import { UpdateVideoWallDto } from './dto/update-video-wall.dto';
import { VideoWall } from './entities/video-wall.entity';
import { VideoWallTile } from './entities/video-wall-tile.entity';

/** One page of video walls plus the opaque cursor for the next page. */
export interface VideoWallsListPage {
  data: VideoWall[];
  nextCursor: string | null;
}

/**
 * Per-client ownership context (Phase 4b). Plumbed into the read/mutate
 * methods to enforce that a logged-in user only sees and modifies
 * video walls they created. `isSuperAdmin: true` disables the filter
 * (regulatory access). Optional on every method so internal callers
 * (workers, system fan-out) keep the pre-Phase-4b unfiltered behaviour
 * without fabricating a synthetic user identity.
 */
export interface VideoWallOwnershipScope {
  userId: string;
  isSuperAdmin: boolean;
}

/** Decoded shape of the opaque keyset-pagination cursor. */
interface KeysetCursor {
  createdAt: string;
  id: string;
}

/**
 * Business logic for the org-scoped `video-walls` resource.
 *
 * Every query is tenant-isolated — `findOne` / `findAll` always filter
 * by `organizationId`, so a video-wall id from another org reads as a 404.
 * Mirrors {@link DesignsService}: keyset pagination, `QueryFailedError`
 * unwrapping, a Logger line on every mutation.
 */
@Injectable()
export class VideoWallsService {
  private readonly logger = new Logger(VideoWallsService.name);

  constructor(
    @InjectRepository(VideoWall)
    private readonly videoWallRepo: Repository<VideoWall>,
    @InjectRepository(MediaAsset)
    private readonly mediaRepo: Repository<MediaAsset>,
    @InjectRepository(VideoWallTile)
    private readonly tileRepo: Repository<VideoWallTile>,
    private readonly screensGateway: ScreensGateway,
    @InjectQueue(THUMBNAIL_QUEUE)
    private readonly thumbnailQueue: Queue<ThumbnailJobData>,
  ) {}

  // ---- Reads ----

  /**
   * Org-scoped, created-at-descending keyset-paged list. `pageSize + 1`
   * rows are fetched to detect whether a further page exists; the extra
   * row is trimmed and its predecessor encoded into `nextCursor`.
   */
  async findAll(
    orgId: string,
    query: VideoWallQueryDto,
    ownership?: VideoWallOwnershipScope,
  ): Promise<VideoWallsListPage> {
    const qb = this.videoWallRepo
      .createQueryBuilder('l')
      .where('l.organizationId = :orgId', { orgId })
      .orderBy('l.createdAt', 'DESC')
      .addOrderBy('l.id', 'DESC')
      .take(query.pageSize + 1);

    // Per-client ownership (Phase 4b): a logged-in user sees only
    // video walls they created. SUPER_ADMIN bypasses for regulatory
    // access. When ownership is omitted (internal/system callers,
    // sibling-service fan-out), no filter is applied.
    if (ownership && !ownership.isSuperAdmin) {
      qb.andWhere('l.createdById = :creatorId', {
        creatorId: ownership.userId,
      });
    }

    if (query.search !== undefined && query.search.length > 0) {
      qb.andWhere("LOWER(l.name) LIKE :search ESCAPE '\\'", {
        search: likeContains(query.search),
      });
    }

    if (query.cursor !== undefined && query.cursor.length > 0) {
      const cursor = decodeCursor(query.cursor);
      qb.andWhere(
        '(l.createdAt < :cCreatedAt OR (l.createdAt = :cCreatedAt AND l.id < :cId))',
        { cCreatedAt: cursor.createdAt, cId: cursor.id },
      );
    }

    const rows = await qb.getMany();

    if (rows.length > query.pageSize) {
      const trimmed = rows.slice(0, query.pageSize);
      const last = trimmed[trimmed.length - 1];
      const nextCursor = encodeCursor({
        createdAt: last.createdAt.toISOString(),
        id: last.id,
      });
      return { data: trimmed, nextCursor };
    }
    return { data: rows, nextCursor: null };
  }

  /**
   * Tenant-isolated single read. A cross-org id reads as a 404. When
   * an `ownership` scope is supplied and the caller is NOT a
   * SUPER_ADMIN, a foreign-creator row also reads as a 404 — we
   * don't leak existence of other users' video-wall ids.
   */
  async findOne(
    orgId: string,
    id: string,
    ownership?: VideoWallOwnershipScope,
  ): Promise<VideoWall> {
    const where =
      ownership && !ownership.isSuperAdmin
        ? { id, organizationId: orgId, createdById: ownership.userId }
        : { id, organizationId: orgId };
    const videoWall = await this.videoWallRepo.findOne({ where });
    if (!videoWall) {
      throw new NotFoundException(
        'VideoWall ' + id + ' not found in this organization',
      );
    }
    return videoWall;
  }

  // ---- Writes ----

  /**
   * Create a new video wall in the caller's organization.
   *
   * `userId` is now NOT NULL on VideoWall.createdById (Phase 4b /
   * migration 1717000000000), so callers must always supply a real
   * user id.
   *
   * When `ownership` is provided, the cross-user media reference rule
   * is enforced: any `mediaId`/`mediaAssetId`/`assetId` field or
   * `/media/<uuid>` URL embedded in the supplied zones / elements
   * that belongs to a DIFFERENT user in the same org causes
   * a 422 `MEDIA_OWNERSHIP_VIOLATION`. SUPER_ADMIN bypasses.
   */
  async create(
    orgId: string,
    userId: string,
    dto: CreateVideoWallDto,
    ownership?: VideoWallOwnershipScope,
  ): Promise<VideoWall> {
    if (ownership) {
      await assertNoForeignMediaRefs(
        this.mediaRepo,
        orgId,
        ownership.userId,
        ownership.isSuperAdmin,
        {
          zones: dto.zones,
          elements: dto.elements,
        },
      );
    }

    const entity = this.videoWallRepo.create({
      organizationId: orgId,
      name: dto.name,
      virtualW: dto.virtualW ?? 1920,
      virtualH: dto.virtualH ?? 1080,
      zones: (dto.zones ?? []) as Zone[],
      elements: (dto.elements ?? []) as DirectElement[],
      createdById: userId,
      lastEditedById: userId,
    });

    let saved: VideoWall;
    try {
      saved = await this.videoWallRepo.save(entity);
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'create');
    }

    this.logger.log(
      'Created video wall ' +
        saved.id +
        ' (name="' +
        saved.name +
        '") in org ' +
        orgId,
    );
    return saved;
  }

  /**
   * Patch a video wall. Only the fields present on `dto` are changed; the
   * `zones` / `elements` arrays, when supplied, replace the persisted
   * collection wholesale.
   */
  async update(
    orgId: string,
    userId: string | null,
    id: string,
    dto: UpdateVideoWallDto,
    ownership?: VideoWallOwnershipScope,
  ): Promise<VideoWall> {
    const videoWall = await this.findOne(orgId, id, ownership);

    // Cross-user media reference rule (Phase 4b): the update payload
    // may only reference media owned by the saving user. Run BEFORE
    // mutating the entity so a 422 leaves the persisted row
    // untouched.
    if (ownership) {
      await assertNoForeignMediaRefs(
        this.mediaRepo,
        orgId,
        ownership.userId,
        ownership.isSuperAdmin,
        {
          zones: dto.zones,
          elements: dto.elements,
        },
      );
    }

    if (dto.name !== undefined) videoWall.name = dto.name;
    if (dto.virtualW !== undefined) videoWall.virtualW = dto.virtualW;
    if (dto.virtualH !== undefined) videoWall.virtualH = dto.virtualH;
    if (dto.zones !== undefined) videoWall.zones = dto.zones as Zone[];
    if (dto.elements !== undefined) {
      videoWall.elements = dto.elements as DirectElement[];
    }
    videoWall.lastEditedById = userId;

    let saved: VideoWall;
    try {
      saved = await this.videoWallRepo.save(videoWall);
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'update');
    }

    this.logger.log('Updated video wall ' + saved.id + ' in org ' + orgId);

    // Fan a `config:updated` push out to every tile currently displaying this
    // video wall, so its player refetches `GET /v1/player/tile/config` and
    // re-renders against the edited zones / playlists / viewports.
    this.notifyWall(saved.id, 'update');

    return saved;
  }

  /** Delete a video wall. Tenant-isolated — a cross-org id reads as a 404. */
  async remove(
    orgId: string,
    id: string,
    ownership?: VideoWallOwnershipScope,
  ): Promise<void> {
    const videoWall = await this.findOne(orgId, id, ownership);

    // Tell the wall's tiles before deletion: the DB FK cascade is about to
    // remove their rows, so the player's next config fetch will come back
    // empty — pushing `config:updated` makes that re-fetch immediate rather
    // than waiting for an incidental player reload.
    this.notifyWall(id, 'delete');

    try {
      await this.videoWallRepo.remove(videoWall);
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'remove');
    }
    this.logger.log('Deleted video wall ' + id + ' from org ' + orgId);
  }

  /**
   * Push one `config:updated` to the wall's room (`videowall:<id>`) so every
   * connected tile re-fetches `GET /v1/player/tile/config` after a video-wall
   * edit or deletion. Since the P7 cutover this wall-room emit is THE push
   * path to a wall's panels — tiles join only this room at connect. Emitting
   * to an empty room is a harmless no-op.
   *
   * Defensive by design: the video-wall mutation has already succeeded, so a
   * gateway failure here must never propagate — it is caught and logged via
   * the NestJS {@link Logger}; a missed real-time push degrades to the
   * player's next incidental config refresh, never a failed save.
   */
  private notifyWall(videoWallId: string, op: 'update' | 'delete'): void {
    try {
      this.screensGateway.emitConfigUpdatedToWall(videoWallId);
      this.logger.log(
        'Notified wall room of video wall ' + videoWallId + ' ' + op,
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to emit config:updated to wall room on video-wall ' +
          op +
          ' (video wall ' +
          videoWallId +
          '): ' +
          err.message,
        err.stack,
      );
    }
  }

  /**
   * Grouped tile count per wall — one `COUNT(*) GROUP BY video_wall_id` query
   * for a whole list page (never N+1). Walls with zero tiles are simply
   * absent from the map; callers default to 0. Tenant-scoped: only tiles in
   * `orgId` are counted (a tile can only reference a wall in its own org, so
   * this is belt-and-suspenders).
   */
  async countTilesByWall(
    orgId: string,
    wallIds: readonly string[],
  ): Promise<Map<string, number>> {
    if (wallIds.length === 0) {
      return new Map();
    }
    try {
      const rows = await this.tileRepo
        .createQueryBuilder('t')
        .select('t.video_wall_id', 'wallId')
        .addSelect('COUNT(*)', 'count')
        .where('t.organizationId = :orgId', { orgId })
        .andWhere({ videoWallId: In([...wallIds]) })
        .groupBy('t.video_wall_id')
        .getRawMany<{ wallId: string; count: string }>();
      return new Map(rows.map((r) => [r.wallId, Number(r.count) || 0]));
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to count tiles for ' +
          String(wallIds.length) +
          ' wall(s) in org ' +
          orgId +
          ': ' +
          err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to count video-wall tiles');
    }
  }

  // ---- Thumbnail ----

  /**
   * Enqueue a `thumbnail-gen` job for this video wall (Feature 7; mirrors
   * `DesignsService.enqueueThumbnail`). The tenant + ownership gate runs
   * first so a cross-tenant or foreign-owned id 404s before any job is
   * queued. A Redis/enqueue failure is logged and swallowed — the save that
   * triggered this has already succeeded.
   */
  async enqueueThumbnail(
    orgId: string,
    id: string,
    pngBytesBase64: string,
    ownership?: VideoWallOwnershipScope,
  ): Promise<void> {
    await this.findOne(orgId, id, ownership);
    try {
      await this.thumbnailQueue.add('generate', {
        entityKind: 'videowall',
        entityId: id,
        organizationId: orgId,
        pngBytesBase64,
      });
      this.logger.log(
        'Enqueued thumbnail job for video wall ' + id + ' in org ' + orgId,
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Failed to enqueue thumbnail for video wall ' +
          id +
          ': ' +
          err.message,
      );
    }
  }

  // ---- Internals ----

  /**
   * Normalize a persistence failure into a typed NestJS exception.
   * A unique-constraint violation surfaces as a 409; anything else is
   * logged with its stack and surfaced as a generic 500.
   */
  private wrapPersistError(error: unknown, op: string): Error {
    if (error instanceof QueryFailedError) {
      const msg = error.message.toLowerCase();
      if (msg.includes('duplicate') || msg.includes('unique')) {
        return new ConflictException(
          'VideoWall already exists with a conflicting unique field',
        );
      }
    }
    const err = error instanceof Error ? error : new Error(String(error));
    this.logger.error(
      'VideoWallsService.' + op + ' failed: ' + err.message,
      err.stack,
    );
    return new InternalServerErrorException('Failed to ' + op + ' video wall');
  }
}

/** Encode a keyset cursor to an opaque, URL-safe base64 token. */
function encodeCursor(cursor: KeysetCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

/**
 * Decode an opaque cursor token. A malformed token is a client error,
 * surfaced as a 409 (matching `DesignsService`'s cursor handling).
 */
function decodeCursor(raw: string): KeysetCursor {
  try {
    const json = Buffer.from(raw, 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as unknown;
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      typeof (parsed as KeysetCursor).createdAt !== 'string' ||
      typeof (parsed as KeysetCursor).id !== 'string'
    ) {
      throw new Error('malformed cursor payload');
    }
    return parsed as KeysetCursor;
  } catch {
    throw new ConflictException('Invalid pagination cursor');
  }
}
