import 'reflect-metadata';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { QueryFailedError, type Repository } from 'typeorm';
import { MediaFoldersService } from '../services/media-folders.service';
import type { MediaAsset } from '../entities/media-asset.entity';
import type { MediaFolder } from '../entities/media-folder.entity';

/**
 * MediaFoldersService (RFC §6.2, §6.5, §9) — create / list / rename+reparent /
 * delete-orphan-to-root, all tenant-isolated.
 *
 * Cases locked in here:
 *   1. create — root-level sibling-name uniqueness → ConflictException.
 *   2. create — parent must belong to the org → NotFoundException.
 *   3. create — DB race (UQ violation) maps to a 409.
 *   4. reparent cycle-prevention — into itself / a descendant → BadRequest.
 *   5. reparent — valid move re-checks the destination name (409 on clash).
 *   6. delete — orphan-to-root: child folders reparented + media entries
 *      folderId-nulled to the deleted folder's parent.
 *   7. delete — auto-suffix on an orphaned media name collision at the
 *      destination (reuses the deterministic suffix loop).
 *
 * Hand-rolled in-memory repos (no DB boot) — same style as the rest of the
 * media specs. The transaction manager hands back the same repo instances so
 * the delete path's reparent + orphan run against the captured state.
 */

const ORG = 'org-1';

/** A QueryFailedError shaped like the node-postgres unique_violation. */
function uniqueError(constraint: string): QueryFailedError {
  const driverError = Object.assign(
    new Error('duplicate key value violates unique constraint "' + constraint + '"'),
    { code: '23505', constraint },
  );
  return new QueryFailedError('INSERT ...', [], driverError);
}

function folder(overrides: Partial<MediaFolder>): MediaFolder {
  const now = new Date('2026-06-19T00:00:00.000Z');
  return {
    id: 'f-' + Math.random().toString(36).slice(2, 8),
    organizationId: ORG,
    parentId: null,
    name: 'Folder',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  } as MediaFolder;
}

function asset(overrides: Partial<MediaAsset>): MediaAsset {
  const now = new Date('2026-06-19T00:00:00.000Z');
  return {
    id: 'a-' + Math.random().toString(36).slice(2, 8),
    organizationId: ORG,
    fileName: 'logo.png',
    originalName: 'logo.png',
    folderId: null,
    tags: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  } as MediaAsset;
}

/**
 * Build an in-memory folder + asset store backing a MediaFoldersService. The
 * folder repo's `findOne` honours `{ id, organizationId }` and
 * `{ organizationId, parentId, name }` (with `IsNull()` for root); `find`
 * honours `{ organizationId }` and `{ organizationId, parentId }`. The asset
 * repo's `find` honours `{ organizationId, folderId }`, and `save` enforces the
 * `(org, folderId, fileName)` unique index so the auto-suffix loop is real.
 */
function makeService(seed: { folders: MediaFolder[]; assets?: MediaAsset[] }): {
  service: MediaFoldersService;
  folders: MediaFolder[];
  assets: MediaAsset[];
} {
  const folders = [...seed.folders];
  const assets = [...(seed.assets ?? [])];

  // TypeORM's IsNull() is a FindOperator; detect it structurally so the
  // in-memory repo can honour `parentId: IsNull()` in a where clause.
  function isNullOp(v: unknown): boolean {
    return (
      v !== null &&
      typeof v === 'object' &&
      (v as { _type?: string })._type === 'isNull'
    );
  }
  function match<T extends Record<string, unknown>>(
    row: T,
    where: Record<string, unknown>,
  ): boolean {
    return Object.entries(where).every(([key, expected]) => {
      const actual = row[key];
      if (isNullOp(expected)) return actual === null || actual === undefined;
      return actual === expected;
    });
  }

  const folderRepo = {
    create: (input: Partial<MediaFolder>): MediaFolder => folder(input),
    async findOne(opts: { where: Record<string, unknown> }): Promise<MediaFolder | null> {
      return folders.find((f) => match(f as unknown as Record<string, unknown>, opts.where)) ?? null;
    },
    async find(opts?: {
      where?: Record<string, unknown>;
    }): Promise<MediaFolder[]> {
      if (!opts?.where) return [...folders];
      return folders.filter((f) =>
        match(f as unknown as Record<string, unknown>, opts.where as Record<string, unknown>),
      );
    },
    async save(entity: MediaFolder): Promise<MediaFolder> {
      // Enforce the (org, parentId, name) unique constraint for nested folders
      // (root nulls are deliberately distinct, matching Postgres).
      const clash = folders.find(
        (f) =>
          f.id !== entity.id &&
          f.organizationId === entity.organizationId &&
          (f.parentId ?? null) === (entity.parentId ?? null) &&
          f.parentId !== null &&
          f.name === entity.name,
      );
      if (clash) throw uniqueError('UQ_media_folders_org_parent_name');
      const idx = folders.findIndex((f) => f.id === entity.id);
      if (idx >= 0) folders[idx] = entity;
      else folders.push(entity);
      return entity;
    },
    async delete(criteria: { id: string }): Promise<{ affected: number }> {
      const idx = folders.findIndex((f) => f.id === criteria.id);
      if (idx >= 0) {
        folders.splice(idx, 1);
        return { affected: 1 };
      }
      return { affected: 0 };
    },
  } as unknown as Repository<MediaFolder>;

  const mediaRepo = {
    async find(opts?: { where?: Record<string, unknown> }): Promise<MediaAsset[]> {
      if (!opts?.where) return [...assets];
      return assets.filter((a) =>
        match(a as unknown as Record<string, unknown>, opts.where as Record<string, unknown>),
      );
    },
    async save(entity: MediaAsset): Promise<MediaAsset> {
      // Enforce (org, folderId, fileName) uniqueness so the suffix loop is real.
      const clash = assets.find(
        (a) =>
          a.id !== entity.id &&
          a.organizationId === entity.organizationId &&
          (a.folderId ?? null) === (entity.folderId ?? null) &&
          a.fileName === entity.fileName,
      );
      if (clash) throw uniqueError('UQ_media_assets_org_folder_name');
      const idx = assets.findIndex((a) => a.id === entity.id);
      if (idx >= 0) assets[idx] = entity;
      else assets.push(entity);
      return entity;
    },
  } as unknown as Repository<MediaAsset>;

  const dataSource = {
    async transaction<T>(
      cb: (manager: {
        getRepository: (target: unknown) => Repository<MediaFolder> | Repository<MediaAsset>;
        query: (sql: string, params?: unknown[]) => Promise<unknown>;
      }) => Promise<T>,
    ): Promise<T> {
      const manager = {
        getRepository(target: unknown): Repository<MediaFolder> | Repository<MediaAsset> {
          const name = (target as { name?: string })?.name;
          return name === 'MediaFolder'
            ? folderRepo
            : (mediaRepo as Repository<MediaAsset>);
        },
        // The reparent / folder-delete paths take a per-org advisory lock
        // (`pg_advisory_xact_lock`) for cycle-check serialization (#18); the
        // in-memory fake just no-ops it (single-threaded test → no contention).
        async query(): Promise<unknown> {
          return [];
        },
      };
      return cb(manager);
    },
  };

  const service = new MediaFoldersService(
    folderRepo,
    mediaRepo,
    dataSource as never,
  );
  return { service, folders, assets };
}

describe('MediaFoldersService.create', () => {
  it('creates a root folder', async () => {
    const { service, folders } = makeService({ folders: [] });
    const created = await service.create(ORG, { name: 'Campaigns' });
    expect(created.name).toBe('Campaigns');
    expect(created.parentId).toBeNull();
    expect(folders).toHaveLength(1);
  });

  it('rejects a duplicate root-level name (service guard, not the DB)', async () => {
    const { service } = makeService({
      folders: [folder({ id: 'root-a', name: 'Campaigns', parentId: null })],
    });
    await expect(service.create(ORG, { name: 'Campaigns' })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects a parent that does not belong to the org', async () => {
    const { service } = makeService({ folders: [] });
    await expect(
      service.create(ORG, { name: 'Sub', parentId: 'missing-parent' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('nests under a valid parent and enforces the DB unique race', async () => {
    const { service } = makeService({
      folders: [
        folder({ id: 'p', name: 'Parent', parentId: null }),
        folder({ id: 'c', name: 'Child', parentId: 'p' }),
      ],
    });
    // Same name under the same parent → DB UQ violation → 409.
    await expect(
      service.create(ORG, { name: 'Child', parentId: 'p' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('MediaFoldersService.update — rename + reparent (cycle-safe)', () => {
  it('renames a folder', async () => {
    const { service } = makeService({
      folders: [folder({ id: 'f1', name: 'Old', parentId: null })],
    });
    const updated = await service.update(ORG, 'f1', { name: 'New' });
    expect(updated.name).toBe('New');
  });

  it('rejects moving a folder into itself', async () => {
    const { service } = makeService({
      folders: [folder({ id: 'f1', name: 'F1', parentId: null })],
    });
    await expect(
      service.update(ORG, 'f1', { parentId: 'f1' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects moving a folder into one of its descendants (cycle)', async () => {
    // a → b → c ; moving a under c would create a cycle.
    const { service } = makeService({
      folders: [
        folder({ id: 'a', name: 'A', parentId: null }),
        folder({ id: 'b', name: 'B', parentId: 'a' }),
        folder({ id: 'c', name: 'C', parentId: 'b' }),
      ],
    });
    await expect(
      service.update(ORG, 'a', { parentId: 'c' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('allows a valid reparent and re-checks the destination name', async () => {
    const { service, folders } = makeService({
      folders: [
        folder({ id: 'a', name: 'A', parentId: null }),
        folder({ id: 'b', name: 'B', parentId: null }),
        folder({ id: 'c', name: 'C', parentId: 'a' }),
      ],
    });
    const moved = await service.update(ORG, 'c', { parentId: 'b' });
    expect(moved.parentId).toBe('b');
    expect(folders.find((f) => f.id === 'c')?.parentId).toBe('b');
  });

  it('409s when a reparent lands on an existing sibling name', async () => {
    const { service } = makeService({
      folders: [
        folder({ id: 'a', name: 'A', parentId: null }),
        folder({ id: 'b', name: 'B', parentId: null }),
        // both 'a' and 'b' already have a child named "Shared"
        folder({ id: 'a-shared', name: 'Shared', parentId: 'a' }),
        folder({ id: 'b-shared', name: 'Shared', parentId: 'b' }),
      ],
    });
    await expect(
      service.update(ORG, 'a-shared', { parentId: 'b' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('reparents to root with an explicit null parentId', async () => {
    const { service } = makeService({
      folders: [
        folder({ id: 'a', name: 'A', parentId: null }),
        folder({ id: 'c', name: 'C', parentId: 'a' }),
      ],
    });
    const moved = await service.update(ORG, 'c', { parentId: null });
    expect(moved.parentId).toBeNull();
  });
});

describe('MediaFoldersService.remove — orphan-to-root policy (§6.5)', () => {
  it('reparents child folders + orphans media entries to the deleted folder’s parent', async () => {
    // root → mid → leaf ; mid holds one media entry. Deleting mid should:
    //   - reparent leaf under root,
    //   - set the entry's folderId to root,
    //   - delete mid.
    const { service, folders, assets } = makeService({
      folders: [
        folder({ id: 'root', name: 'Root', parentId: null }),
        folder({ id: 'mid', name: 'Mid', parentId: 'root' }),
        folder({ id: 'leaf', name: 'Leaf', parentId: 'mid' }),
      ],
      assets: [asset({ id: 'm1', fileName: 'a.png', folderId: 'mid' })],
    });

    await service.remove(ORG, 'mid');

    expect(folders.find((f) => f.id === 'mid')).toBeUndefined();
    expect(folders.find((f) => f.id === 'leaf')?.parentId).toBe('root');
    expect(assets.find((a) => a.id === 'm1')?.folderId).toBe('root');
  });

  it('orphans direct media entries to the org root when the folder was top-level', async () => {
    const { service, assets } = makeService({
      folders: [folder({ id: 'top', name: 'Top', parentId: null })],
      assets: [asset({ id: 'm1', fileName: 'a.png', folderId: 'top' })],
    });
    await service.remove(ORG, 'top');
    expect(assets.find((a) => a.id === 'm1')?.folderId).toBeNull();
  });

  it('auto-suffixes an orphaned media name that collides at the destination', async () => {
    // Root already has "logo.png"; deleting "sub" orphans its own "logo.png"
    // to root → it must become "logo (2).png", not overwrite or throw.
    const { service, assets } = makeService({
      folders: [folder({ id: 'sub', name: 'Sub', parentId: null })],
      assets: [
        asset({ id: 'root-logo', fileName: 'logo.png', folderId: null }),
        asset({ id: 'sub-logo', fileName: 'logo.png', folderId: 'sub' }),
      ],
    });

    await service.remove(ORG, 'sub');

    const orphaned = assets.find((a) => a.id === 'sub-logo');
    expect(orphaned?.folderId).toBeNull();
    expect(orphaned?.fileName).toBe('logo (2).png');
    // The pre-existing root entry is untouched.
    expect(assets.find((a) => a.id === 'root-logo')?.fileName).toBe('logo.png');
  });

  it('404s deleting a folder from another org (tenant isolation)', async () => {
    const { service } = makeService({
      folders: [folder({ id: 'f1', name: 'F1', parentId: null })],
    });
    await expect(service.remove('other-org', 'f1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
