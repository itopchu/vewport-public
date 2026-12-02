import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  EntityManager,
  IsNull,
  Repository,
} from 'typeorm';
import { isUniqueViolation } from '../../../common/db/db-errors';
import { MediaAsset } from '../entities/media-asset.entity';
import { MediaFolder } from '../entities/media-folder.entity';
import { CreateFolderDto } from '../dto/create-folder.dto';
import { UpdateFolderDto } from '../dto/update-folder.dto';
import { saveWithFileNameSuffix } from '../media-naming';

/**
 * Media folders CRUD + the folder-delete orphan-to-root policy (RFC §6.5, §9).
 *
 * Folders are the "tree" layer of the three-layer media model: a {@link
 * MediaAsset} file-entry lives in exactly one folder (or the org root, when
 * `folderId === null`), and `(organizationId, parentId, name)` is a folder's
 * identity. Every query is tenant-isolated (Rule 6). Deleting a folder NEVER
 * cascade-deletes content — children are reparented and direct media entries
 * are orphaned to the parent (or root), auto-suffixing on a name collision.
 */
@Injectable()
export class MediaFoldersService {
  private readonly logger = new Logger(MediaFoldersService.name);

  constructor(
    @InjectRepository(MediaFolder)
    private readonly folderRepo: Repository<MediaFolder>,
    @InjectRepository(MediaAsset)
    private readonly mediaRepo: Repository<MediaAsset>,
    private readonly dataSource: DataSource,
  ) {}

  // ---- Reads ----

  /**
   * Flat list of every folder in the org, ordered by parent then name so the
   * UI / tree assembler gets a stable order. Tenant-isolated.
   */
  async list(orgId: string): Promise<MediaFolder[]> {
    return this.folderRepo.find({
      where: { organizationId: orgId },
      order: { parentId: 'ASC', name: 'ASC' },
    });
  }

  /**
   * Load one folder by id within the org, or 404. The single-folder read used
   * by the rename/reparent/delete paths before they mutate.
   */
  async findOne(orgId: string, id: string): Promise<MediaFolder> {
    const folder = await this.folderRepo.findOne({
      where: { id, organizationId: orgId },
    });
    if (!folder) {
      throw new NotFoundException(
        'Folder ' + id + ' not found in this organization',
      );
    }
    return folder;
  }

  // ---- Writes ----

  /**
   * Create a folder under `parentId` (or at the org root when null/omitted).
   * Validates the parent exists in the org; enforces sibling-name uniqueness
   * `(org, parentId, name)` — a duplicate maps to a 409. Root-level names are
   * checked in-service (Postgres treats NULL `parent_id` as distinct in the
   * plain UNIQUE constraint, so the DB alone would not catch a root dup).
   */
  async create(orgId: string, dto: CreateFolderDto): Promise<MediaFolder> {
    const parentId = dto.parentId ?? null;
    const name = dto.name.trim();
    if (name.length === 0) {
      throw new BadRequestException('Folder name must not be empty');
    }

    if (parentId !== null) {
      // Parent must exist and belong to this org (Rule 6 — never nest under a
      // foreign folder).
      await this.findOne(orgId, parentId);
    }

    await this.assertNameFree(orgId, parentId, name, null);

    const folder = this.folderRepo.create({ organizationId: orgId, parentId, name });
    let saved: MediaFolder;
    try {
      saved = await this.folderRepo.save(folder);
    } catch (error: unknown) {
      // The DB unique index is the authoritative race guard for nested folders
      // (two concurrent creates of the same sibling name): map it to a 409.
      if (this.isFolderNameUniqueViolation(error)) {
        throw new ConflictException(
          'A folder named "' + name + '" already exists here',
        );
      }
      throw this.wrap(error, 'create');
    }
    this.logger.log(
      'Created media folder ' + saved.id + ' ("' + name + '", parent ' +
        (parentId ?? 'root') + ') in org ' + orgId,
    );
    return saved;
  }

  /**
   * Rename and/or reparent a folder (RFC §6.2). The PATCH distinguishes an
   * ABSENT `parentId` (leave the parent unchanged) from an explicit `null`
   * (move to root). Reparenting is CYCLE-SAFE: a folder may not be moved into
   * itself or any of its descendants. Sibling-name uniqueness is re-checked at
   * the destination.
   */
  async update(
    orgId: string,
    id: string,
    dto: UpdateFolderDto,
  ): Promise<MediaFolder> {
    const folder = await this.findOne(orgId, id);

    const renaming = dto.name !== undefined && dto.name.trim() !== folder.name;
    // `'parentId' in dto` distinguishes absent (no reparent) from explicit
    // null (move to root). class-validator leaves an explicit null on the DTO.
    const reparenting =
      Object.prototype.hasOwnProperty.call(dto, 'parentId') &&
      (dto.parentId ?? null) !== folder.parentId;

    const nextName = renaming && dto.name !== undefined ? dto.name.trim() : folder.name;
    if (renaming && nextName.length === 0) {
      throw new BadRequestException('Folder name must not be empty');
    }

    if (!renaming && !reparenting) {
      // Nothing changed — return the row untouched.
      return folder;
    }

    // A pure rename can't create a cycle, so it skips the advisory-lock dance —
    // a save against the (org, parent, name) index is its own race guard.
    if (!reparenting) {
      await this.assertNameFree(orgId, folder.parentId, nextName, id);
      folder.name = nextName;
      let saved: MediaFolder;
      try {
        saved = await this.folderRepo.save(folder);
      } catch (error: unknown) {
        if (this.isFolderNameUniqueViolation(error)) {
          throw new ConflictException(
            'A folder named "' + nextName + '" already exists here',
          );
        }
        throw this.wrap(error, 'update');
      }
      this.logger.log(
        'Updated media folder ' + id + ' in org ' + orgId +
          ' (renamed to "' + nextName + '")',
      );
      return saved;
    }

    // Reparent path. The cycle check (read the subtree, reject if the new parent
    // is a descendant) followed by the write is a classic TOCTOU: two concurrent
    // reparents in the same org could each pass the check against the OLD tree
    // and together form a cycle (finding #18). Serialize all reparents in the
    // org behind a per-org transaction advisory lock so the check and the write
    // see a stable tree. `pg_advisory_xact_lock` auto-releases at commit/rollback.
    const nextParentId = dto.parentId ?? null;
    return this.dataSource.transaction(async (manager) => {
      await this.acquireOrgFolderLock(manager, orgId);

      const folderRepo = manager.getRepository(MediaFolder);
      // Re-load under the lock — the tree may have shifted before we acquired it.
      const current = await folderRepo.findOne({
        where: { id, organizationId: orgId },
      });
      if (!current) {
        throw new NotFoundException(
          'Folder ' + id + ' not found in this organization',
        );
      }

      if (nextParentId !== null) {
        if (nextParentId === id) {
          throw new BadRequestException('A folder cannot be moved into itself');
        }
        // The new parent must exist in the org…
        const parent = await folderRepo.findOne({
          where: { id: nextParentId, organizationId: orgId },
        });
        if (!parent) {
          throw new NotFoundException(
            'Folder ' + nextParentId + ' not found in this organization',
          );
        }
        // …and must NOT be a descendant of this folder (would create a cycle).
        // Computed under the lock against the now-stable tree.
        const descendantIds = await this.collectDescendantIds(orgId, id, manager);
        if (descendantIds.has(nextParentId)) {
          throw new BadRequestException(
            'A folder cannot be moved into one of its own descendants',
          );
        }
      }

      // Re-check sibling-name uniqueness at the destination, excluding self.
      await this.assertNameFree(orgId, nextParentId, nextName, id, manager);

      current.name = nextName;
      current.parentId = nextParentId;
      let saved: MediaFolder;
      try {
        saved = await folderRepo.save(current);
      } catch (error: unknown) {
        if (this.isFolderNameUniqueViolation(error)) {
          throw new ConflictException(
            'A folder named "' + nextName + '" already exists at the destination',
          );
        }
        throw this.wrap(error, 'update');
      }
      this.logger.log(
        'Updated media folder ' + id + ' in org ' + orgId +
          (renaming ? ' (renamed to "' + nextName + '")' : '') +
          ' (reparented to ' + (nextParentId ?? 'root') + ')',
      );
      return saved;
    });
  }

  /**
   * Take a per-org transaction advisory lock so concurrent reparents (and the
   * folder-delete reparent) in the same org serialize, closing the cycle-check
   * TOCTOU (finding #18). `hashtext(orgId)` maps the UUID to the int4 the
   * single-arg advisory-lock function wants; collisions across orgs are
   * harmless (they only over-serialize, never under-serialize). The lock is
   * held until the surrounding transaction commits or rolls back.
   */
  private async acquireOrgFolderLock(
    manager: EntityManager,
    orgId: string,
  ): Promise<void> {
    await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [orgId]);
  }

  /**
   * Delete a folder with the §6.5 orphan-to-root policy (the safe default):
   *   1. Reparent the folder's DIRECT child folders to the deleted folder's
   *      parent (or root if it was top-level).
   *   2. Orphan the folder's DIRECT media entries to that same destination
   *      (`folderId` set to the parent / null), AUTO-SUFFIXING any name that
   *      now collides at the destination.
   *   3. Delete the folder row.
   * Content (bytes) is NEVER cascade-deleted by reorganizing. The whole
   * operation runs in one transaction so a half-orphaned tree can't be left
   * behind. Tenant-isolated throughout (Rule 6).
   */
  async remove(orgId: string, id: string): Promise<void> {
    // Fast 404 pre-check outside the lock; the AUTHORITATIVE read happens under
    // the lock below. The destination must be lock-stable — a concurrent
    // reparent of THIS folder could otherwise move it between reading its parent
    // and acquiring the lock, sending children/media to a stale destination.
    await this.findOne(orgId, id);

    // Hoisted for the post-commit log; set from the lock-stable read below.
    let destination: string | null = null;
    let removed = false;

    await this.dataSource.transaction(async (manager) => {
      // Reparenting children is the same tree mutation a concurrent reparent
      // could race (finding #18) — serialize behind the per-org folder lock.
      await this.acquireOrgFolderLock(manager, orgId);

      const folderRepo = manager.getRepository(MediaFolder);
      const mediaRepo = manager.getRepository(MediaAsset);

      // Re-load THIS folder under the lock and derive the destination from the
      // locked read, so a reparent that committed between the pre-check and the
      // lock can't leave us with a stale parent (mirrors update()'s reparent).
      const current = await folderRepo.findOne({
        where: { id, organizationId: orgId },
      });
      if (!current) {
        // A concurrent delete won the race — the folder is already gone.
        return;
      }
      destination = current.parentId; // null ⇒ root

      // 1) Reparent direct child folders to the destination. A child renamed
      // by this move can't collide on name (it keeps its own name, and a child
      // of `folder` is by definition not already a sibling at `destination`),
      // but two folders with the same name — one already at `destination`, one
      // a child of `folder` — could clash. Suffix-on-clash is not meaningful
      // for folders (names are operator-facing), so we surface a 409 instead.
      const childFolders = await folderRepo.find({
        where: { organizationId: orgId, parentId: id },
      });
      for (const child of childFolders) {
        child.parentId = destination;
        try {
          await folderRepo.save(child);
        } catch (error: unknown) {
          if (this.isFolderNameUniqueViolation(error)) {
            throw new ConflictException(
              'Cannot delete folder: child folder "' + child.name +
                '" would collide with an existing folder at the destination. ' +
                'Rename one of them first.',
            );
          }
          throw this.wrap(error, 'remove(reparent-child)');
        }
      }

      // 2) Orphan direct media entries to the destination, auto-suffixing on a
      // name collision at the destination (reuses the Phase-1 suffix logic).
      const entries = await mediaRepo.find({
        where: { organizationId: orgId, folderId: id },
      });
      for (const entry of entries) {
        await this.orphanEntry(mediaRepo, entry, destination);
      }

      // 3) Delete the (now-empty) folder row.
      await folderRepo.delete({ id, organizationId: orgId });
      removed = true;
    });

    if (removed) {
      this.logger.log(
        'Deleted media folder ' + id + ' in org ' + orgId +
          ' (children + entries orphaned to ' + (destination ?? 'root') + ')',
      );
    } else {
      this.logger.warn(
        'Media folder ' + id + ' in org ' + orgId +
          ' was already gone when delete acquired the lock — no-op',
      );
    }
  }

  // ---- Internals ----

  /**
   * Move one media entry to `destination`, auto-suffixing its `fileName` on a
   * `(org, folder, name)` collision at the destination. Delegates the
   * deterministic suffix-retry loop to the shared {@link saveWithFileNameSuffix}
   * helper (#20 — same loop the upload path uses), passing the
   * transaction-bound repo so it participates in the folder-delete transaction.
   */
  private async orphanEntry(
    mediaRepo: Repository<MediaAsset>,
    entry: MediaAsset,
    destination: string | null,
  ): Promise<MediaAsset> {
    const desired = entry.fileName;
    entry.folderId = destination;
    return saveWithFileNameSuffix<MediaAsset>({
      repo: mediaRepo,
      entity: entry,
      desiredFileName: desired,
      setFileName: (e, name) => {
        e.fileName = name;
      },
      isCollision: (error) => this.isAssetNameUniqueViolation(error),
      onHardError: (error) => {
        this.logger.warn(
          'Suffix-retry exhausted/failed orphaning "' + desired + '" (entry ' +
            entry.id + ') to ' + (destination ?? 'root'),
        );
        return this.wrap(error, 'remove(orphan-entry)');
      },
    });
  }

  /**
   * Throw a 409 when a folder named `name` already exists among the siblings of
   * `parentId` in the org (excluding `excludeId`, the row being updated). This
   * is the service-side guard root-level names need (the DB UNIQUE treats NULL
   * `parent_id` as distinct) and a friendly pre-check for nested ones. Accepts
   * an optional transaction `manager` so the reparent path runs it under the
   * per-org advisory lock.
   */
  private async assertNameFree(
    orgId: string,
    parentId: string | null,
    name: string,
    excludeId: string | null,
    manager?: EntityManager,
  ): Promise<void> {
    const repo = manager ? manager.getRepository(MediaFolder) : this.folderRepo;
    const existing = await repo.findOne({
      where: {
        organizationId: orgId,
        parentId: parentId === null ? IsNull() : parentId,
        name,
      },
    });
    if (existing && existing.id !== excludeId) {
      throw new ConflictException(
        'A folder named "' + name + '" already exists here',
      );
    }
  }

  /**
   * Collect the id-set of every descendant of `rootId` (children, grandchildren,
   * …) within the org. Walks the folder list level by level off a single
   * tenant-scoped fetch — no recursive SQL, and inherently safe against any
   * pre-existing cycle (each id is visited once). Used to reject a reparent
   * that would move a folder into its own subtree. Accepts an optional
   * transaction `manager` so the cycle check reads the locked, stable tree.
   */
  private async collectDescendantIds(
    orgId: string,
    rootId: string,
    manager?: EntityManager,
  ): Promise<Set<string>> {
    const repo = manager ? manager.getRepository(MediaFolder) : this.folderRepo;
    const all = await repo.find({
      where: { organizationId: orgId },
      select: { id: true, parentId: true },
    });
    const childrenByParent = new Map<string, string[]>();
    for (const f of all) {
      if (f.parentId === null) continue;
      const list = childrenByParent.get(f.parentId) ?? [];
      list.push(f.id);
      childrenByParent.set(f.parentId, list);
    }
    const descendants = new Set<string>();
    const stack = [...(childrenByParent.get(rootId) ?? [])];
    while (stack.length > 0) {
      const next = stack.pop() as string;
      if (descendants.has(next)) continue; // cycle / diamond guard
      descendants.add(next);
      for (const child of childrenByParent.get(next) ?? []) {
        if (!descendants.has(child)) stack.push(child);
      }
    }
    return descendants;
  }

  /**
   * UNIQUE-violation matcher for the folder's `(org, parent, name)` uniqueness.
   * Matches the COALESCE-sentinel expression index (finding #11 — the one that
   * fires for ROOT collisions too) AND, defensively, the legacy plain-constraint
   * name in case an environment still carries it.
   */
  private isFolderNameUniqueViolation(error: unknown): boolean {
    return (
      isUniqueViolation(error, 'UQ_media_folders_org_parent_name_coalesce') ||
      isUniqueViolation(error, 'UQ_media_folders_org_parent_name')
    );
  }

  /** UNIQUE-violation matcher for the entry's `(org, folder, name)` index. */
  private isAssetNameUniqueViolation(error: unknown): boolean {
    return isUniqueViolation(error, 'UQ_media_assets_org_folder_name');
  }

  private wrap(error: unknown, op: string): Error {
    if (error instanceof ConflictException || error instanceof BadRequestException) {
      return error;
    }
    const err = error instanceof Error ? error : new Error(String(error));
    this.logger.error(
      'MediaFoldersService.' + op + ' failed: ' + err.message,
      err.stack,
    );
    return new InternalServerErrorException('Failed to ' + op + ' folder');
  }
}
