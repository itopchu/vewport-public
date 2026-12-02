import {
  BadRequestException,
  ConflictException,
  forwardRef,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, type EntityManager, QueryFailedError, Repository } from 'typeorm';
import type { EnvConfig } from '../../config/app.config';
import {
  DEFAULT_PLAYLIST_DEFAULTS,
  MediaAssetStatus,
  PlaylistBulkAction,
  type BulkResult,
  type AgentPublicationAutoWrapAdmission,
  type PlaylistDefaults,
  type ResolvedPlaylist,
  type ResolvedPlaylistItem,
  type TransitionConfig,
} from '@vewport/shared-types';
import { PlaylistChangedSignalService } from '../../common/signals/playlist-changed-signal.service';
import { runBulk } from '../../common/utils/bulk-runner';
import { likeContains } from '../../common/util/like-escape';
import {
  CompositionsService,
  type ResolveForPlayerOptions,
} from '../compositions/compositions.service';
import { Design } from '../designs/entities/design.entity';
import { MediaAsset } from '../media/entities/media-asset.entity';
import { ScreensService } from '../screens/screens.service';
import { AddPlaylistItemDto } from './dto/add-item.dto';
import { CreatePlaylistDto } from './dto/create-playlist.dto';
import { ListPlaylistsQueryDto } from './dto/list-playlists-query.dto';
import { ReorderPlaylistItemsDto } from './dto/reorder-items.dto';
import { UpdatePlaylistDto } from './dto/update-playlist.dto';
import { UpdatePlaylistItemDto } from './dto/update-item.dto';
import { PlaylistItem } from './entities/playlist-item.entity';
import { Playlist } from './entities/playlist.entity';

interface KeysetCursor {
  updatedAt: string;
  id: string;
}

function encodeCursor(c: KeysetCursor): string {
  return Buffer.from(JSON.stringify(c), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): KeysetCursor {
  try {
    const parsed = JSON.parse(
      Buffer.from(raw, 'base64url').toString('utf8'),
    ) as Partial<KeysetCursor>;
    if (typeof parsed.updatedAt !== 'string' || typeof parsed.id !== 'string') {
      throw new Error('malformed cursor payload');
    }
    return parsed as KeysetCursor;
  } catch {
    throw new ConflictException('Invalid pagination cursor');
  }
}

export interface PlaylistsListPage {
  data: Playlist[];
  nextCursor: string | null;
}

/**
 * Per-client ownership context (Phase 4b). Plumbed into the read/mutate
 * methods to enforce that a logged-in user only sees and modifies
 * playlists they created. `isSuperAdmin: true` disables the filter
 * (regulatory access). Optional on every method so internal callers
 * (the player resolver, the design fan-out helper) keep the
 * pre-Phase-4b unfiltered behaviour without fabricating a synthetic
 * user identity.
 */
export interface PlaylistOwnershipScope {
  userId: string;
  isSuperAdmin: boolean;
}

@Injectable()
export class PlaylistsService {
  private readonly logger = new Logger(PlaylistsService.name);

  constructor(
    @InjectRepository(Playlist)
    private readonly playlistRepo: Repository<Playlist>,
    @InjectRepository(PlaylistItem)
    private readonly itemRepo: Repository<PlaylistItem>,
    @InjectRepository(Design)
    private readonly designRepo: Repository<Design>,
    private readonly dataSource: DataSource,
    @Inject(forwardRef(() => ScreensService))
    private readonly screensService: ScreensService,
    @Inject(forwardRef(() => CompositionsService))
    private readonly compositions: CompositionsService,
    private readonly config: ConfigService<EnvConfig, true>,
    // P3 — appended LAST (not grouped with the other @InjectRepository params)
    // so the existing positional constructor mocks in the unit tests stay
    // aligned; only one new trailing arg is needed. Resolves a media asset for
    // the addItem `{ mediaId }` auto-wrap branch.
    @InjectRepository(MediaAsset)
    private readonly mediaRepo: Repository<MediaAsset>,
    // Perf Phase 3.4 — appended LAST and TS-optional for the same
    // mock-alignment reason as mediaRepo: the positional constructor stubs in
    // the unit tests simply omit it. In the real module graph SignalsModule
    // always provides it; @Optional() keeps any TestingModule that doesn't
    // import SignalsModule booting (the single `?.` call site is a no-op then).
    // Fired from fanOutPlaylistUpdated to invalidate the video-wall ticker's
    // zone-playlist cache.
    @Optional()
    private readonly playlistChangedSignal?: PlaylistChangedSignalService,
  ) {}

  /**
   * Live binding (Phase 6b): a Composition's placements just changed. Fan
   * out a fresh `content:updated` to every screen whose currently-bound
   * playlist contains this composition, so the edit reaches players live
   * (the player applies the payload directly — no reload). Resolves the
   * "Composition → PlaylistItem.composition_id → Playlist → Screen" chain
   * via the indexed `composition_id` column, then reuses the existing
   * playlist→screen emit per affected playlist.
   *
   * Gated by REALTIME_LIVE_BINDING (default off): when disabled this is a
   * no-op and composition edits surface only on the player's next natural
   * `/config` refetch — preserving pre-Phase-6 behaviour exactly. Always
   * fire-and-log; a gateway hiccup never propagates to the editor's save.
   */
  async notifyCompositionUpdated(
    orgId: string,
    compositionId: string,
    actorUserId?: string | null,
  ): Promise<void> {
    if (!this.config.get('REALTIME_LIVE_BINDING', { infer: true })) return;

    // Phase 6c: editor-presence broadcast — independent of whether this
    // composition is bound to any playlist/screen, an open composer
    // referencing it should learn it changed elsewhere. Flag-gated inside
    // the callee; fire-and-forget; never blocks the editor's save.
    await this.screensService
      .notifyEntityUpdated(orgId, 'composition', compositionId, actorUserId ?? null)
      .catch((e: unknown) => {
        const err = e instanceof Error ? e : new Error(String(e));
        this.logger.warn(
          'notifyEntityUpdated(composition) failed for ' + compositionId + ': ' + err.message,
        );
      });

    const rows = (await this.playlistRepo.manager.query(
      `SELECT DISTINCT pi."playlist_id" AS "playlistId"
         FROM "playlist_items" pi
         JOIN "playlists" p ON p."id" = pi."playlist_id"
        WHERE pi."composition_id" = $1
          AND p."organization_id" = $2`,
      [compositionId, orgId],
    )) as Array<{ playlistId: string }>;

    if (rows.length === 0) return;

    for (const { playlistId } of rows) {
      await this.fanOutPlaylistUpdated(orgId, playlistId, 'playlist-updated');
    }

    this.logger.log(
      'Live-binding: composition ' +
        compositionId +
        ' edit fanned out to ' +
        String(rows.length) +
        ' playlist(s) in org ' +
        orgId,
    );
  }

  // ---- Playlist CRUD ----

  // Note: createdByUserId is NOT NULL on Playlist (Phase 4b /
  // migration 1717100000000). Callers must always supply the creating
  // user id.
  async create(
    orgId: string,
    userId: string,
    dto: CreatePlaylistDto,
    manager?: EntityManager,
  ): Promise<Playlist> {
    if (manager && !manager.queryRunner?.isTransactionActive)
      throw new InternalServerErrorException(
        'Playlist creation requires an active supplied transaction',
      );
    const playlistRepo = manager?.getRepository(Playlist) ?? this.playlistRepo;
    const defaults: PlaylistDefaults = dto.defaults ?? DEFAULT_PLAYLIST_DEFAULTS;
    try {
      const playlist = playlistRepo.create({
        organizationId: orgId,
        name: dto.name,
        description: dto.description ?? null,
        defaults,
        itemCount: 0,
        totalDurationSeconds: 0,
        createdByUserId: userId,
      });
      const saved = await playlistRepo.save(playlist);
      this.logger.log('Created playlist ' + saved.id + ' for org ' + orgId);
      return saved;
    } catch (error: unknown) {
      if (error instanceof QueryFailedError) {
        this.logger.error(
          'Playlist creation failed',
          new Error('Sanitized playlist persistence failure').stack,
        );
      }
      throw error;
    }
  }

  async findAll(
    orgId: string,
    query: ListPlaylistsQueryDto,
    ownership?: PlaylistOwnershipScope,
  ): Promise<PlaylistsListPage> {
    const qb = this.playlistRepo
      .createQueryBuilder('p')
      .where('p.organizationId = :orgId', { orgId })
      .orderBy('p.updatedAt', 'DESC')
      .addOrderBy('p.id', 'DESC')
      .take(query.pageSize + 1);

    // Per-client ownership (Phase 4b): a logged-in user sees only
    // playlists they created. SUPER_ADMIN bypasses for regulatory
    // access. When ownership is omitted (internal/system callers,
    // the player resolver, the design fan-out helper), no filter is
    // applied.
    if (ownership && !ownership.isSuperAdmin) {
      qb.andWhere('p.createdByUserId = :creatorId', {
        creatorId: ownership.userId,
      });
    }

    if (query.q !== undefined && query.q.length > 0) {
      qb.andWhere("LOWER(p.name) LIKE :q ESCAPE '\\'", {
        q: likeContains(query.q),
      });
    }

    if (query.cursor !== undefined && query.cursor.length > 0) {
      const cursor = decodeCursor(query.cursor);
      qb.andWhere('(p.updatedAt < :cUpdatedAt OR (p.updatedAt = :cUpdatedAt AND p.id < :cId))', {
        cUpdatedAt: cursor.updatedAt,
        cId: cursor.id,
      });
    }

    const rows = await qb.getMany();
    let nextCursor: string | null = null;
    if (rows.length > query.pageSize) {
      const trimmed = rows.slice(0, query.pageSize);
      const last = trimmed[trimmed.length - 1]!;
      nextCursor = encodeCursor({
        updatedAt: last.updatedAt.toISOString(),
        id: last.id,
      });
      return { data: trimmed, nextCursor };
    }
    return { data: rows, nextCursor };
  }

  async findOne(
    orgId: string,
    id: string,
    ownership?: PlaylistOwnershipScope,
    manager?: EntityManager,
  ): Promise<Playlist> {
    const where =
      ownership && !ownership.isSuperAdmin
        ? { id, organizationId: orgId, createdByUserId: ownership.userId }
        : { id, organizationId: orgId };
    const playlist = await (manager?.getRepository(Playlist) ?? this.playlistRepo).findOne({
      where,
    });
    if (!playlist) {
      // 404 (not 403) for foreign rows so we don't leak existence of
      // other users' playlist ids.
      throw new NotFoundException('Playlist ' + id + ' not found in this organization');
    }
    return playlist;
  }

  async findOneWithItems(
    orgId: string,
    id: string,
    ownership?: PlaylistOwnershipScope,
  ): Promise<{ playlist: Playlist; items: PlaylistItem[] }> {
    const playlist = await this.findOne(orgId, id, ownership);
    const items = await this.itemRepo.find({
      where: { playlistId: id },
      order: { position: 'ASC' },
    });
    return { playlist, items };
  }

  async update(
    orgId: string,
    id: string,
    dto: UpdatePlaylistDto,
    ownership?: PlaylistOwnershipScope,
  ): Promise<Playlist> {
    const playlist = await this.findOne(orgId, id, ownership);
    if (dto.name !== undefined) playlist.name = dto.name;
    if (dto.description !== undefined) playlist.description = dto.description ?? null;
    if (dto.defaults !== undefined) playlist.defaults = dto.defaults;
    const saved = await this.playlistRepo.save(playlist);
    this.logger.log('Updated playlist ' + id);
    await this.fanOutPlaylistUpdated(orgId, id, 'playlist-updated');
    return saved;
  }

  async remove(orgId: string, id: string, ownership?: PlaylistOwnershipScope): Promise<void> {
    const playlist = await this.findOne(orgId, id, ownership);
    // Screens referencing this playlist will auto-null via ON DELETE SET NULL.
    // Collect BEFORE deleting; notify AFTER commit so the resolver sees the
    // null FK or a concurrent replacement and preserves schedule/alert/default.
    const affectedScreenIds = await this.affectedScreenIds(orgId, id);
    await this.playlistRepo.remove(playlist);
    this.logger.log('Removed playlist ' + id);
    for (const screenId of affectedScreenIds) {
      await this.screensService.emitPlaylistUnassigned(orgId, screenId).catch((e: unknown) => {
        const err = e instanceof Error ? e : new Error(String(e));
        this.logger.warn('emitPlaylistUnassigned failed: ' + err.message);
      });
    }
  }

  /**
   * Apply a bulk action to a batch of playlists. Each id is fanned out
   * over the matching EXISTING single-item method (`remove`) inside its
   * own try/catch — a per-id failure (cross-tenant id, already-deleted
   * id) does not abort or roll back the rest. Tenant isolation is
   * unchanged: every per-id call stays org-scoped via `remove`'s
   * `findOne`. The id-count cap is enforced upstream by the DTO's
   * `@ArrayMaxSize`.
   */
  async bulkAction(
    orgId: string,
    ids: string[],
    action: PlaylistBulkAction,
    ownership?: PlaylistOwnershipScope,
  ): Promise<BulkResult> {
    this.logger.log(
      'Bulk action "' + action + '" on ' + String(ids.length) + ' playlist(s) in org ' + orgId,
    );

    let result: BulkResult;
    switch (action) {
      case PlaylistBulkAction.DELETE:
        result = await runBulk(ids, (id) => this.remove(orgId, id, ownership));
        break;
      default: {
        // Exhaustiveness guard — a new enum member without a case here
        // is a compile error rather than a silent no-op.
        const exhaustive: never = action;
        throw new Error('Unhandled playlist bulk action: ' + String(exhaustive));
      }
    }

    this.logger.log(
      'Bulk action "' +
        action +
        '" completed in org ' +
        orgId +
        ': ' +
        String(result.succeeded.length) +
        ' succeeded, ' +
        String(result.failed.length) +
        ' failed',
    );
    return result;
  }

  // ---- Item CRUD ----

  async addItem(
    orgId: string,
    id: string,
    dto: AddPlaylistItemDto,
    ownership?: PlaylistOwnershipScope,
    manager?: EntityManager,
    publication?: AgentPublicationAutoWrapAdmission,
  ): Promise<PlaylistItem> {
    if (manager && !manager.queryRunner?.isTransactionActive)
      throw new InternalServerErrorException(
        'Playlist item requires an active supplied transaction',
      );
    const itemRepo = manager?.getRepository(PlaylistItem) ?? this.itemRepo;
    const designRepo = manager?.getRepository(Design) ?? this.designRepo;
    const mediaRepo = manager?.getRepository(MediaAsset) ?? this.mediaRepo;
    const playlist = manager
      ? await this.findOne(orgId, id, ownership, manager)
      : await this.findOne(orgId, id, ownership);
    // Resolve the content reference to a compositionId. The Composition
    // is the content unit since Phase 3; the legacy `{designId}` body is
    // a compat shim that auto-wraps the design in a single-placement
    // composition (dedup'd per design). Exactly one of compositionId /
    // designId must be supplied.
    let compositionId: string;
    if (dto.compositionId) {
      // Throws 404 (tenant + per-client ownership enforced) if not visible.
      const composition = manager
        ? await this.compositions.findOne(orgId, dto.compositionId, ownership, manager)
        : await this.compositions.findOne(orgId, dto.compositionId, ownership);
      compositionId = composition.id;
    } else if (dto.designId) {
      // Cross-user content rule (Phase 4b): the referenced design must be
      // owned by the same user that owns the playlist (or SUPER_ADMIN).
      const designWhere =
        ownership && !ownership.isSuperAdmin
          ? {
              id: dto.designId,
              organizationId: orgId,
              createdById: ownership.userId,
            }
          : { id: dto.designId, organizationId: orgId };
      const design = await designRepo.findOne({
        where: designWhere,
        ...(manager ? { lock: { mode: 'pessimistic_read' as const } } : {}),
      });
      if (!design) {
        throw new NotFoundException('Design ' + dto.designId + ' not found in this organization');
      }
      if (manager && design.canvasData === null)
        throw new ConflictException('Design has no saved canvas data');
      const auto = manager
        ? await this.compositions.findOrCreateAutoForDesign(design, manager, publication)
        : await this.compositions.findOrCreateAutoForDesign(design);
      compositionId = auto.id;
    } else if (dto.mediaId) {
      // P3 — a media asset (e.g. a generated image) auto-wraps full-bleed into
      // a single-placement composition, mirroring the design shim. Per-client
      // ownership: the media must be owned by the same user (or SUPER_ADMIN).
      const mediaWhere =
        ownership && !ownership.isSuperAdmin
          ? {
              id: dto.mediaId,
              organizationId: orgId,
              uploadedByUserId: ownership.userId,
            }
          : { id: dto.mediaId, organizationId: orgId };
      const media = await mediaRepo.findOne({
        where: mediaWhere,
        ...(manager ? { lock: { mode: 'pessimistic_read' as const } } : {}),
      });
      if (!media) {
        throw new NotFoundException('Media ' + dto.mediaId + ' not found in this organization');
      }
      if (manager && media.status !== MediaAssetStatus.READY)
        throw new ConflictException('Media must be ready before publication');
      const mediaInput = {
        id: media.id,
        organizationId: media.organizationId,
        uploadedByUserId: media.uploadedByUserId,
        originalName: media.originalName,
        width: media.width,
        height: media.height,
        // Moderation (Workstream E): the wrapper refuses taken-down media.
        disabledAt: media.disabledAt,
      };
      const auto = manager
        ? await this.compositions.findOrCreateAutoForMedia(mediaInput, manager)
        : await this.compositions.findOrCreateAutoForMedia(mediaInput);
      compositionId = auto.id;
    } else {
      throw new BadRequestException(
        'Exactly one of compositionId / designId / mediaId is required',
      );
    }

    const position =
      (
        await itemRepo
          .createQueryBuilder('i')
          .select('COALESCE(MAX(i.position), -1) + 1', 'next')
          .where('i.playlistId = :id', { id })
          .getRawOne<{ next: string }>()
      )?.next ?? '0';

    // Phase 7: the legacy `design_id` column was dropped. The `{designId}`
    // REQUEST shape is still accepted as a convenience (it auto-wraps the
    // design in a composition above and sets compositionId); we just no
    // longer persist the raw design reference on the item.
    const saved = await itemRepo.save(
      itemRepo.create({
        playlistId: id,
        compositionId,
        position: Number(position),
        durationSecondsOverride: dto.durationSecondsOverride ?? null,
        transitionOverride: dto.transitionOverride ?? null,
        // Explicit null (or omitted) ⇒ legacy duration behaviour.
        advance: dto.advance ?? null,
      }),
    );

    await this.recomputeTotals(orgId, id, manager);
    void playlist; // used implicitly for auth
    this.logger.log('Added item ' + saved.id + ' to playlist ' + id);
    if (!manager) await this.fanOutPlaylistUpdated(orgId, id, 'playlist-updated');
    return saved;
  }

  async updateItem(
    orgId: string,
    id: string,
    itemId: string,
    dto: UpdatePlaylistItemDto,
    ownership?: PlaylistOwnershipScope,
  ): Promise<PlaylistItem> {
    await this.findOne(orgId, id, ownership);
    const item = await this.itemRepo.findOne({
      where: { id: itemId, playlistId: id },
    });
    if (!item) {
      throw new NotFoundException('Playlist item ' + itemId + ' not found');
    }
    if (dto.durationSecondsOverride !== undefined) {
      item.durationSecondsOverride = dto.durationSecondsOverride;
    }
    if (dto.transitionOverride !== undefined) {
      item.transitionOverride = dto.transitionOverride;
    }
    if (dto.advance !== undefined) {
      // Explicit null clears the policy (back to legacy duration behaviour);
      // undefined leaves it unchanged — mirrors the override fields above.
      item.advance = dto.advance;
    }
    const saved = await this.itemRepo.save(item);
    await this.recomputeTotals(orgId, id);
    await this.fanOutPlaylistUpdated(orgId, id, 'playlist-updated');
    return saved;
  }

  async removeItem(
    orgId: string,
    id: string,
    itemId: string,
    ownership?: PlaylistOwnershipScope,
  ): Promise<void> {
    await this.findOne(orgId, id, ownership);
    const item = await this.itemRepo.findOne({
      where: { id: itemId, playlistId: id },
    });
    if (!item) {
      throw new NotFoundException('Playlist item ' + itemId + ' not found');
    }
    const removedPosition = item.position;
    await this.itemRepo.remove(item);
    // Compact positions after the removed item.
    await this.itemRepo
      .createQueryBuilder()
      .update(PlaylistItem)
      .set({ position: () => 'position - 1' })
      .where('playlistId = :id AND position > :pos', {
        id,
        pos: removedPosition,
      })
      .execute();
    await this.recomputeTotals(orgId, id);
    await this.fanOutPlaylistUpdated(orgId, id, 'playlist-updated');
  }

  async reorderItems(
    orgId: string,
    id: string,
    dto: ReorderPlaylistItemsDto,
    ownership?: PlaylistOwnershipScope,
  ): Promise<PlaylistItem[]> {
    await this.findOne(orgId, id, ownership);
    const current = await this.itemRepo.find({
      where: { playlistId: id },
      order: { position: 'ASC' },
    });
    if (current.length !== dto.itemIds.length) {
      throw new BadRequestException(
        'itemIds length mismatch: have ' + current.length + ', received ' + dto.itemIds.length,
      );
    }
    const currentIds = new Set(current.map((i) => i.id));
    for (const id2 of dto.itemIds) {
      if (!currentIds.has(id2)) {
        throw new BadRequestException('itemIds contains unknown id ' + id2);
      }
    }

    // Two-step reorder to sidestep UQ (playlist_id, position): push existing
    // positions into a disjoint range, then assign the final order.
    await this.dataSource.transaction(async (trx) => {
      const items = trx.getRepository(PlaylistItem);
      await items
        .createQueryBuilder()
        .update(PlaylistItem)
        .set({ position: () => 'position + 100000' })
        .where('playlistId = :id', { id })
        .execute();
      for (let i = 0; i < dto.itemIds.length; i += 1) {
        await items.update({ id: dto.itemIds[i]! }, { position: i });
      }
    });

    await this.fanOutPlaylistUpdated(orgId, id, 'playlist-item-reordered');
    return this.itemRepo.find({
      where: { playlistId: id },
      order: { position: 'ASC' },
    });
  }

  // ---- Player-facing helpers ----

  /**
   * `options` (consumer distinction, threaded verbatim into
   * `CompositionsService.resolveManyForPlayer`): omit — or leave `includeHls`
   * unset — for PLAYER consumers (config builder, screen fan-out, wall
   * ticker); pass `{ includeHls: false }` from DASHBOARD resolved routes so
   * previews never receive per-video HLS manifest URLs.
   */
  async resolveForPlayer(
    orgId: string,
    playlistId: string,
    options?: ResolveForPlayerOptions,
  ): Promise<ResolvedPlaylist | null> {
    // COUPLING: the missing-row check below is this method's ONLY null
    // condition, and ScreensService.gatePlaylistArm mirrors it with an
    // id-only probe so the schedule ticker's identity phase agrees with the
    // full resolve (PERFORMANCE_PLAN Phase 3.1). Adding another null
    // condition here requires updating that probe in the
    // same change, or the ticker re-pushes affected screens every 60s.
    if (!orgId || !playlistId)
      throw new BadRequestException('Organization and playlist are required');
    const playlist = await this.playlistRepo.findOne({
      where: { id: playlistId, organizationId: orgId },
    });
    if (!playlist) return null;
    const items = await this.itemRepo.find({
      where: { playlistId },
      order: { position: 'ASC' },
    });

    // Phase 7: every item resolves through its `compositionId` — the
    // legacy single-design path (item.designId) was dropped along with the
    // `playlist_items.design_id` column (designs that should live in a
    // playlist are now wrapped in a composition at write time). An item
    // with no resolvable composition is skipped rather than sinking the
    // whole playlist.
    // Performance Plan 3.4: every referenced composition resolves through
    // ONE batched call (one org-scoped composition load + shared design/
    // media/stream collection loads) instead of a sequential per-item
    // resolve. Duplicate compositionIds across items resolve once and share
    // the resolved object — safe, because no consumer mutates the resolved
    // tree in place (the player-api payload signer clones as it walks;
    // every other consumer serializes).
    const compositionIds: string[] = [];
    for (const item of items) {
      if (item.compositionId) compositionIds.push(item.compositionId);
    }
    const outcomes = await this.compositions.resolveManyForPlayer(
      playlist.organizationId,
      compositionIds,
      options,
    );

    const resolved: ResolvedPlaylistItem[] = [];
    for (const item of items) {
      if (!item.compositionId) continue;
      const compositionId = item.compositionId;

      const outcome = outcomes.get(compositionId);
      if (!outcome || !outcome.ok) {
        // A dangling / unresolvable composition reference must not sink
        // the whole playlist — skip just this item (the same isolation
        // contract as the old per-item try/catch; the batch resolver
        // reports the identical per-composition error).
        const err = outcome
          ? outcome.error
          : new Error('composition missing from batch resolution');
        this.logger.warn(
          'Playlist ' +
            playlistId +
            ' item ' +
            item.id +
            ' references unresolvable composition ' +
            compositionId +
            ': ' +
            err.message,
        );
        continue;
      }
      const composition = outcome.composition;

      // Duration is owned by the playlist item: a per-item override when
      // set, otherwise the playlist's default.
      const override = item.durationSecondsOverride;
      const baseDuration =
        override !== null && override > 0 ? override : playlist.defaults.itemDurationSeconds;

      // RESOLVER INVARIANT: durationSeconds is ALWAYS populated so the
      // runner has a safety-net timer in EVERY advance mode (a non-endable
      // composition — image / design / embed — or a stalled video never
      // freezes the channel). The advance config can refine the safety net:
      //  - duration / onEnd  → its own durationSeconds when supplied;
      //  - replays           → baseDuration * replays;
      //  - maxTimeOrReplays  → maxSeconds.
      // All clamped to be at least the base duration so we never undershoot.
      const advance = item.advance ?? null;
      const durationSeconds = this.safetyNetSeconds(advance, baseDuration);

      const transition: TransitionConfig = item.transitionOverride ?? playlist.defaults.transition;

      resolved.push({
        id: item.id,
        compositionId,
        composition,
        durationSeconds,
        transition,
        advance,
      });
    }
    return {
      id: playlist.id,
      name: playlist.name,
      defaults: playlist.defaults,
      items: resolved,
      // Global-clock anchor: the playlist's immutable createdAt. Every screen
      // computes the same current item + offset from this, so screens on one
      // playlist stay phase-aligned and a late-joiner resumes at the current
      // position rather than restarting at item 0 (mirrors the video-wall
      // syncEpochMs, here always-on since it strictly improves alignment and
      // degrades to free-run for any unbounded playlist).
      syncEpochMs: playlist.createdAt.getTime(),
    };
  }

  // Phase 7: `fanOutDesignUpdatedToPlaylists` was removed. It joined on the
  // now-dropped `playlist_items.design_id` and had no callers — a design
  // edit already fans out to screens via the Phase-6a/6b composition path
  // (composition_design_refs → compositions → playlist_items.composition_id
  // → playlists → screens), driven by ScreensService
  // .notifyDesignUpdatedViaCompositions. This helper was fully redundant
  // with that and is gone.

  // ---- Private ----

  /**
   * The safety-net duration (seconds) the player arms in EVERY advance mode.
   * `baseDuration` is the item's resolved duration (durationSecondsOverride ??
   * playlist default) — and it is now the SINGLE source of the cap. The advance
   * policy only chooses WHEN to advance early; it no longer carries its own
   * `durationSeconds` / `maxSeconds` (those are ignored even if a legacy row
   * still has them), which is what makes the editor's row Duration field always
   * authoritative — including for video (the "video duration doesn't work" fix):
   *
   *  - null / 'duration' → the base duration;
   *  - 'onEnd'           → the base duration as the safety net;
   *  - 'replays'         → base × replays (enough wall-clock for N plays);
   *  - 'maxTimeOrReplays'→ the base duration as the max-time cap.
   *
   * Pure + total: a malformed/absent replay count falls back so the resolver
   * never emits a null/NaN net. The result is the same number
   * {@link recomputeTotals} uses for the playlist length estimate.
   */
  private safetyNetSeconds(
    advance: { mode: string; replays?: number } | null,
    baseDuration: number,
  ): number {
    if (!advance) return baseDuration;
    switch (advance.mode) {
      case 'duration':
      case 'onEnd':
      case 'maxTimeOrReplays':
        // Cap is always the item's own duration — no per-advance override.
        return baseDuration;
      case 'replays': {
        // Enough wall-clock for N end-to-end plays of a base-length clip.
        const replays = advance.replays ?? 1;
        const factor = Number.isFinite(replays) && replays > 0 ? replays : 1;
        const total = baseDuration * factor;
        return total > 0 ? total : baseDuration;
      }
      default:
        // Unknown mode (forward-compat): fall back to the base duration.
        return baseDuration;
    }
  }

  private async recomputeTotals(
    orgId: string,
    playlistId: string,
    manager?: EntityManager,
  ): Promise<void> {
    const itemRepo = manager?.getRepository(PlaylistItem) ?? this.itemRepo;
    const playlistRepo = manager?.getRepository(Playlist) ?? this.playlistRepo;
    const playlist = await playlistRepo.findOne({
      where: { id: playlistId, organizationId: orgId },
    });
    if (!playlist) return;
    const items = await itemRepo.find({ where: { playlistId } });
    const itemCount = items.length;
    let total = 0;
    for (const item of items) {
      // Per-item override when set and positive, else the playlist default.
      const override = item.durationSecondsOverride;
      const baseDuration =
        override !== null && override > 0 ? override : playlist.defaults.itemDurationSeconds;
      // Use the same safety-net estimate the resolver emits, so a replays /
      // maxTimeOrReplays item contributes a realistic length to the total
      // rather than just its base duration.
      total += this.safetyNetSeconds(item.advance ?? null, baseDuration);
    }
    await playlistRepo.update(
      { id: playlistId, organizationId: orgId },
      { itemCount, totalDurationSeconds: total },
    );
  }

  private async affectedScreenIds(orgId: string, playlistId: string): Promise<string[]> {
    return this.screensService.findScreenIdsByPlaylistId(orgId, playlistId);
  }

  private async fanOutPlaylistUpdated(
    orgId: string,
    playlistId: string,
    reason: 'playlist-updated' | 'playlist-item-reordered',
  ): Promise<void> {
    // Every playlist write path funnels through here, so this single call
    // invalidates the video-wall ticker's zone-playlist cache in-process
    // (see PlaylistChangedSignalService). Fired BEFORE the WS fan-out so a
    // notify failure can never skip the invalidation; the signal never throws.
    this.playlistChangedSignal?.notifyPlaylistChanged(playlistId);
    try {
      await this.screensService.notifyPlaylistUpdated(orgId, playlistId, reason);
    } catch (e: unknown) {
      const err = e instanceof Error ? e : new Error(String(e));
      this.logger.warn('notifyPlaylistUpdated failed for ' + playlistId + ': ' + err.message);
    }
  }
}
