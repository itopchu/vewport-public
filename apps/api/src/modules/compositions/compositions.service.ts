import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
  forwardRef,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { EntityManager, In, IsNull, QueryFailedError, Repository } from 'typeorm';
import {
  CompositionStatus,
  MediaType,
  StreamProtocol,
  detectEmbed,
  type AudioTrack,
  type AgentPublicationAutoWrapAdmission,
  type CompositionDependents,
  type OptimizedImageVariants,
  type OptimizedImageWidth,
  type Placement,
  type ResolvedAudioTrack,
  type ResolvedComposition,
  type ResolvedPlacement,
  type ResolvedPlacementContent,
} from '@vewport/shared-types';
import { Design } from '../designs/entities/design.entity';
import { likeContains } from '../../common/util/like-escape';
import { MediaAsset } from '../media/entities/media-asset.entity';
import { StreamConnection } from '../media/entities/stream-connection.entity';
import { hasTokenHlsManifests } from '../media/hls-token-manifests';
import { hlsTokenManifestKey } from '../media/media-keys';
import { MediaTokenService } from '../media/services/media-token.service';
import { MediaUrlSigner } from '../media/services/media-url-signer.service';
import { PlayerHlsUrlSigner } from '../media/services/player-hls-url-signer.service';
import { PLAYER_MEDIA_SIGN_TTL_SECONDS } from '../media/services/player-payload-signer.service';
import { StreamAuthResolver } from '../media/services/stream-auth-resolver.service';
import { CreateCompositionDto } from './dto/create-composition.dto';
import { DuplicateCompositionDto } from './dto/duplicate-composition.dto';
import { ListCompositionsQueryDto } from './dto/list-compositions-query.dto';
import { SavePlacementsDto } from './dto/save-placements.dto';
import { UpdateCompositionDto } from './dto/update-composition.dto';
import { PlaylistsService } from '../playlists/playlists.service';
import {
  THUMBNAIL_QUEUE,
  type ThumbnailJobData,
} from '../../workers/thumbnail.constants';
import { Composition } from './entities/composition.entity';

export interface CompositionsListPage {
  data: Composition[];
  nextCursor: string | null;
}

export interface PlacementsConflictDetails {
  latestVersion: number;
  latestPlacements: Placement[];
}

/**
 * Per-client ownership context (mirrors `DesignOwnershipScope`). Plumbed
 * into read/mutate methods so a logged-in user only sees and modifies
 * compositions they created. `isSuperAdmin: true` disables the filter
 * (regulatory access). Optional on every method so internal callers
 * keep the unfiltered behaviour.
 */
export interface CompositionOwnershipScope {
  userId: string;
  isSuperAdmin: boolean;
}

interface KeysetCursor {
  createdAt: string;
  id: string;
}

/** Distinct content ids referenced by a placements array. */
export interface PlacementContentRefs {
  designIds: string[];
  mediaAssetIds: string[];
}

/**
 * Consumer distinction for {@link CompositionsService.resolveForPlayer}
 * (threaded through `PlaylistsService.resolveForPlayer`).
 *
 * `includeHls` (default TRUE — the player contract this method is named
 * for): emit `hlsManifestUrl` on transcoded VIDEO placements so the
 * renderer streams adaptively via hls.js. DASHBOARD resolved routes
 * (playlist `/:id/resolved` preview, admin composition viewer) pass
 * `includeHls: false`: a resolved payload rendered as a grid of
 * thumbs/previews would otherwise spin up one hls.js session per card,
 * and the raw progressive `url` beside it is the right preview source.
 */
export interface ResolveForPlayerOptions {
  includeHls?: boolean;
}

/**
 * Per-composition outcome of
 * {@link CompositionsService.resolveManyForPlayer}. `ok: false` carries
 * the error that composition's resolution raised — for a missing /
 * cross-org id this is the same `NotFoundException` (type AND message)
 * the single-form `resolveForPlayer` throws, so a caller's per-item warn
 * logs read identically to the sequential path.
 */
export type ResolveForPlayerOutcome =
  | { readonly ok: true; readonly composition: ResolvedComposition }
  | { readonly ok: false; readonly error: Error };

/**
 * Id-keyed collections shared by the single and batch player resolvers:
 * everything the placements (and audio tracks) of a set of compositions
 * reference, preloaded org-scoped. Lookups are by globally-unique id, so
 * a map covering the union of a set behaves identically to the
 * per-composition maps the sequential path built.
 */
interface ResolveContext {
  canvasByDesignId: Map<string, Design['canvasData']>;
  mediaById: Map<string, MediaAsset>;
  streamConnByAssetId: Map<string, StreamConnection>;
}

@Injectable()
export class CompositionsService {
  private readonly logger = new Logger(CompositionsService.name);

  constructor(
    @InjectRepository(Composition)
    private readonly compositionRepo: Repository<Composition>,
    @InjectRepository(Design)
    private readonly designRepo: Repository<Design>,
    @InjectRepository(MediaAsset)
    private readonly mediaRepo: Repository<MediaAsset>,
    @InjectRepository(StreamConnection)
    private readonly streamConnectionRepo: Repository<StreamConnection>,
    @Inject(forwardRef(() => PlaylistsService))
    private readonly playlists: PlaylistsService,
    @InjectQueue(THUMBNAIL_QUEUE)
    private readonly thumbnailQueue: Queue<ThumbnailJobData>,
    private readonly streamAuthResolver: StreamAuthResolver,
    private readonly mediaUrlSigner: MediaUrlSigner,
    private readonly playerHlsUrlSigner: PlayerHlsUrlSigner,
    private readonly mediaTokenService: MediaTokenService,
  ) {}

  // ───────────────────────────────────────────────────────────
  // Thumbnail
  // ───────────────────────────────────────────────────────────

  /**
   * Enqueue a `thumbnail-gen` job for this composition (mirrors
   * `DesignsService.enqueueThumbnail`). The tenant + ownership gate runs
   * first so a cross-tenant or foreign-owned id 404s before any job is
   * queued. A Redis/enqueue failure is logged and swallowed — the canvas
   * save that triggered this has already succeeded; a missing preview
   * thumbnail must never fail the save.
   */
  async enqueueThumbnail(
    orgId: string,
    id: string,
    pngBytesBase64: string,
    ownership?: CompositionOwnershipScope,
  ): Promise<void> {
    await this.findOne(orgId, id, ownership);
    try {
      await this.thumbnailQueue.add('generate', {
        entityKind: 'composition',
        entityId: id,
        organizationId: orgId,
        pngBytesBase64,
      });
      this.logger.log(
        'Enqueued thumbnail job for composition ' + id + ' in org ' + orgId,
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Failed to enqueue thumbnail for composition ' +
          id +
          ': ' +
          err.message,
      );
    }
  }

  /**
   * Phase 6b live binding: a placements edit just landed — fire-and-forget
   * fan out to every screen showing this composition (through any playlist
   * that contains it). Delegated to PlaylistsService, which owns the
   * playlist→screen emit and the REALTIME_LIVE_BINDING flag gate. Never
   * allowed to fail the save: a broken gateway must not block an editor.
   */
  private fanOutCompositionUpdated(
    orgId: string,
    compositionId: string,
    actorUserId: string | null,
  ): void {
    this.playlists
      .notifyCompositionUpdated(orgId, compositionId, actorUserId)
      .catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'notifyCompositionUpdated failed for composition ' +
            compositionId +
            ' in org ' +
            orgId +
            ': ' +
            err.message,
          err.stack,
        );
      });
  }

  // ───────────────────────────────────────────────────────────
  // Reads
  // ───────────────────────────────────────────────────────────

  async findAll(
    orgId: string,
    query: ListCompositionsQueryDto,
    ownership?: CompositionOwnershipScope,
  ): Promise<CompositionsListPage> {
    // List rows exclude `placements` — the layout blob the grid never reads.
    // CompositionMiniPreview already lazy-fetches the full composition when
    // it needs the geometry (and treats a missing array as []).
    const excluded = new Set(['placements']);
    const listColumns = this.compositionRepo.metadata.columns
      .filter((c) => !excluded.has(c.propertyName))
      .map((c) => 'c.' + c.propertyName);

    const qb = this.compositionRepo
      .createQueryBuilder('c')
      .select(listColumns)
      .where('c.organizationId = :orgId', { orgId })
      .orderBy('c.createdAt', 'DESC')
      .addOrderBy('c.id', 'DESC')
      .take(query.pageSize + 1);

    if (ownership && !ownership.isSuperAdmin) {
      qb.andWhere('c.createdById = :creatorId', { creatorId: ownership.userId });
    }

    if (query.includeAuto !== true) {
      qb.andWhere('c.isAuto = false');
    }

    if (query.status !== undefined) {
      qb.andWhere('c.status = :status', { status: query.status });
    }

    if (query.search !== undefined && query.search.length > 0) {
      qb.andWhere("LOWER(c.name) LIKE :search ESCAPE '\\'", {
        search: likeContains(query.search),
      });
    }

    if (query.cursor !== undefined && query.cursor.length > 0) {
      const cursor = decodeCursor(query.cursor);
      qb.andWhere(
        '(c.createdAt < :cCreatedAt OR (c.createdAt = :cCreatedAt AND c.id < :cId))',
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

  async findOne(
    orgId: string,
    id: string,
    ownership?: CompositionOwnershipScope,
    manager?: EntityManager,
  ): Promise<Composition> {
    const where =
      ownership && !ownership.isSuperAdmin
        ? { id, organizationId: orgId, createdById: ownership.userId }
        : { id, organizationId: orgId };
    if (manager && !manager.queryRunner?.isTransactionActive) throw new InternalServerErrorException('Composition read requires an active supplied transaction');
    const composition = await (manager?.getRepository(Composition) ?? this.compositionRepo).findOne({ where,
      ...(manager ? { lock: { mode: 'pessimistic_read' as const } } : {}) });
    if (!composition) {
      throw new NotFoundException(
        'Composition ' + id + ' not found in this organization',
      );
    }
    return composition;
  }

  /**
   * Reverse-dependency snapshot: every playlist that would break if this
   * composition were deleted. Joins `playlist_items.composition_id`
   * (indexed) → `playlists`, org-scoped on both ends. The `findOne` call
   * enforces tenant + ownership isolation before the lookup so a
   * cross-tenant probe still 404s. Distinct + name-ordered for a stable
   * UI list (the delete controller surfaces this as the 409 blocker set).
   */
  async getDependents(
    orgId: string,
    id: string,
    ownership?: CompositionOwnershipScope,
  ): Promise<CompositionDependents> {
    await this.findOne(orgId, id, ownership);

    const rows = (await this.compositionRepo.manager.query(
      `SELECT DISTINCT p."id" AS "playlistId", p."name" AS "playlistName"
         FROM "playlist_items" pi
         JOIN "playlists" p ON p."id" = pi."playlist_id"
        WHERE pi."composition_id" = $1
          AND p."organization_id" = $2
        ORDER BY p."name" ASC`,
      [id, orgId],
    )) as Array<{ playlistId: string; playlistName: string }>;

    return {
      compositionId: id,
      playlists: rows.map((r) => ({
        playlistId: r.playlistId,
        playlistName: r.playlistName,
      })),
    };
  }

  // ───────────────────────────────────────────────────────────
  // Writes
  // ───────────────────────────────────────────────────────────

  async create(
    orgId: string,
    userId: string,
    dto: CreateCompositionDto,
  ): Promise<Composition> {
    const entity = this.compositionRepo.create({
      organizationId: orgId,
      name: dto.name,
      description: dto.description ?? null,
      canvasW: dto.canvasW,
      canvasH: dto.canvasH,
      backgroundColor: dto.backgroundColor ?? null,
      placements: [],
      audioTrack: dto.audioTrack ?? null,
      thumbnailUrl: null,
      status: CompositionStatus.DRAFT,
      currentVersion: 1,
      isAuto: false,
      createdById: userId,
      lastEditedById: userId,
    });

    let saved: Composition;
    try {
      saved = await this.compositionRepo.save(entity);
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'create');
    }

    this.logger.log(
      'Created composition ' +
        saved.id +
        ' (name="' +
        saved.name +
        '") in org ' +
        orgId,
    );
    return saved;
  }

  async update(
    orgId: string,
    // Nullable: a platform-admin edit writes `last_edited_by_id = NULL` (the
    // admin is not a tenant `users` row, so writing its id violates the FK).
    // Tenant callers always pass the acting user's id. Mirrors DesignsService.
    userId: string | null,
    id: string,
    dto: UpdateCompositionDto,
    ownership?: CompositionOwnershipScope,
  ): Promise<Composition> {
    const composition = await this.findOne(orgId, id, ownership);

    if (dto.name !== undefined) composition.name = dto.name;
    if (dto.description !== undefined) {
      composition.description = dto.description;
    }
    if (dto.backgroundColor !== undefined) {
      composition.backgroundColor = dto.backgroundColor;
    }
    if (dto.audioTrack !== undefined) {
      // null clears the track; a non-null track must reference an AUDIO asset
      // the editor owns (in-org). Blocks injecting another client's media by
      // guessing its id — mirrors the placement-ref ownership gate.
      if (dto.audioTrack !== null) {
        await this.assertMediaRefsResolvable(orgId, ownership, [
          dto.audioTrack.mediaAssetId,
        ]);
      }
      composition.audioTrack = dto.audioTrack;
    }
    composition.lastEditedById = userId;

    try {
      const saved = await this.compositionRepo.save(composition);
      this.logger.log('Updated composition ' + saved.id + ' metadata in org ' + orgId);
      return saved;
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'update');
    }
  }

  /**
   * Atomic placements write with optimistic concurrency — mirrors
   * `DesignsService.saveCanvas`. Validates referenced content
   * (designs/media must exist in-org and be owned by the editor unless
   * SUPER_ADMIN) and placement-id uniqueness BEFORE the conditional
   * UPDATE, so a stale write never even touches referential checks twice.
   */
  async savePlacements(
    orgId: string,
    // Nullable: a platform-admin edit writes `last_edited_by_id = NULL` (the
    // admin is not a tenant `users` row). Threaded into the conditional UPDATE's
    // `$2` param (the column is a nullable FK) and the live-binding fan-out
    // actor. Tenant callers always pass the acting user's id. Mirrors
    // DesignsService.saveCanvas.
    userId: string | null,
    id: string,
    dto: SavePlacementsDto,
    ownership?: CompositionOwnershipScope,
  ): Promise<Composition> {
    // Tenant + ownership gate first (404 hides cross-tenant existence).
    await this.findOne(orgId, id, ownership);

    this.assertUniquePlacementIds(dto.placements);
    await this.assertPlacementRefsResolvable(orgId, ownership, dto.placements);

    const placementsJson = JSON.stringify(dto.placements);

    // The conditional version-bump UPDATE and the reverse-dependency
    // ref recompute run in ONE transaction (Phase 6a), so the index can
    // never lag the placements it describes — a partial failure rolls
    // both back.
    const updated = await this.compositionRepo.manager.transaction(
      async (em): Promise<Composition> => {
        let affectedRows = 0;
        try {
          const raw: unknown = await em.query(
            `UPDATE "compositions"
               SET "placements" = $1::jsonb,
                   "current_version" = "current_version" + 1,
                   "last_edited_by_id" = $2,
                   "updated_at" = now()
             WHERE "id" = $3
               AND "organization_id" = $4
               AND "current_version" = $5
             RETURNING "id"`,
            [placementsJson, userId, id, orgId, dto.expectedVersion],
          );
          affectedRows = countReturningRows(raw);
        } catch (error: unknown) {
          throw this.wrapPersistError(error, 'savePlacements');
        }

        if (affectedRows === 0) {
          const latest = await em.getRepository(Composition).findOne({
            where: { id, organizationId: orgId },
          });
          if (!latest) {
            throw new NotFoundException(
              'Composition ' + id + ' not found in this organization',
            );
          }
          const details: PlacementsConflictDetails = {
            latestVersion: latest.currentVersion,
            latestPlacements: latest.placements ?? [],
          };
          this.logger.warn(
            'savePlacements conflict on composition ' +
              id +
              ': expected v' +
              String(dto.expectedVersion) +
              ' but DB is at v' +
              String(latest.currentVersion),
          );
          throw new ConflictException({
            code: 'COMPOSITION_VERSION_CONFLICT',
            message:
              'Composition has been updated since this session loaded it',
            details,
          });
        }

        // Referenced design/media ids were already proven to exist in-org
        // by assertPlacementRefsResolvable above, so these FK inserts are
        // safe. Recompute the reverse index for this composition.
        await this.syncCompositionRefs(em, id, dto.placements);

        return em.getRepository(Composition).findOneOrFail({
          where: { id, organizationId: orgId },
        });
      },
    );

    this.logger.log(
      'Saved placements for composition ' +
        id +
        ' in org ' +
        orgId +
        ' (v' +
        String(updated.currentVersion) +
        ', ' +
        String(dto.placements.length) +
        ' placements)',
    );

    // Live binding (Phase 6b): propagate this edit to every screen showing
    // the composition. Fire-and-forget — the save itself is already done.
    // The acting user is threaded through for the Phase 6c editor-presence
    // broadcast.
    this.fanOutCompositionUpdated(orgId, id, userId);

    return updated;
  }

  async duplicate(
    orgId: string,
    userId: string,
    id: string,
    dto: DuplicateCompositionDto,
    ownership?: CompositionOwnershipScope,
  ): Promise<Composition> {
    const source = await this.findOne(orgId, id, ownership);
    const copyName = dto.name ?? source.name + ' (copy)';

    const copy = this.compositionRepo.create({
      organizationId: orgId,
      name: copyName,
      description: source.description,
      canvasW: source.canvasW,
      canvasH: source.canvasH,
      backgroundColor: source.backgroundColor,
      placements: source.placements ?? [],
      audioTrack: source.audioTrack ?? null,
      thumbnailUrl: null,
      status: CompositionStatus.DRAFT,
      currentVersion: 1,
      isAuto: false,
      createdById: userId,
      lastEditedById: userId,
    });

    let saved: Composition;
    try {
      saved = await this.compositionRepo.save(copy);
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'duplicate');
    }

    this.logger.log(
      'Duplicated composition ' +
        id +
        ' -> ' +
        saved.id +
        ' ("' +
        saved.name +
        '") in org ' +
        orgId,
    );
    return saved;
  }

  async remove(
    orgId: string,
    id: string,
    ownership?: CompositionOwnershipScope,
  ): Promise<void> {
    const composition = await this.findOne(orgId, id, ownership);

    // Block deletion if anything depends on it (409 with the list).
    // Always empty in Phase 1; real once PlaylistItem.compositionId lands.
    const dependents = await this.getDependents(orgId, id, ownership);
    if (dependents.playlists.length > 0) {
      throw new ConflictException({
        code: 'COMPOSITION_IN_USE',
        message:
          'Composition is referenced by ' +
          String(dependents.playlists.length) +
          ' playlist(s) and cannot be deleted',
        details: dependents,
      });
    }

    try {
      await this.compositionRepo.remove(composition);
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'remove');
    }
    this.logger.log('Deleted composition ' + id + ' from org ' + orgId);
  }

  /**
   * Find (or create) the single-placement auto-Composition that wraps a
   * Design full-bleed. Used by the playlist `{designId}` compat shim and
   * mirrors the Phase-3 backfill: one shared `isAuto` composition per
   * design, owned by the design's creator, canvas = the design's
   * dimensions. Reuses an existing wrapper (jsonb containment lookup) so
   * the library isn't flooded with duplicates.
   */
  async prepareAutoDesignPublication(design: Design, manager: EntityManager): Promise<AgentPublicationAutoWrapAdmission> {
    if (!manager.queryRunner?.isTransactionActive) throw new InternalServerErrorException('Publication wrapper preparation requires a transaction');
    const existing = await manager.getRepository(Composition).createQueryBuilder('c')
      .where('c.organizationId = :orgId', { orgId: design.organizationId }).andWhere('c.isAuto = true')
      .andWhere('jsonb_array_length(c.placements) = 1')
      .andWhere('c.placements @> CAST(:probe AS jsonb)', { probe: JSON.stringify([{ content: { kind: 'design', designId: design.id } }]) })
      .orderBy('c.id', 'ASC').setLock('pessimistic_write').getOne();
    if (existing) this.assertCanonicalDesignWrapper(existing, design);
    return { expectedCompositionId: existing?.id ?? null };
  }

  private assertCanonicalDesignWrapper(wrapper: Composition, design: Design): void {
    const placement = wrapper.placements[0];
    const transform = placement?.transform;
    if (!wrapper.isAuto || wrapper.organizationId !== design.organizationId || wrapper.createdById !== design.createdById
      || wrapper.status !== CompositionStatus.PUBLISHED || wrapper.canvasW !== design.width || wrapper.canvasH !== design.height
      || wrapper.backgroundColor !== null || wrapper.audioTrack !== null || wrapper.placements.length !== 1 || !placement || !transform
      || Object.keys(placement).some(key => !['id', 'transform', 'content', 'fitMode', 'opacity'].includes(key))
      || Object.keys(transform).some(key => !['x', 'y', 'w', 'h', 'zIndex'].includes(key))
      || transform.x !== 0 || transform.y !== 0 || transform.w !== design.width || transform.h !== design.height || transform.zIndex !== 0
      || placement.opacity !== 1 || placement.fitMode !== 'contain' || placement.content.kind !== 'design'
      || placement.content.designId !== design.id || Object.keys(placement.content).some(key => !['kind', 'designId'].includes(key)))
      throw new ConflictException('The shared design wrapper differs from the approved canvas. Correct it or use a new design before preparing publication.');
  }

  async findOrCreateAutoForDesign(design: Design, manager?: EntityManager, publication?: AgentPublicationAutoWrapAdmission): Promise<Composition> {
    if (manager && !manager.queryRunner?.isTransactionActive) throw new InternalServerErrorException('Auto composition requires an active supplied transaction');
    if (publication && !manager) throw new InternalServerErrorException('Reviewed wrapping requires its supplied transaction');
    const compositionRepo = manager?.getRepository(Composition) ?? this.compositionRepo;
    // Moderation (Workstream E): a taken-down design cannot be published.
    if (design.disabledAt != null) {
      throw new BadRequestException({
        code: 'CONTENT_DISABLED',
        message:
          'This design was disabled by Vewport moderation and cannot be published',
        details: { disabled: ['design:' + design.id] },
      });
    }
    const existing = publication
      ? publication.expectedCompositionId === null ? null : await compositionRepo.findOne({ where: { id: publication.expectedCompositionId, organizationId: design.organizationId, isAuto: true } })
      : await compositionRepo
      .createQueryBuilder('c')
      .where('c.organizationId = :orgId', { orgId: design.organizationId })
      .andWhere('c.isAuto = true')
      .andWhere('jsonb_array_length(c.placements) = 1')
      .andWhere('c.placements @> CAST(:probe AS jsonb)', {
        probe: JSON.stringify([
          { content: { kind: 'design', designId: design.id } },
        ]),
      })
      .getOne();
    if (publication?.expectedCompositionId && !existing) throw new ConflictException('The prepared design wrapper is unavailable.');
    if (existing) {
      if (publication) this.assertCanonicalDesignWrapper(existing, design);
      return existing;
    }

    const placement: Placement = {
      id: randomUUID(),
      transform: { x: 0, y: 0, w: design.width, h: design.height, zIndex: 0 },
      content: { kind: 'design', designId: design.id },
      fitMode: 'contain',
      opacity: 1,
    };
    const entity = compositionRepo.create({
      organizationId: design.organizationId,
      name: design.name,
      description: null,
      canvasW: design.width,
      canvasH: design.height,
      backgroundColor: null,
      placements: [placement],
      thumbnailUrl: null,
      status: CompositionStatus.PUBLISHED,
      currentVersion: 1,
      isAuto: true,
      createdById: design.createdById,
      lastEditedById: design.createdById,
    });

    // Persist the wrapper AND its reverse-dependency index row in ONE
    // transaction (mirrors `savePlacements`). Without the ref insert an
    // auto-wrapper is invisible to `composition_design_refs`, so editing
    // the wrapped design never fans out to the screens that show it
    // through this wrapper (Screens.notifyDesignUpdatedViaCompositions
    // walks that index). The design id was just read off the entity, so
    // the FK insert cannot dangle; a partial failure rolls both back.
    let saved: Composition;
    try {
      const persist = async (em: EntityManager): Promise<Composition> => {
        const persisted = await em.getRepository(Composition).save(entity);
        await this.syncCompositionRefs(em, persisted.id, persisted.placements);
        return persisted;
      };
      saved = manager ? await persist(manager) : await compositionRepo.manager.transaction(persist);
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'findOrCreateAutoForDesign');
    }
    this.logger.log(
      'Auto-wrapped design ' +
        design.id +
        ' as composition ' +
        saved.id +
        ' in org ' +
        design.organizationId,
    );
    return saved;
  }

  /**
   * P3 — find (or create) the single-placement auto-Composition that wraps a
   * MEDIA asset full-bleed (`fitMode: 'contain'` so the image is never cropped).
   * Mirrors {@link findOrCreateAutoForDesign}: one shared `isAuto` composition
   * per media asset, reused via jsonb containment so the library isn't flooded.
   * This is the path generated images take to a screen — `publish { mediaId }`
   * wraps the media here, the playlist plays the composition, and the proven
   * media-placement renderer resolves + draws it (signer handles the URL).
   *
   * Structural param (not the entity) keeps CompositionsService free of a
   * MediaModule dependency.
   */
  async findOrCreateAutoForMedia(media: {
    id: string;
    organizationId: string;
    uploadedByUserId: string;
    originalName: string;
    width: number | null;
    height: number | null;
    disabledAt: Date | null;
  }, manager?: EntityManager): Promise<Composition> {
    if (manager && !manager.queryRunner?.isTransactionActive) throw new InternalServerErrorException('Auto composition requires an active supplied transaction');
    const compositionRepo = manager?.getRepository(Composition) ?? this.compositionRepo;
    // Moderation (Workstream E): a taken-down asset cannot be published.
    if (media.disabledAt != null) {
      throw new BadRequestException({
        code: 'CONTENT_DISABLED',
        message:
          'This media was disabled by Vewport moderation and cannot be published',
        details: { disabled: ['media:' + media.id] },
      });
    }
    const existing = await compositionRepo
      .createQueryBuilder('c')
      .where('c.organizationId = :orgId', { orgId: media.organizationId })
      .andWhere('c.isAuto = true')
      .andWhere('jsonb_array_length(c.placements) = 1')
      .andWhere('c.placements @> CAST(:probe AS jsonb)', {
        probe: JSON.stringify([
          { content: { kind: 'media', mediaAssetId: media.id } },
        ]),
      })
      .getOne();
    if (existing) return existing;

    const canvasW = media.width && media.width > 0 ? media.width : 1920;
    const canvasH = media.height && media.height > 0 ? media.height : 1080;
    const placement: Placement = {
      id: randomUUID(),
      transform: { x: 0, y: 0, w: canvasW, h: canvasH, zIndex: 0 },
      content: { kind: 'media', mediaAssetId: media.id },
      fitMode: 'contain',
      opacity: 1,
    };
    const entity = compositionRepo.create({
      organizationId: media.organizationId,
      name: media.originalName,
      description: null,
      canvasW,
      canvasH,
      backgroundColor: null,
      placements: [placement],
      thumbnailUrl: null,
      status: CompositionStatus.PUBLISHED,
      currentVersion: 1,
      isAuto: true,
      createdById: media.uploadedByUserId,
      lastEditedById: media.uploadedByUserId,
    });

    let saved: Composition;
    try {
      const persist = async (em: EntityManager): Promise<Composition> => {
        const persisted = await em.getRepository(Composition).save(entity);
        await this.syncCompositionRefs(em, persisted.id, persisted.placements);
        return persisted;
      };
      saved = manager ? await persist(manager) : await compositionRepo.manager.transaction(persist);
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'findOrCreateAutoForMedia');
    }
    this.logger.log(
      'Auto-wrapped media ' + media.id + ' as composition ' + saved.id +
        ' in org ' + media.organizationId,
    );
    return saved;
  }

  // ───────────────────────────────────────────────────────────
  // Player resolution (Phase 4)
  // ───────────────────────────────────────────────────────────

  /**
   * Resolve a stored Composition into the render-ready
   * {@link ResolvedComposition} the player consumes (via a playlist item).
   *
   * Org-scoped only — NO per-client ownership filter. The player resolver
   * runs server-side after the screen-token / schedule layers have already
   * established the tenant boundary; a composition is shown on a screen
   * regardless of which user authored it, so the org id is the isolation
   * gate here (mirrors `PlaylistsService.resolveForPlayer`).
   *
   * Each Placement's `content` reference is resolved to concrete data:
   *  - design     → the referenced design's current canvas (null if gone)
   *  - media      → the asset's RAW bucket url + type/mime (null if gone).
   *                 The url is intentionally the un-signed stored
   *                 `MediaAsset.url`; the player-api `signPayload` walk
   *                 over the whole PlayerConfig rewrites it to a
   *                 time-limited presigned GET (see resolveForPlayer notes).
   *  - widget     → pass-through { widgetType, config }
   *  - livestream → pass-through { url }
   *
   * Transform / fitMode / opacity / id / name are preserved verbatim and
   * placement order is kept as stored.
   */
  async resolveForPlayer(
    orgId: string,
    id: string,
    options?: ResolveForPlayerOptions,
  ): Promise<ResolvedComposition> {
    // Org scoping only (no ownership) — see method doc. HLS emission
    // defaults ON (player consumers); dashboard resolved routes opt out.
    const includeHls = options?.includeHls !== false;
    const composition = await this.findOne(orgId, id);
    let context: ResolveContext;
    try {
      context = await this.loadResolveContext(orgId, [composition]);
    } catch (error: unknown) {
      if (error instanceof ResolveContextLoadError) {
        throw this.wrapResolveError(error.original, id, error.stage);
      }
      throw error;
    }
    return this.resolveLoadedComposition(orgId, composition, includeHls, context);
  }

  /**
   * Batch counterpart of {@link resolveForPlayer} (Performance Plan
   * Phase 3.4): resolve MANY compositions for the player in one pass —
   * ONE org-scoped composition load for the whole distinct id set, then
   * the same design/media/stream collection loads batched across the set
   * instead of repeated per composition. Same org-only isolation contract
   * as the single form (Rule 6: the org id is the tenant gate — never a
   * bare-id lookup).
   *
   * Returns an outcome per DISTINCT requested id — `{ ok: true }` with
   * the resolved composition, or `{ ok: false }` with the error that
   * composition's resolution raised. Per-composition failure isolation is
   * preserved: one unresolvable composition never sinks the rest of the
   * batch, so the playlist resolver can skip just the items referencing
   * it (exactly the sequential path's per-item semantics).
   */
  async resolveManyForPlayer(
    orgId: string,
    compositionIds: string[],
    options?: ResolveForPlayerOptions,
  ): Promise<Map<string, ResolveForPlayerOutcome>> {
    const includeHls = options?.includeHls !== false;
    const outcomes = new Map<string, ResolveForPlayerOutcome>();
    const distinctIds = Array.from(new Set(compositionIds));
    if (distinctIds.length === 0) return outcomes;

    let rows: Composition[];
    try {
      rows = await this.compositionRepo.find({
        where: { id: In(distinctIds), organizationId: orgId },
      });
    } catch (error: unknown) {
      // Mirror the sequential path under a DB failure: every id fails
      // individually (the caller skips every affected item) instead of the
      // whole batch throwing — the error surfaces through the caller's
      // per-item warn, exactly as a failing per-composition findOne did.
      const err = error instanceof Error ? error : new Error(String(error));
      for (const compositionId of distinctIds) {
        outcomes.set(compositionId, { ok: false, error: err });
      }
      return outcomes;
    }

    const byId = new Map<string, Composition>();
    for (const row of rows) byId.set(row.id, row);

    const present: Composition[] = [];
    for (const compositionId of distinctIds) {
      const row = byId.get(compositionId);
      if (row) {
        present.push(row);
      } else {
        // Same exception (type + message) the single form's findOne throws
        // for a dangling / cross-org id, so caller-side warn logs read
        // identically to the sequential path.
        outcomes.set(compositionId, {
          ok: false,
          error: new NotFoundException(
            'Composition ' + compositionId + ' not found in this organization',
          ),
        });
      }
    }

    let context: ResolveContext;
    try {
      context = await this.loadResolveContext(orgId, present);
    } catch (error: unknown) {
      if (error instanceof ResolveContextLoadError) {
        // One wrapped error (and one error log) per affected composition —
        // the same per-composition wrapResolveError the sequential path
        // produced for this stage.
        for (const composition of present) {
          outcomes.set(composition.id, {
            ok: false,
            error: this.wrapResolveError(
              error.original,
              composition.id,
              error.stage,
            ),
          });
        }
        return outcomes;
      }
      throw error;
    }

    for (const composition of present) {
      try {
        const resolved = await this.resolveLoadedComposition(
          orgId,
          composition,
          includeHls,
          context,
        );
        outcomes.set(composition.id, { ok: true, composition: resolved });
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        outcomes.set(composition.id, { ok: false, error: err });
      }
    }
    return outcomes;
  }

  /**
   * Batch-load every design / media / stream-connection row referenced by
   * `compositions` (org-scoped, moderation filter applied) into id-keyed
   * maps — EXACTLY the three collection loads the single-composition path
   * has always performed, here shared across the whole set so the batch
   * resolver issues one query per table instead of one per composition.
   *
   * Throws {@link ResolveContextLoadError} tagging the failed stage; each
   * caller converts it via {@link wrapResolveError} (single form: rethrow
   * for its one id; batch form: one per-composition error marker each),
   * preserving the sequential path's per-composition error logs.
   */
  private async loadResolveContext(
    orgId: string,
    compositions: Composition[],
  ): Promise<ResolveContext> {
    const designIds = new Set<string>();
    const mediaAssetIds = new Set<string>();
    // Stream placements always reference a saved STREAM asset by id; the
    // connection rows are keyed by that asset id. The secret stays
    // encrypted here; the StreamAuthResolver decrypts it (server-side)
    // per placement during content resolution.
    const streamAssetIds: string[] = [];
    for (const composition of compositions) {
      const placements = composition.placements ?? [];
      const refs = this.extractContentRefs(
        placements,
        composition.audioTrack ?? null,
      );
      for (const designId of refs.designIds) designIds.add(designId);
      for (const mediaId of refs.mediaAssetIds) mediaAssetIds.add(mediaId);
      for (const streamId of placements
        .map((p) => p.content)
        .filter(
          (c): c is { kind: 'stream'; mediaAssetId: string } =>
            c.kind === 'stream',
        )
        .map((c) => c.mediaAssetId)) {
        streamAssetIds.push(streamId);
      }
    }

    // Batch-load referenced designs (org-scoped) keyed by id.
    const canvasByDesignId = new Map<string, Design['canvasData']>();
    if (designIds.size > 0) {
      try {
        // Moderation (Workstream E): a design disabled by platform staff is
        // excluded here, so its placements resolve to a null payload (the
        // player's "missing content" frame) instead of rendering.
        const designs = await this.designRepo.find({
          where: {
            id: In(Array.from(designIds)),
            organizationId: orgId,
            disabledAt: IsNull(),
          },
        });
        for (const design of designs) {
          canvasByDesignId.set(design.id, design.canvasData);
        }
      } catch (error: unknown) {
        throw new ResolveContextLoadError('load designs', error);
      }
    }

    // Batch-load referenced media (org-scoped) keyed by id.
    const mediaById = new Map<string, MediaAsset>();
    if (mediaAssetIds.size > 0) {
      try {
        // Moderation (Workstream E): disabled media is excluded the same
        // way - media/embed/stream/audio placements referencing it resolve
        // to their null/blank arms rather than playing taken-down content.
        const assets = await this.mediaRepo.find({
          where: {
            id: In(Array.from(mediaAssetIds)),
            organizationId: orgId,
            disabledAt: IsNull(),
          },
        });
        for (const asset of assets) {
          mediaById.set(asset.id, asset);
        }
      } catch (error: unknown) {
        throw new ResolveContextLoadError('load media', error);
      }
    }

    // Batch-load stream connections for any STREAM placements (org-scoped),
    // keyed by mediaAssetId.
    const streamConnByAssetId = new Map<string, StreamConnection>();
    if (streamAssetIds.length > 0) {
      try {
        const conns = await this.streamConnectionRepo.find({
          where: { organizationId: orgId, mediaAssetId: In(streamAssetIds) },
        });
        for (const conn of conns) streamConnByAssetId.set(conn.mediaAssetId, conn);
      } catch (error: unknown) {
        throw new ResolveContextLoadError('load stream connections', error);
      }
    }

    return { canvasByDesignId, mediaById, streamConnByAssetId };
  }

  /**
   * Resolve one already-loaded Composition against a prepared
   * {@link ResolveContext}. Shared tail of the single and batch resolvers
   * — placement content resolution, Track B variant enrichment, and the
   * audio-track resolve live in ONE place so both paths emit an identical
   * {@link ResolvedComposition}.
   */
  private async resolveLoadedComposition(
    orgId: string,
    composition: Composition,
    includeHls: boolean,
    context: ResolveContext,
  ): Promise<ResolvedComposition> {
    const placements = composition.placements ?? [];
    const audioTrack = composition.audioTrack ?? null;

    const resolvedPlacements: ResolvedPlacement[] = await Promise.all(
      placements.map(async (placement) => ({
        id: placement.id,
        name: placement.name,
        transform: placement.transform,
        fitMode: placement.fitMode,
        opacity: placement.opacity,
        content: await this.resolvePlacementContent(
          orgId,
          placement,
          context.canvasByDesignId,
          context.mediaById,
          context.streamConnByAssetId,
          includeHls,
        ),
      })),
    );

    // Track B — enrich design-arm canvasData image elements with signed
    // optimizedVariants so the renderer can emit <picture>/srcset. This pass
    // runs after placement resolution so we already have the full mediaById
    // map and can extend it with any additional media ids found only inside
    // design canvasData (those ids are not listed in composition placements).
    const enrichedPlacements = await this.enrichVariantsInPlacements(
      orgId,
      resolvedPlacements,
      context.mediaById,
    );

    return {
      id: composition.id,
      name: composition.name,
      canvasW: composition.canvasW,
      canvasH: composition.canvasH,
      backgroundColor: composition.backgroundColor,
      placements: enrichedPlacements,
      audioTrack: await this.resolveAudioTrack(audioTrack, context.mediaById),
    };
  }

  /**
   * Resolve a composition's stored {@link AudioTrack} into the player-facing
   * {@link ResolvedAudioTrack} (defaults filled, URL embedded). Returns null
   * when there is no track. A missing/unresolvable asset yields a `url: null`
   * track so the player simply mounts no audio (never throws). The URL is the
   * Stored absolute URLs pass through the downstream payload signer. A bare
   * source key on the trusted media row is signed here, like media placements.
   */
  private async resolveAudioTrack(
    audioTrack: AudioTrack | null,
    mediaById: Map<string, MediaAsset>,
  ): Promise<ResolvedAudioTrack | null> {
    if (!audioTrack) return null;
    const asset = mediaById.get(audioTrack.mediaAssetId);
    if (!asset) {
      this.logger.warn(
        'Composition audio track references missing media ' +
          audioTrack.mediaAssetId +
          ' — resolving to a silent (null url) track',
      );
    }
    return {
      mediaAssetId: audioTrack.mediaAssetId,
      url: asset ? await this.resolveMediaSourceUrl(asset) : null,
      volume:
        typeof audioTrack.volume === 'number'
          ? Math.max(0, Math.min(1, audioTrack.volume))
          : 1,
      loop: audioTrack.loop ?? true,
    };
  }

  /**
   * In-memory synth: wrap a single Design into a one-placement,
   * full-bleed {@link ResolvedComposition} WITHOUT touching the DB. Used
   * by the playlist resolver for legacy `{designId}` items so the player
   * always sees one uniform composition shape (the DB-backed
   * `findOrCreateAutoForDesign` is the persisted equivalent for the
   * write path; this is its read-side, allocation-free counterpart).
   *
   * The placement carries the design's CURRENT canvas inline (no signing
   * needed for the design arm — canvasData blobs are signed downstream by
   * the player-api payload walk like any other nested url).
   */
  resolveDesignAsComposition(design: Design): ResolvedComposition {
    const placement: ResolvedPlacement = {
      id: design.id,
      transform: { x: 0, y: 0, w: design.width, h: design.height, zIndex: 0 },
      fitMode: 'contain',
      opacity: 1,
      content: {
        kind: 'design',
        designId: design.id,
        design: design.canvasData,
      },
    };
    return {
      id: design.id,
      name: design.name,
      canvasW: design.width,
      canvasH: design.height,
      backgroundColor: null,
      placements: [placement],
      // A synthesized design-wrapper composition has no audio bed.
      audioTrack: null,
    };
  }

  // ─────────────────────────────────────────────────────────────────
  // Track B — optimized-variant enrichment
  // ─────────────────────────────────────────────────────────────────

  /**
   * Walk every resolved `design` placement and inject signed
   * `data.media.optimizedVariants` onto each Fabric image element that
   * carries a `data.mediaId`. Returns a new placements array with
   * enriched canvasData objects (the DB-stored canvasData is never mutated).
   *
   * Two sub-steps:
   *  1. Scan all design canvasData objects for image elements whose
   *     `data.mediaId` is NOT yet in `mediaById` (the main placement
   *     batch-load only covers media-kind placements, not images embedded
   *     inside design canvases). Fetch those extra rows in one query.
   *  2. Deep-clone the canvasData JSON and patch each image element's
   *     `data.media.optimizedVariants` with the signed variant URLs.
   *     Elements whose asset has `optimizedVariants === null` (legacy,
   *     too-small, or non-image) keep the existing `src`-only path —
   *     the renderer's absent-variants fallback handles them correctly.
   */
  private async enrichVariantsInPlacements(
    orgId: string,
    placements: ResolvedPlacement[],
    mediaById: Map<string, MediaAsset>,
  ): Promise<ResolvedPlacement[]> {
    // Collect mediaIds referenced inside design canvasData that we don't
    // already have a media row for (avoid a redundant DB hit).
    const extraMediaIds = new Set<string>();
    for (const placement of placements) {
      if (placement.content.kind !== 'design') continue;
      const canvas = placement.content.design;
      if (!canvas) continue;
      for (const mediaId of this.extractCanvasImageMediaIds(canvas.canvasJSON)) {
        if (!mediaById.has(mediaId)) {
          extraMediaIds.add(mediaId);
        }
      }
    }

    // Batch-fetch the extra media rows (org-scoped, moderation filter applies).
    if (extraMediaIds.size > 0) {
      try {
        const extra = await this.mediaRepo.find({
          where: {
            id: In(Array.from(extraMediaIds)),
            organizationId: orgId,
            disabledAt: IsNull(),
          },
        });
        for (const asset of extra) {
          mediaById.set(asset.id, asset);
        }
      } catch (error: unknown) {
        // Non-fatal: if this secondary fetch fails the player falls back to
        // full-resolution images. Log but do not fail the whole resolution.
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'enrichVariantsInPlacements: secondary media fetch failed — ' +
            'falling back to full-res images: ' +
            err.message,
        );
      }
    }

    // Now enrich each design placement's canvasData in memory.
    return Promise.all(
      placements.map(async (placement) => {
        if (placement.content.kind !== 'design') return placement;
        const canvas = placement.content.design;
        if (!canvas) return placement;

        const enrichedCanvas = await this.enrichCanvasData(canvas.canvasJSON, mediaById);
        if (enrichedCanvas === canvas.canvasJSON) {
          // Nothing changed — return original placement unchanged.
          return placement;
        }
        return {
          ...placement,
          content: {
            ...placement.content,
            design: { ...canvas, canvasJSON: enrichedCanvas },
          },
        };
      }),
    );
  }

  /**
   * Extract all `data.mediaId` strings from the top-level `objects` array
   * of a `canvasJSON` blob. Skips groups (nested objects are not walked —
   * groups containing images are an uncommon authoring pattern and the
   * group's composite rendering in the player would not use srcset anyway).
   * Returns each mediaId at most once (de-duped).
   */
  private extractCanvasImageMediaIds(
    canvasJSON: Record<string, unknown>,
  ): string[] {
    const objects = canvasJSON['objects'];
    if (!Array.isArray(objects)) return [];
    const seen = new Set<string>();
    for (const obj of objects) {
      if (
        obj === null ||
        typeof obj !== 'object' ||
        Array.isArray(obj)
      ) continue;
      const fabricObj = obj as Record<string, unknown>;
      const type = fabricObj['type'];
      if (type !== 'Image' && type !== 'image') continue;
      const data = fabricObj['data'];
      if (data === null || typeof data !== 'object' || Array.isArray(data)) continue;
      const dataObj = data as Record<string, unknown>;
      const mediaId = dataObj['mediaId'];
      if (typeof mediaId === 'string' && mediaId.length > 0) {
        seen.add(mediaId);
      }
    }
    return Array.from(seen);
  }

  /**
   * Deep-clone a `canvasJSON` blob and inject signed `data.media` onto
   * every image element whose media row has `optimizedVariants`. Elements
   * with no asset row or with `optimizedVariants === null` are left
   * untouched so the renderer falls back to the original `src`.
   *
   * Returns the SAME reference when no element needs enrichment (avoids
   * an unnecessary allocation on canvases with no image elements).
   */
  private async enrichCanvasData(
    canvasJSON: Record<string, unknown>,
    mediaById: Map<string, MediaAsset>,
  ): Promise<Record<string, unknown>> {
    const objects = canvasJSON['objects'];
    if (!Array.isArray(objects)) return canvasJSON;

    let anyChanged = false;
    const enrichedObjects: unknown[] = [];

    for (const obj of objects) {
      const enriched = await this.maybeEnrichImageObject(obj, mediaById);
      enrichedObjects.push(enriched);
      if (enriched !== obj) anyChanged = true;
    }

    if (!anyChanged) return canvasJSON;
    return { ...canvasJSON, objects: enrichedObjects };
  }

  /**
   * For a single Fabric object: if it is an image with a `data.mediaId`
   * whose asset has `optimizedVariants`, return a new object with
   * `data.media.optimizedVariants` injected (signed URLs). Otherwise
   * return the original reference unchanged.
   */
  private async maybeEnrichImageObject(
    obj: unknown,
    mediaById: Map<string, MediaAsset>,
  ): Promise<unknown> {
    if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return obj;
    const fabricObj = obj as Record<string, unknown>;
    const type = fabricObj['type'];
    if (type !== 'Image' && type !== 'image') return obj;

    const data = fabricObj['data'];
    if (data === null || typeof data !== 'object' || Array.isArray(data)) return obj;
    const dataObj = data as Record<string, unknown>;
    const mediaId = dataObj['mediaId'];
    if (typeof mediaId !== 'string' || mediaId.length === 0) return obj;

    const asset = mediaById.get(mediaId);
    if (!asset || !asset.optimizedVariants) return obj;

    const signedVariants = await this.signVariantsForPlayer(
      asset.optimizedVariants,
    );
    if (!signedVariants) return obj;

    return {
      ...fabricObj,
      data: {
        ...dataObj,
        media: { optimizedVariants: signedVariants },
      },
    };
  }

  /**
   * Sign the optimized variant keys using the player TTL (8 h). Mirrors
   * `MediaUrlSigner.signOptimizedVariants` (which is private) by calling
   * the public `signKey`. Per-variant failures are silently skipped
   * (the renderer picks the next available rung). Returns `null` when
   * no variant survives signing (e.g. every S3 call failed), so the
   * caller can skip the enrichment and keep the full-res fallback.
   */
  private async signVariantsForPlayer(
    variants: OptimizedImageVariants,
  ): Promise<OptimizedImageVariants | null> {
    const out: OptimizedImageVariants = {};
    let anySucceeded = false;

    for (const fmt of ['webp', 'avif'] as const) {
      const src = variants[fmt];
      if (!src) continue;
      const dst: Partial<Record<OptimizedImageWidth, string>> = {};
      for (const [widthStr, key] of Object.entries(src)) {
        if (!key) continue;
        const width = Number(widthStr) as OptimizedImageWidth;
        try {
          dst[width] = await this.mediaUrlSigner.signKey(
            key,
            PLAYER_MEDIA_SIGN_TTL_SECONDS,
          );
          anySucceeded = true;
        } catch (err) {
          this.logger.warn(
            'variant sign failed (' +
              fmt +
              '/' +
              widthStr +
              ' key=' +
              key +
              '): ' +
              (err instanceof Error ? err.message : String(err)),
          );
        }
      }
      if (Object.keys(dst).length > 0) {
        out[fmt] = dst;
      }
    }

    return anySucceeded ? out : null;
  }

  /** Resolve a source from the already scoped asset, never opaque canvas text. */
  private async resolveMediaSourceUrl(asset: MediaAsset): Promise<string | null> {
    if (asset.url.length === 0) return null;
    if (!asset.storageKey || asset.url !== asset.storageKey) return asset.url;
    try {
      return await this.mediaUrlSigner.signKey(asset.storageKey, PLAYER_MEDIA_SIGN_TTL_SECONDS);
    } catch {
      this.logger.error('Resolved media source signing failed', new Error('Resolved media source signing failed').stack);
      throw new InternalServerErrorException('Media content is temporarily unavailable');
    }
  }

  /**
   * Resolve one Placement's content reference to its embedded value.
   * Missing source rows render a "missing content" frame; a signing failure
   * remains an explicit delivery error.
   */
  private async resolvePlacementContent(
    orgId: string,
    placement: Placement,
    canvasByDesignId: Map<string, Design['canvasData']>,
    mediaById: Map<string, MediaAsset>,
    streamConnByAssetId: Map<string, StreamConnection>,
    includeHls: boolean,
  ): Promise<ResolvedPlacementContent> {
    const content = placement.content;
    switch (content.kind) {
      case 'design': {
        const canvas = canvasByDesignId.get(content.designId);
        return {
          kind: 'design',
          designId: content.designId,
          // `canvas` is undefined when the design row is gone, or null
          // when it exists but has no saved canvas yet — both collapse to
          // the contract's `design: DesignData | null`.
          design: canvas ?? null,
        };
      }
      case 'media': {
        const asset = mediaById.get(content.mediaAssetId);
        // IMAGE-only low-res preview tiers: sign the variant manifest here
        // (same signer + TTL as the design-arm enrichment). The keys stored
        // in `optimizedVariants` are BARE bucket keys — the player-api
        // `signPayload` walk only rewrites strings prefixed with the CDN /
        // endpoint origin, so an unsigned key would reach the player
        // unusable. Pre-signed URLs survive the walk: presigned bucket URLs
        // are re-signed fresh, `/m/` token URLs pass through verbatim.
        const signedVariants =
          asset &&
          asset.mediaType === MediaType.IMAGE &&
          asset.optimizedVariants
            ? await this.signVariantsForPlayer(asset.optimizedVariants)
            : null;
        if (!asset) {
          this.logger.warn(
            'Composition placement ' +
              placement.id +
              ' references missing media ' +
              content.mediaAssetId +
              ' — resolving to null',
          );
          return {
            kind: 'media',
            mediaAssetId: content.mediaAssetId,
            url: null,
            mediaType: null,
            mimeType: null,
            muted: content.muted,
            volume: content.volume,
          };
        }
        return {
          kind: 'media',
          mediaAssetId: content.mediaAssetId,
          // Blob-backed adoption may store only the bare protected key. Sign
          // that trusted asset field here; opaque canvas strings stay outside
          // this exception. Absolute URLs still follow the downstream signer.
          url: await this.resolveMediaSourceUrl(asset),
          mediaType: asset.mediaType,
          mimeType: asset.mimeType,
          // VIDEO-only poster/first-frame: the asset's stored thumbnail, RAW
          // like `url` above — the player-api `signPayload` walk presigns it.
          // Absent/empty thumbnail (not yet generated) ⇒ posterUrl omitted.
          ...(asset.mediaType === MediaType.VIDEO &&
          asset.thumbnailUrl &&
          asset.thumbnailUrl.length > 0
            ? { posterUrl: asset.thumbnailUrl }
            : {}),
          // IMAGE-only preview tiers (see `signedVariants` above): signed
          // webp/avif variant URLs so every surface — dashboard preview AND
          // player — can render a right-sized rung instead of the original.
          ...(signedVariants ? { optimizedVariants: signedVariants } : {}),
          // VIDEO-only adaptive stream: once the transcode ladder succeeded
          // (renditions + master.m3u8 on disk), emit an HLS manifest URL so
          // the renderer streams via hls.js instead of decoding the raw
          // upload at source bitrate. Two delivery forms (Stabilization 3.3):
          //
          //  - TOKEN mode + asset with pre-authored token twins (the media
          //    worker stamped `tokenPlaylistKey` on every rendition): the
          //    STABLE `/m/<token>/…/master-token.m3u8` gateway URL — fully
          //    edge-cacheable, zero API/MinIO work per manifest refresh. The
          //    player-api `signPayload` walk recognises the `/m/` token path
          //    and passes it through verbatim (see PlayerPayloadSigner).
          //
          //  - presign mode, or a LEGACY asset transcoded before the twins
          //    existed (no marker — cheap jsonb check, no S3 probe): the
          //    self-authenticating player-hls capability URL (HMAC in the
          //    query, 8 h TTL — see PlayerHlsUrlSigner), whose live rewrite
          //    never 404s because it reads the raw manifest.
          //
          // The status gate mirrors media.controller's manifest route: a
          // `failed` run can leave a stale partial manifest behind, so
          // `hlsManifestKey` truthiness alone is not enough. Pending/absent
          // ladder ⇒ omitted, and the player keeps today's raw-`url` playback.
          // DASHBOARD resolves (`includeHls: false`) omit the URL entirely —
          // see {@link ResolveForPlayerOptions}.
          ...(includeHls &&
          asset.mediaType === MediaType.VIDEO &&
          asset.transcodeStatus === 'succeeded' &&
          asset.hlsManifestKey
            ? {
                hlsManifestUrl:
                  this.mediaTokenService.isEnabled() &&
                  hasTokenHlsManifests(asset.renditions)
                    ? this.mediaTokenService.tokenUrl(
                        hlsTokenManifestKey(asset.hlsManifestKey),
                      )
                    : this.playerHlsUrlSigner.manifestUrl(
                        orgId,
                        asset.id,
                        PLAYER_MEDIA_SIGN_TTL_SECONDS,
                      ),
              }
            : {}),
          // Video sound passthrough — omitted ⇒ muted (signage default) +
          // full volume at the player. Ignored for image media.
          muted: content.muted,
          volume: content.volume,
        };
      }
      case 'widget':
        return {
          kind: 'widget',
          widgetType: content.widgetType,
          config: content.config,
        };
      case 'livestream':
        return { kind: 'livestream', url: content.url };
      case 'embed': {
        // Prefer the referenced EMBED asset's externalUrl (so an edit to it
        // propagates) and fall back to the inline url. detectEmbed yields the
        // provider; a non-http/garbage url collapses to provider 'generic'
        // with the raw url so the iframe still has a src (renderer frames it
        // as-is). Never throws — a broken embed renders an inert frame.
        let url = content.url;
        let refreshSeconds: number | null = null;
        if (content.mediaAssetId) {
          const asset = mediaById.get(content.mediaAssetId);
          if (asset?.externalUrl && asset.externalUrl.length > 0) {
            url = asset.externalUrl;
          } else if (!asset) {
            this.logger.warn(
              'Composition placement ' +
                placement.id +
                ' references missing embed asset ' +
                content.mediaAssetId +
                ' — using inline url',
            );
          }
          // P1b — carry the EMBED asset's reload cadence so a published Slides
          // deck / Power BI report refreshes on screen.
          refreshSeconds = asset?.embedRefreshSeconds ?? null;
        }
        const detected = detectEmbed(url);
        return {
          kind: 'embed',
          mediaAssetId: content.mediaAssetId,
          url,
          provider: detected?.provider ?? 'generic',
          ...(refreshSeconds && refreshSeconds > 0
            ? { refreshMs: refreshSeconds * 1000 }
            : {}),
        };
      }
      case 'stream': {
        // External video stream: load the STREAM MediaAsset → url + protocol,
        // then resolve its (optional) auth connection. The StreamAuthResolver
        // decrypts the secret server-side and returns the minimal auth the
        // browser player needs to fetch the stream (request headers for the
        // header modes, or a signed-URL override). For signedUrl + a configured
        // refreshEndpoint the secret stays fully server-side; see the resolver
        // for the per-mode disclosure rules. The auth injection happens HERE,
        // before PlayerPayloadSigner runs: that signer only rewrites *bucket*
        // URLs, so an external stream URL + its header values pass through
        // untouched (verified by test).
        const asset = mediaById.get(content.mediaAssetId);
        if (!asset || !asset.externalUrl || asset.externalUrl.length === 0) {
          this.logger.warn(
            'Composition placement ' +
              placement.id +
              ' references missing/urless stream asset ' +
              content.mediaAssetId +
              ' — resolving to null',
          );
          return {
            kind: 'stream',
            mediaAssetId: content.mediaAssetId,
            url: null,
            protocol: asset?.streamProtocol ?? StreamProtocol.HLS,
            auth: { mode: 'none' },
          };
        }
        const connection = streamConnByAssetId.get(content.mediaAssetId) ?? null;
        const resolution = await this.streamAuthResolver.resolve(
          connection,
          asset.externalUrl,
        );
        return {
          kind: 'stream',
          mediaAssetId: content.mediaAssetId,
          // SIGNED_URL substitutes a short-lived URL; otherwise the stored URL.
          url: resolution.urlOverride ?? asset.externalUrl,
          protocol: asset.streamProtocol ?? StreamProtocol.HLS,
          auth: resolution.auth,
        };
      }
      default: {
        // Exhaustiveness guard — a new PlacementContent arm without a
        // case here is a compile error, not a silent drop.
        const exhaustive: never = content;
        throw new InternalServerErrorException(
          'Unhandled placement content kind: ' + JSON.stringify(exhaustive),
        );
      }
    }
  }

  // ───────────────────────────────────────────────────────────
  // Helpers
  // ───────────────────────────────────────────────────────────

  /**
   * Collect the distinct design / media ids referenced by a placements
   * array. Pure — easy to unit test and reused by the Phase 6
   * reverse-dependency index.
   */
  extractContentRefs(
    placements: Placement[],
    audioTrack?: AudioTrack | null,
  ): PlacementContentRefs {
    const designIds = new Set<string>();
    const mediaAssetIds = new Set<string>();
    for (const placement of placements) {
      const content = placement.content;
      if (content.kind === 'design') {
        designIds.add(content.designId);
      } else if (content.kind === 'media') {
        mediaAssetIds.add(content.mediaAssetId);
      } else if (content.kind === 'embed' && content.mediaAssetId) {
        // An embed placement that references a saved EMBED asset is subject
        // to the same ownership / existence check + batch-load as a media
        // placement (so the resolver can read its externalUrl and the
        // placement-injection guard covers it). An inline-url embed
        // (mediaAssetId === null) references nothing and is skipped.
        mediaAssetIds.add(content.mediaAssetId);
      } else if (content.kind === 'stream') {
        // A stream placement always references a saved STREAM asset by id —
        // batch-loaded like media so the resolver can read its externalUrl +
        // protocol and resolve its (optional) auth connection.
        mediaAssetIds.add(content.mediaAssetId);
      }
    }
    // A composition's background audio track references an AUDIO asset that
    // the player resolver must batch-load + sign. Folded in here so a single
    // extractor drives the resolve-time media load. (The placements-only
    // callers — savePlacements ownership gate + the reverse-dep index — pass
    // no audioTrack, so their behaviour is unchanged.)
    if (audioTrack?.mediaAssetId) {
      mediaAssetIds.add(audioTrack.mediaAssetId);
    }
    return {
      designIds: Array.from(designIds),
      mediaAssetIds: Array.from(mediaAssetIds),
    };
  }

  /**
   * Recompute the reverse-dependency index rows for one composition
   * (Phase 6a). Delete-then-reinsert is correct because placements are a
   * small bounded set (≤16) written as a unit. MUST run on the same
   * `EntityManager` (transaction) as the placements UPDATE so the index
   * is always consistent with the jsonb it mirrors. Callers guarantee
   * the referenced ids exist in-org (assertPlacementRefsResolvable), so
   * the FK inserts cannot dangle. `ON CONFLICT DO NOTHING` tolerates a
   * design referenced by two placements.
   */
  private async syncCompositionRefs(
    em: EntityManager,
    compositionId: string,
    placements: Placement[],
  ): Promise<void> {
    const { designIds, mediaAssetIds } = this.extractContentRefs(placements);

    await em.query(
      `DELETE FROM "composition_design_refs" WHERE "composition_id" = $1`,
      [compositionId],
    );
    await em.query(
      `DELETE FROM "composition_media_refs" WHERE "composition_id" = $1`,
      [compositionId],
    );

    if (designIds.length > 0) {
      const values = designIds
        .map((_, i) => '($1, $' + String(i + 2) + ')')
        .join(', ');
      await em.query(
        `INSERT INTO "composition_design_refs" ("composition_id", "design_id")
         VALUES ${values} ON CONFLICT DO NOTHING`,
        [compositionId, ...designIds],
      );
    }

    if (mediaAssetIds.length > 0) {
      const values = mediaAssetIds
        .map((_, i) => '($1, $' + String(i + 2) + ')')
        .join(', ');
      await em.query(
        `INSERT INTO "composition_media_refs" ("composition_id", "media_asset_id")
         VALUES ${values} ON CONFLICT DO NOTHING`,
        [compositionId, ...mediaAssetIds],
      );
    }
  }

  private assertUniquePlacementIds(placements: Placement[]): void {
    const seen = new Set<string>();
    for (const placement of placements) {
      if (seen.has(placement.id)) {
        throw new UnprocessableEntityException(
          'Duplicate placement id "' + placement.id + '" — ids must be unique',
        );
      }
      seen.add(placement.id);
    }
  }

  /**
   * Every design / media a placement references must exist inside the
   * org AND be owned by the editor (unless SUPER_ADMIN). This blocks
   * placement-injection — referencing another client's content by
   * guessing its id. Out-of-org / foreign-owned ids are reported as a
   * single 422 listing the unresolved ids; we never echo whether an id
   * exists for a *different* tenant (no cross-tenant existence leak).
   */
  private async assertPlacementRefsResolvable(
    orgId: string,
    ownership: CompositionOwnershipScope | undefined,
    placements: Placement[],
  ): Promise<void> {
    const refs = this.extractContentRefs(placements);
    const unresolved: string[] = [];
    const disabled: string[] = [];

    if (refs.designIds.length > 0) {
      const designWhere =
        ownership && !ownership.isSuperAdmin
          ? {
              id: In(refs.designIds),
              organizationId: orgId,
              createdById: ownership.userId,
            }
          : { id: In(refs.designIds), organizationId: orgId };
      const found = await this.designRepo.find({
        where: designWhere,
        select: { id: true, disabledAt: true },
      });
      const foundIds = new Set(found.map((d) => d.id));
      for (const design of found) {
        if (design.disabledAt != null) disabled.push('design:' + design.id);
      }
      for (const designId of refs.designIds) {
        if (!foundIds.has(designId)) unresolved.push('design:' + designId);
      }
    }

    if (refs.mediaAssetIds.length > 0) {
      const issues = await this.auditMediaRefs(
        orgId,
        ownership,
        refs.mediaAssetIds,
      );
      for (const mediaId of issues.unresolvedIds) {
        unresolved.push('media:' + mediaId);
      }
      for (const mediaId of issues.disabledIds) {
        disabled.push('media:' + mediaId);
      }
    }

    if (unresolved.length > 0) {
      throw new UnprocessableEntityException({
        code: 'COMPOSITION_UNRESOLVED_REFS',
        message:
          'One or more placements reference content that does not exist or is not yours',
        details: { unresolved },
      });
    }

    // Moderation (Workstream E): content disabled by platform staff cannot
    // be (re-)published or woven into new compositions. 400 (not 422) - the
    // request is well-formed, the content is administratively blocked.
    if (disabled.length > 0) {
      throw new BadRequestException({
        code: 'CONTENT_DISABLED',
        message:
          'One or more placements reference content disabled by Vewport moderation',
        details: { disabled },
      });
    }
  }

  /**
   * Assert that every supplied media-asset id exists in-org and is owned by
   * the editor (unless SUPER_ADMIN). Reused by the audio-track update path —
   * same injection guard as a media placement. Throws a 422 listing the
   * unresolved ids; never leaks cross-tenant existence.
   */
  private async assertMediaRefsResolvable(
    orgId: string,
    ownership: CompositionOwnershipScope | undefined,
    mediaAssetIds: string[],
  ): Promise<void> {
    const { unresolvedIds, disabledIds } = await this.auditMediaRefs(
      orgId,
      ownership,
      mediaAssetIds,
    );
    if (unresolvedIds.length > 0) {
      throw new UnprocessableEntityException({
        code: 'COMPOSITION_UNRESOLVED_REFS',
        message:
          'The audio track references media that does not exist or is not yours',
        details: { unresolved: unresolvedIds.map((m) => 'media:' + m) },
      });
    }
    if (disabledIds.length > 0) {
      throw new BadRequestException({
        code: 'CONTENT_DISABLED',
        message:
          'The audio track references media disabled by Vewport moderation',
        details: { disabled: disabledIds.map((m) => 'media:' + m) },
      });
    }
  }

  /**
   * Return the subset of `mediaAssetIds` that are NOT readable by the editor
   * (missing, out-of-org, or — for a non-super-admin — owned by someone
   * else). Empty input ⇒ empty result. Single batched read.
   * `disabledIds` exist but are disabled by Vewport moderation
   * (Workstream E) and must be refused on every publish/assign path.
   */
  private async auditMediaRefs(
    orgId: string,
    ownership: CompositionOwnershipScope | undefined,
    mediaAssetIds: string[],
  ): Promise<{ unresolvedIds: string[]; disabledIds: string[] }> {
    if (mediaAssetIds.length === 0) {
      return { unresolvedIds: [], disabledIds: [] };
    }
    const mediaWhere =
      ownership && !ownership.isSuperAdmin
        ? {
            id: In(mediaAssetIds),
            organizationId: orgId,
            uploadedByUserId: ownership.userId,
          }
        : { id: In(mediaAssetIds), organizationId: orgId };
    const found = await this.mediaRepo.find({
      where: mediaWhere,
      select: { id: true, disabledAt: true },
    });
    const foundIds = new Set(found.map((m) => m.id));
    return {
      unresolvedIds: mediaAssetIds.filter((id) => !foundIds.has(id)),
      disabledIds: found.filter((m) => m.disabledAt != null).map((m) => m.id),
    };
  }

  /**
   * Wrap an unexpected error raised while *resolving* a composition for
   * the player (a DB read failure on the design/media batch loads). Logs
   * with the composition id + stage and surfaces a generic 500 — the
   * player never sees DB internals.
   */
  private wrapResolveError(
    error: unknown,
    compositionId: string,
    stage: string,
  ): Error {
    const err = error instanceof Error ? error : new Error(String(error));
    this.logger.error(
      'Failed to resolve composition ' +
        compositionId +
        ' for player (' +
        stage +
        '): ' +
        err.message,
      err.stack,
    );
    return new InternalServerErrorException(
      'Failed to resolve composition for playback',
    );
  }

  private wrapPersistError(error: unknown, op: string): Error {
    if (error instanceof QueryFailedError) {
      const msg = error.message.toLowerCase();
      if (msg.includes('duplicate') || msg.includes('unique')) {
        return new ConflictException(
          'Composition already exists with a conflicting unique field',
        );
      }
    }
    this.logger.error('CompositionsService.' + op + ' persistence failed',
      new Error('Sanitized composition persistence failure').stack);
    return new InternalServerErrorException('Failed to ' + op + ' composition');
  }
}

/**
 * Module-private stage tag for a failed resolve-context collection load.
 * Carries the raw cause + the stage name so each caller of
 * `CompositionsService.loadResolveContext` can convert it into the exact
 * `wrapResolveError(...)` (error log + generic 500) the sequential path
 * emitted for that stage — per composition in the batch form.
 */
class ResolveContextLoadError extends Error {
  constructor(
    readonly stage: string,
    readonly original: unknown,
  ) {
    super('Resolve context load failed at stage: ' + stage);
    this.name = 'ResolveContextLoadError';
  }
}

/**
 * Count the rows returned by a `... RETURNING` write executed via
 * `Repository.query()`.
 *
 * TypeORM's postgres driver returns a `[rows, affectedCount]` TUPLE for
 * write statements, not a bare rows array — so reading `.length` off the
 * top-level value always yields 2 and silently treats a 0-row UPDATE as
 * success (a lost-update bug). We extract the actual RETURNING rows from
 * either the tuple shape or a bare-array shape (other drivers/versions)
 * and count those.
 */
function countReturningRows(raw: unknown): number {
  if (!Array.isArray(raw)) return 0;
  // Tuple shape: [rows[], affectedCount]
  if (Array.isArray(raw[0])) return raw[0].length;
  // Bare rows-array shape.
  return raw.length;
}

function encodeCursor(cursor: KeysetCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): KeysetCursor {
  try {
    const json = Buffer.from(raw, 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as unknown;
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      typeof (parsed as KeysetCursor).createdAt !== 'string' ||
      typeof (parsed as KeysetCursor).id !== 'string' ||
      Number.isNaN(Date.parse((parsed as KeysetCursor).createdAt))
    ) {
      throw new Error('malformed cursor payload');
    }
    return parsed as KeysetCursor;
  } catch {
    // A bad cursor is malformed client input, not a resource-state
    // conflict — and the createdAt timestamp check above prevents a
    // crafted-but-well-shaped cursor from reaching Postgres and 500ing
    // in findAll's unwrapped getMany().
    throw new BadRequestException('Invalid pagination cursor');
  }
}
