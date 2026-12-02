import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  forwardRef,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,

  Optional,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { DataSource, type EntityManager, QueryFailedError, Repository } from 'typeorm';
import {
  DESIGN_SORT_FIELDS,
  DesignBulkAction,
  DesignStatus,
  SortOrder,
  DesignSpecValidationError,
  parseRenderableDesignSpec,
  PLAN_LIMIT_ERROR_CODE,
  type PlanLimitError,
  type DesignSortField,
} from '@vewport/shared-types';
import type { BulkResult, DesignData } from '@vewport/shared-types';
import { assertNoForeignMediaRefs } from '../../common/media-ownership/media-ref-extractor';
import { runBulk } from '../../common/utils/bulk-runner';
import { likeContains } from '../../common/util/like-escape';
import {
  decodeKeysetCursor,
  encodeKeysetCursor,
  type KeysetValue,
} from '../../common/pagination/keyset';
import { MediaAsset } from '../media/entities/media-asset.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { effectiveLimitsFor } from '../organizations/organizations.service';
import { nextTierFor, toBillingPlan } from '../../common/guards/plan-limit.util';
import { StorageUsageService } from '../../common/storage-usage/storage-usage.service';
import { ScreensService } from '../screens/screens.service';
import type { DesignSpec } from '@vewport/shared-types';
import { buildDesignFromSpec } from './design-builder';
import { CreateDesignDto } from './dto/create-design.dto';
import { DuplicateDesignDto } from './dto/duplicate-design.dto';
import { ListDesignsQueryDto } from './dto/list-designs-query.dto';
import { SaveCanvasDto } from './dto/save-canvas.dto';
import { SaveVersionDto } from './dto/save-version.dto';
import { UpdateDesignDto } from './dto/update-design.dto';
import { Design } from './entities/design.entity';
import { DesignVersion } from './entities/design-version.entity';
import {
  THUMBNAIL_QUEUE,
  type ThumbnailJobData,
} from '../../workers/thumbnail.constants';
import { SoftwareRightsService } from '../../common/limits/software-rights.service';

export interface DesignsListPage {
  data: Design[];
  nextCursor: string | null;
}

export interface CanvasConflictDetails {
  latestVersion: number;
  latestCanvasData: DesignData;
  latestAnimationData: Record<string, unknown> | null;
}

/**
 * Per-client ownership context (Phase 4b). Plumbed into the read/mutate
 * methods to enforce that a logged-in user only sees and modifies
 * designs they created. `isSuperAdmin: true` disables the filter
 * (regulatory access). Optional on every method so internal callers
 * (workers, fan-out helpers from sibling services) keep the
 * pre-Phase-4b unfiltered behaviour without fabricating a synthetic
 * user identity.
 */
export interface DesignOwnershipScope {
  userId: string;
  isSuperAdmin: boolean;
}

/** Soft cap on versions kept per design. */
const VERSION_RETENTION_LIMIT = 100;

const DESIGN_SORT_COLUMNS: Record<DesignSortField, string> = {
  name: 'd.name',
  status: 'd.status',
  createdAt: 'd.createdAt',
  updatedAt: 'd.updatedAt',
};

@Injectable()
export class DesignsService {
  private readonly logger = new Logger(DesignsService.name);

  constructor(
    @InjectRepository(Design)
    private readonly designRepo: Repository<Design>,
    @InjectRepository(DesignVersion)
    private readonly versionRepo: Repository<DesignVersion>,
    @InjectRepository(MediaAsset)
    private readonly mediaRepo: Repository<MediaAsset>,
    @InjectQueue(THUMBNAIL_QUEUE)
    private readonly thumbnailQueue: Queue<ThumbnailJobData>,
    private readonly dataSource: DataSource,
    @Inject(forwardRef(() => ScreensService))
    private readonly screens: ScreensService,
    private readonly storageUsage: StorageUsageService,
    @Optional() @Inject(SoftwareRightsService) private readonly softwareRights?: SoftwareRightsService,
  
  ) {}

  /**
   * Fire-and-log fan-out to every screen currently assigned this design.
   * Never allowed to fail the write path — a broken gateway must not block
   * a designer's save.
   */
  private fanOutDesignUpdated(
    orgId: string,
    designId: string,
    actorUserId: string | null,
  ): void {
    // Phase 7: the legacy direct-design fan-out (notifyDesignUpdated) was
    // removed along with screens.current_design_id — every design now
    // reaches a screen *through a composition* (composition → playlist →
    // screen). Gated by the realtime flag inside the callee.
    // Fire-and-forget; never blocks the save.
    this.screens
      .notifyDesignUpdatedViaCompositions(orgId, designId, actorUserId)
      .catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'notifyDesignUpdatedViaCompositions failed for design ' +
            designId + ' in org ' + orgId + ': ' + err.message,
          err.stack,
        );
      });
    // Phase 6c: editor-presence broadcast — let any open editor referencing
    // this design know it changed elsewhere. Flag-gated inside the callee;
    // fire-and-forget; never blocks the save.
    this.screens
      .notifyEntityUpdated(orgId, 'design', designId, actorUserId)
      .catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'notifyEntityUpdated(design) failed for design ' +
            designId + ' in org ' + orgId + ': ' + err.message,
          err.stack,
        );
      });
  }

  // ---- Reads ----

  async findAll(
    orgId: string,
    query: ListDesignsQueryDto,
    ownership?: DesignOwnershipScope,
  ): Promise<DesignsListPage> {
    const sortBy = query.sortBy ?? 'createdAt';
    const sortOrder = query.sortOrder ?? SortOrder.DESC;
    const sortColumn = DESIGN_SORT_COLUMNS[sortBy];
    if (!sortColumn) {
      throw new BadRequestException('Unsupported design sort field');
    }
    // List rows exclude the heavy jsonb blobs — a page of designs can
    // otherwise carry tens of MB the grid never reads. The web previews
    // already lazy-fetch the full design when they need the canvas (see
    // apps/web lib/design-preview.ts). Metadata-driven so new columns are
    // included automatically.
    const excluded = new Set(['canvasData', 'animationData']);
    const listColumns = this.designRepo.metadata.columns
      .filter((c) => !excluded.has(c.propertyName))
      .map((c) => 'd.' + c.propertyName);

    const qb = this.designRepo
      .createQueryBuilder('d')
      .select(listColumns)
      .where('d.organizationId = :orgId', { orgId })
      .orderBy(sortColumn, sortOrder)
      .addOrderBy('d.id', sortOrder)
      .take(query.pageSize + 1);

    // Per-client ownership (Phase 4b): a logged-in user sees only
    // designs they created. SUPER_ADMIN bypasses for regulatory
    // access. When ownership is omitted (internal/system callers,
    // sibling-service fan-out helpers), no filter is applied.
    if (ownership && !ownership.isSuperAdmin) {
      qb.andWhere('d.createdById = :creatorId', {
        creatorId: ownership.userId,
      });
    }

    if (query.status !== undefined) {
      qb.andWhere('d.status = :status', { status: query.status });
    }

    if (query.search !== undefined && query.search.length > 0) {
      qb.andWhere("LOWER(d.name) LIKE :search ESCAPE '\\'", {
        search: likeContains(query.search),
      });
    }

    if (query.cursor !== undefined && query.cursor.length > 0) {
      const cursor = decodeKeysetCursor(
        query.cursor,
        DESIGN_SORT_FIELDS,
        'createdAt',
        SortOrder.DESC,
      );
      if (cursor.sortBy !== sortBy || cursor.sortOrder !== sortOrder) {
        throw new BadRequestException('Pagination cursor does not match sort');
      }
      const comparison = sortOrder === SortOrder.ASC ? '>' : '<';
      qb.andWhere(
        `(${sortColumn} ${comparison} :cValue OR (${sortColumn} = :cValue AND d.id ${comparison} :cId))`,
        { cValue: cursor.value, cId: cursor.id },
      );
    }

    const rows = await qb.getMany();

    let nextCursor: string | null = null;
    if (rows.length > query.pageSize) {
      const trimmed = rows.slice(0, query.pageSize);
      const last = trimmed[trimmed.length - 1];
      nextCursor = encodeKeysetCursor({
        sortBy,
        sortOrder,
        value: designSortValue(last, sortBy),
        id: last.id,
      });
      return { data: trimmed, nextCursor };
    }
    return { data: rows, nextCursor };
  }

  async findOne(
    orgId: string,
    id: string,
    ownership?: DesignOwnershipScope,
  ): Promise<Design> {
    const where =
      ownership && !ownership.isSuperAdmin
        ? { id, organizationId: orgId, createdById: ownership.userId }
        : { id, organizationId: orgId };
    const design = await this.designRepo.findOne({ where });
    if (!design) {
      // 404 (not 403) for foreign rows so we don't leak existence of
      // other users' design ids.
      throw new NotFoundException('Design ' + id + ' not found in this organization');
    }
    return design;
  }

  // ---- Writes ----

  /**
   * Create a new design.
   *
   * `seed` is an optional second argument used by flows that need to pre-fill
   * the canvas (e.g. "create design from template"). When supplied, the new
   * design starts at `currentVersion: 1` with the provided canvasData, rather
   * than an empty canvas. Pass through a TypeORM `manager` when the caller
   * is wrapping us in a transaction so we share the same txn scope.
   */
  // Note: createdById is now NOT NULL on Design (Phase 4b /
  // migration 1716900000000). Callers must always supply the creating
  // user id; the previous `string | null` allowance is gone.
  async create(
    orgId: string,
    userId: string,
    dto: CreateDesignDto,
    seed?: {
      canvasData?: DesignData | null;
      animationData?: Record<string, unknown> | null;
      manager?: EntityManager;
    },
  ): Promise<Design> {
    if (!seed?.manager) {
      try { return await this.dataSource.transaction(manager => this.create(orgId, userId, dto, { ...seed, manager })); }
      catch (error: unknown) {
        if (error instanceof HttpException) throw error;
        throw this.wrapPersistError(error, 'create');
      }
    }
    if (!seed.manager.queryRunner?.isTransactionActive) throw new InternalServerErrorException('Design creation requires an active transaction manager');
    // Ordinary new-design paths share a lock and measure actual persisted JSON bytes before commit.
    const org = await this.assertCanCreateDesign(seed.manager, orgId);
    const repo = seed.manager.getRepository(Design);

    const entity = repo.create({
      organizationId: orgId,
      name: dto.name,
      description: dto.description ?? null,
      tags: dto.tags ?? [],
      width: dto.width,
      height: dto.height,
      status: DesignStatus.DRAFT,
      thumbnailUrl: null,
      currentVersion: 1,
      canvasData: seed?.canvasData ?? null,
      animationData: seed?.animationData ?? null,
      createdById: userId,
      lastEditedById: userId,
    });

    let saved: Design;
    try {
      saved = await repo.save(entity);
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'create');
    }

    const maxStorage = effectiveLimitsFor(org, this.softwareRights).maxStorage;
    const limit = maxStorage >= Number.MAX_SAFE_INTEGER / (1024 * 1024) ? Number.MAX_SAFE_INTEGER : maxStorage * 1024 * 1024;
    const current = await this.storageUsage.usedBytes(orgId, seed.manager);
    if (current > limit) {
      const plan = toBillingPlan(org.plan);
      const payload: PlanLimitError = { code: PLAN_LIMIT_ERROR_CODE, limit, current, plan, kind: 'storageBytes', upgradePath: '/billing?suggested=' + nextTierFor(plan) };
      throw new ForbiddenException(payload);
    }

    this.logger.log(
      'Created design ' + saved.id + ' in org ' + orgId,
    );
    return saved;
  }

  private async assertCanCreateDesign(manager: EntityManager, orgId: string): Promise<Organization> {
    const org = await manager.getRepository(Organization).findOne({ where: { id: orgId }, lock: { mode: 'pessimistic_write' } });
    if (!org) throw new NotFoundException('Organization not found');
    const limit = effectiveLimitsFor(org, this.softwareRights).maxDesigns;
    if (limit >= Number.MAX_SAFE_INTEGER) return org;
    const current = await manager.getRepository(Design).count({ where: { organizationId: orgId, isSample: false } });
    if (current >= limit) {
      const plan = toBillingPlan(org.plan);
      const payload: PlanLimitError = { code: PLAN_LIMIT_ERROR_CODE, limit, current, plan, kind: 'designs', upgradePath: '/billing?suggested=' + nextTierFor(plan) };
      throw new ForbiddenException(payload);
    }
    return org;
  }

  /**
   * P3 — the agent design contract. Validates a high-level {@link DesignSpec}
   * (a stack of text / rect blocks), lays it out into a valid `DesignData` via
   * {@link buildDesignFromSpec}, and persists it as a normal Design owned by
   * `userId`. Image blocks are rejected with guidance — generated images reach a
   * screen through the media-placement path (`create_media_from_url` →
   * `publish { mediaId }`), not embedded in a design.
   */
  async createFromSpec(
    orgId: string,
    userId: string,
    spec: DesignSpec,
    manager?: EntityManager,
  ): Promise<Design> {
    let canvasData: DesignData;
    let name: string;
    try {
      const normalized = parseRenderableDesignSpec(spec);
      name = normalized.name;
      canvasData = buildDesignFromSpec(normalized);
    } catch (error: unknown) {
      if (error instanceof DesignSpecValidationError) throw new BadRequestException(error.message);
      throw error;
    }
    const created = await this.create(
      orgId,
      userId,
      { name, width: canvasData.width, height: canvasData.height },
      { canvasData, ...(manager ? { manager } : {}) },
    );
    this.logger.log(
      'Built design ' + created.id + ' from a ' + String(spec.blocks.length) +
        '-block spec in org ' + orgId,
    );
    return created;
  }

  async update(
    orgId: string,
    userId: string | null,
    id: string,
    dto: UpdateDesignDto,
    ownership?: DesignOwnershipScope,
  ): Promise<Design> {
    const saved = await this.withLockedDesign(orgId, id, ownership, 'update', async (manager, design) => {
      if (dto.name !== undefined) design.name = dto.name;
      if (dto.description !== undefined) design.description = dto.description;
      if (dto.tags !== undefined) design.tags = dto.tags;
      design.lastEditedById = userId;
      return manager.getRepository(Design).save(design);
    });
    this.logger.log('Updated design ' + saved.id + ' metadata in org ' + orgId);
    return saved;
  }

  /**
   * Optimistic-concurrency canvas save.
   *
   * Atomic UPDATE bumps `current_version` only when the row's current value
   * matches the client-supplied `expectedVersion`. If the row didn't move
   * (affected = 0) we re-read it to attach `latestVersion` + `latestCanvasData`
   * to the 409 body so the web client can render the conflict-resolution
   * dialog without a follow-up GET.
   */
  async saveCanvas(
    orgId: string,
    userId: string | null,
    id: string,
    dto: SaveCanvasDto,
    ownership?: DesignOwnershipScope,
  ): Promise<Design> {
    // Ensure row exists for tenant + owner before attempting the
    // guarded update — keeps the 404 path consistent with findOne.
    await this.findOne(orgId, id, ownership);

    // Cross-user media reference rule (Phase 4b): the canvas may
    // only embed media owned by the saving user. SUPER_ADMIN
    // bypasses. Validate before bumping the version so a 422
    // does not advance the optimistic-concurrency clock.
    if (ownership) {
      await assertNoForeignMediaRefs(
        this.mediaRepo,
        orgId,
        ownership.userId,
        ownership.isSuperAdmin,
        { canvasData: dto.canvasData, animationData: dto.animationData },
      );
    }

    const animationParam =
      dto.animationData === undefined || dto.animationData === null
        ? null
        : JSON.stringify(dto.animationData);

    let affectedRows = 0;
    try {
      const result = (await this.designRepo.query(
        `UPDATE "designs"
         SET "canvas_data" = $1::jsonb,
             "animation_data" = $2::jsonb,
             "current_version" = "current_version" + 1,
             "last_edited_by_id" = $3,
             "updated_at" = now()
         WHERE "id" = $4
           AND "organization_id" = $5
           AND "current_version" = $6
         RETURNING "id"`,
        [
          JSON.stringify(dto.canvasData),
          animationParam,
          userId,
          id,
          orgId,
          dto.expectedVersion,
        ],
      )) as unknown;
      affectedRows = countReturningRows(result);
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'saveCanvas');
    }

    if (affectedRows === 0) {
      const latest = await this.designRepo.findOne({
        where: { id, organizationId: orgId },
      });
      if (!latest) {
        throw new NotFoundException('Design ' + id + ' not found in this organization');
      }
      const details: CanvasConflictDetails = {
        latestVersion: latest.currentVersion,
        latestCanvasData: latest.canvasData as DesignData,
        latestAnimationData: latest.animationData,
      };
      this.logger.warn(
        'saveCanvas conflict on design ' + id + ': expected v' + String(dto.expectedVersion) +
          ' but DB is at v' + String(latest.currentVersion),
      );
      throw new ConflictException({
        code: 'DESIGN_VERSION_CONFLICT',
        message: 'Design has been updated since this session loaded it',
        details,
      });
    }

    const updated = await this.designRepo.findOneOrFail({
      where: { id, organizationId: orgId },
    });
    this.logger.log(
      'Saved canvas for design ' + id + ' in org ' + orgId + ' (v' +
        String(updated.currentVersion) + ')',
    );
    this.fanOutDesignUpdated(orgId, id, userId);
    return updated;
  }

  async remove(
    orgId: string,
    id: string,
    ownership?: DesignOwnershipScope,
  ): Promise<void> {
    const design = await this.findOne(orgId, id, ownership);
    try {
      await this.designRepo.remove(design);
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'remove');
    }
    this.logger.log('Deleted design ' + id + ' from org ' + orgId);
  }

  async duplicate(
    orgId: string,
    userId: string,
    id: string,
    dto: DuplicateDesignDto,
    ownership?: DesignOwnershipScope,
  ): Promise<Design> {
    const source = await this.findOne(orgId, id, ownership);
    const copyName = dto.name ?? source.name + ' (copy)';

    const saved = await this.create(orgId, userId, {
      name: copyName,
      description: source.description ?? undefined,
      tags: [...(source.tags ?? [])],
      width: source.width,
      height: source.height,
    }, {
      canvasData: source.canvasData,
      animationData: source.animationData,
    });

    this.logger.log(
      'Duplicated design ' + id + ' -> ' + saved.id + ' in org ' + orgId,
    );
    return saved;
  }

  async publish(
    orgId: string,
    userId: string | null,
    id: string,
    dto: SaveVersionDto,
    ownership?: DesignOwnershipScope,
  ): Promise<Design> {
    const saved = await this.withLockedDesign(orgId, id, ownership, 'publish', async (manager, design) => {
      if (design.canvasData === null) throw new ConflictException('Cannot publish a design with no saved canvas data');
      await this.createVersionRow(manager.getRepository(DesignVersion), design, userId, dto.changeNote ?? 'Published');
      design.status = DesignStatus.PUBLISHED;
      design.lastEditedById = userId;
      return manager.getRepository(Design).save(design);
    });
    this.logger.log('Published design ' + id + ' in org ' + orgId);
    this.fanOutDesignUpdated(orgId, id, userId);
    return saved;
  }

  async saveVersion(
    orgId: string,
    userId: string | null,
    id: string,
    dto: SaveVersionDto,
    ownership?: DesignOwnershipScope,
  ): Promise<DesignVersion> {
    const version = await this.withLockedDesign(orgId, id, ownership, 'saveVersion', async (manager, design) => {
      if (design.canvasData === null) throw new ConflictException('Cannot save a version of a design with no canvas data');
      return this.createVersionRow(manager.getRepository(DesignVersion), design, userId, dto.changeNote ?? null);
    });
    this.logger.log('Saved version v' + String(version.versionNumber) + ' for design ' + id + ' in org ' + orgId);
    return version;
  }

  async listVersions(
    orgId: string,
    id: string,
    ownership?: DesignOwnershipScope,
  ): Promise<DesignVersion[]> {
    await this.findOne(orgId, id, ownership);
    return this.versionRepo.find({
      where: { designId: id },
      order: { versionNumber: 'DESC' },
    });
  }

  async getVersion(
    orgId: string,
    id: string,
    versionId: string,
    ownership?: DesignOwnershipScope,
  ): Promise<DesignVersion> {
    await this.findOne(orgId, id, ownership);
    const version = await this.versionRepo.findOne({
      where: { id: versionId, designId: id },
    });
    if (!version) {
      throw new NotFoundException(
        'Version ' + versionId + ' not found for design ' + id,
      );
    }
    return version;
  }

  /**
   * Snapshot-then-overwrite restore.
   * 1. Snapshot current live state as a new version ("pre-restore backup").
   * 2. Copy canvasData/animationData from the target version onto the design row.
   * 3. Bump current_version, touch lastEditedById.
   * 4. Record a second version row pinning the restore itself.
   * The operation is a single transaction so partial restores cannot happen.
   */
  async restoreVersion(
    orgId: string,
    userId: string | null,
    id: string,
    versionId: string,
    ownership?: DesignOwnershipScope,
  ): Promise<Design> {
    const saved = await this.withLockedDesign(orgId, id, ownership, 'restoreVersion', async (manager, design) => {
      const versionRepo = manager.getRepository(DesignVersion);
      // designId is the freshly org/owner-scoped locked parent, not a caller's unrelated version owner.
      const target = await versionRepo.findOne({ where: { id: versionId, designId: design.id } });
      if (!target) throw new NotFoundException('Version ' + versionId + ' not found for design ' + id);
      if (design.canvasData !== null) await this.createVersionRow(versionRepo, design, userId, 'Pre-restore backup');
      design.canvasData = target.canvasData;
      design.animationData = target.animationData;
      design.currentVersion = design.currentVersion + 1;
      design.lastEditedById = userId;
      const restored = await manager.getRepository(Design).save(design);
      await this.createVersionRow(versionRepo, restored, userId, 'Restored from v' + String(target.versionNumber));
      return restored;
    });
    this.logger.log('Restored design ' + id + ' in org ' + orgId + ' (now at v' + String(saved.currentVersion) + ')');
    this.fanOutDesignUpdated(orgId, id, userId);
    return saved;
  }

  // ---- Thumbnail ----

  async enqueueThumbnail(
    orgId: string,
    id: string,
    pngBytesBase64: string,
    ownership?: DesignOwnershipScope,
  ): Promise<void> {
    // Ensure tenant + owner owns the design before enqueuing.
    await this.findOne(orgId, id, ownership);
    try {
      await this.thumbnailQueue.add('generate', {
        entityKind: 'design',
        entityId: id,
        organizationId: orgId,
        pngBytesBase64,
      });
      this.logger.log('Enqueued thumbnail job for design ' + id + ' in org ' + orgId);
    } catch (error: unknown) {
      // Redis down / enqueue failed — save flow still succeeded, degrade gracefully.
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn('Failed to enqueue thumbnail for design ' + id + ': ' + err.message);
    }
  }

  // ---- Internals ----

  private async createVersionRow(
    repo: Repository<DesignVersion>,
    design: Design,
    userId: string | null,
    changeNote: string | null,
  ): Promise<DesignVersion> {
    if (design.canvasData === null) {
      throw new InternalServerErrorException(
        'createVersionRow called on design ' + design.id + ' with null canvasData',
      );
    }
    // Next version number = MAX(version_number) + 1 scoped to this design.
    const latest = await repo.findOne({
      where: { designId: design.id },
      order: { versionNumber: 'DESC' },
    });
    const nextNumber = (latest?.versionNumber ?? 0) + 1;

    const entity = repo.create({
      designId: design.id,
      versionNumber: nextNumber,
      canvasData: design.canvasData,
      animationData: design.animationData,
      changeNote,
      createdById: userId,
    });
    const saved = await repo.save(entity);

    await this.pruneVersions(repo, design.id);
    return saved;
  }

  /** Oldest-non-published version rows are dropped when the cap is exceeded. */
  private async pruneVersions(
    repo: Repository<DesignVersion>,
    designId: string,
  ): Promise<void> {
    const count = await repo.count({ where: { designId } });
    if (count <= VERSION_RETENTION_LIMIT) return;
    const excess = count - VERSION_RETENTION_LIMIT;
    const oldest = await repo.find({
      where: { designId },
      order: { versionNumber: 'ASC' },
      take: excess,
    });
    if (oldest.length === 0) return;
    await repo.remove(oldest);
    this.logger.log(
      'Pruned ' + String(oldest.length) + ' old version row(s) for design ' + designId,
    );
  }

  /**
   * Apply a bulk action to a batch of designs. Each id is fanned out over
   * the matching EXISTING single-item method (`publish`, `remove`) inside
   * its own try/catch — a per-id failure (cross-tenant id, a design with
   * no saved canvas that can't be published, an already-deleted id) does
   * not abort or roll back the rest. Tenant isolation is unchanged: every
   * per-id call stays org-scoped via the single-item path's `findOne`.
   * The id-count cap is enforced upstream by the DTO's `@ArrayMaxSize`.
   */
  async bulkAction(
    orgId: string,
    userId: string,
    ids: string[],
    action: DesignBulkAction,
    ownership?: DesignOwnershipScope,
  ): Promise<BulkResult> {
    this.logger.log(
      'Bulk action "' +
        action +
        '" on ' +
        String(ids.length) +
        ' design(s) in org ' +
        orgId,
    );

    let result: BulkResult;
    switch (action) {
      case DesignBulkAction.PUBLISH:
        result = await runBulk(ids, (id) =>
          this.publish(orgId, userId, id, {}, ownership),
        );
        break;
      case DesignBulkAction.DELETE:
        result = await runBulk(ids, (id) => this.remove(orgId, id, ownership));
        break;
      default: {
        // Exhaustiveness guard — a new enum member without a case here
        // is a compile error rather than a silent no-op.
        const exhaustive: never = action;
        throw new Error('Unhandled design bulk action: ' + String(exhaustive));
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

  /** Fresh scoped read and serialization for full-row/history writes; canvas CAS uses the same DB row lock. */
  private async withLockedDesign<T>(
    orgId: string, id: string, ownership: DesignOwnershipScope | undefined, op: string,
    work: (manager: EntityManager, design: Design) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.dataSource.transaction(async manager => {
        const where = ownership && !ownership.isSuperAdmin
          ? { id, organizationId: orgId, createdById: ownership.userId }
          : { id, organizationId: orgId };
        const design = await manager.getRepository(Design).findOne({ where, lock: { mode: 'pessimistic_write' } });
        if (!design) throw new NotFoundException('Design ' + id + ' not found in this organization');
        return work(manager, design);
      });
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      throw this.wrapPersistError(error, op);
    }
  }

  private wrapPersistError(error: unknown, op: string): Error {
    if (error instanceof QueryFailedError) {
      const msg = error.message.toLowerCase();
      if (msg.includes('duplicate') || msg.includes('unique')) {
        return new ConflictException('Design already exists with a conflicting unique field');
      }
    }
    // Driver errors can retain canvas JSON/query parameters. Log an independent stack.
    this.logger.error('DesignsService.' + op + ' persistence failed', new Error('Sanitized design persistence failure').stack);
    return new InternalServerErrorException('Failed to ' + op + ' design');
  }
}

/**
 * Count the rows returned by a `... RETURNING` write executed via
 * `Repository.query()`. TypeORM's postgres driver returns a
 * `[rows, affectedCount]` TUPLE for write statements, so reading
 * `.length` off the top-level value always yields 2 and silently treats
 * a 0-row UPDATE as success — a lost-update bug that defeats the
 * optimistic-concurrency check. Extract the actual RETURNING rows from
 * either the tuple or a bare-array shape and count those.
 */
function countReturningRows(raw: unknown): number {
  if (!Array.isArray(raw)) return 0;
  if (Array.isArray(raw[0])) return raw[0].length;
  return raw.length;
}

function designSortValue(
  design: Design,
  sortBy: DesignSortField,
): KeysetValue {
  switch (sortBy) {
    case 'name':
      return design.name;
    case 'status':
      return design.status;
    case 'updatedAt':
      return design.updatedAt.toISOString();
    case 'createdAt':
      return design.createdAt.toISOString();
  }
}
