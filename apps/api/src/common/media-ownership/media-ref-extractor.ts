import { Repository } from 'typeorm';
import { UnprocessableEntityException } from '@nestjs/common';
import { MediaAsset } from '../../modules/media/entities/media-asset.entity';

/**
 * Per-client cross-user media reference rule (Phase 4b).
 *
 * A video wall or design can only reference media owned by the same user
 * who saves the video-wall/design (or that user is SUPER_ADMIN). Sharing
 * is a future feature; for now an offending save is rejected with a
 * 422 listing the offending media ids.
 *
 * Media references inside canvas / video-wall payloads take two shapes:
 *
 *  1. An explicit `mediaId`, `mediaAssetId`, or `assetId` field set by
 *     the editor (the cleanest case).
 *  2. A URL string that contains `/media/<uuid>` — the storage-key
 *     path produced by `MediaService.create` (`org/<orgId>/media/<uuid>`)
 *     and surfaced through the signed-URL proxy.
 *
 * We collect both, deduplicate to a `Set<string>`, then ask the DB
 * which of those ids belong to a DIFFERENT user inside the same org.
 * Out-of-org ids are silently ignored — the design itself is already
 * tenant-isolated, and we don't want to leak cross-tenant existence.
 */

const UUID_RE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const MEDIA_PATH_RE = /\/media\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;
const FIELD_KEYS = new Set(['mediaId', 'mediaAssetId', 'assetId']);

/**
 * Recursively walk a JSON-shaped value and collect every media id
 * referenced. Safe to call on `null`, primitives, arrays, and nested
 * objects. Cycles are not expected (TypeORM serializes to JSONB which
 * cannot contain cycles), but the visited-set is cheap insurance.
 */
export function extractMediaIds(value: unknown): Set<string> {
  const out = new Set<string>();
  const visited = new WeakSet<object>();

  const visit = (node: unknown): void => {
    if (node === null || node === undefined) return;
    if (typeof node === 'string') {
      let m: RegExpExecArray | null;
      const re = new RegExp(MEDIA_PATH_RE.source, MEDIA_PATH_RE.flags);
      while ((m = re.exec(node)) !== null) {
        out.add(m[1].toLowerCase());
      }
      return;
    }
    if (typeof node !== 'object') return;
    if (visited.has(node as object)) return;
    visited.add(node as object);

    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }

    for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
      if (FIELD_KEYS.has(key) && typeof val === 'string') {
        const trimmed = val.trim().toLowerCase();
        if (UUID_RE.test(trimmed)) {
          // Reset lastIndex after a global-regex test() call so the
          // next iteration starts clean.
          UUID_RE.lastIndex = 0;
          out.add(trimmed);
        }
      } else {
        visit(val);
      }
    }
  };

  visit(value);
  return out;
}

/**
 * Resolve the set of foreign-owned media ids: ids that exist in this
 * org but belong to a user other than the caller. SUPER_ADMIN bypasses
 * the check (returns an empty set).
 *
 * Out-of-org ids are NOT returned as violations — the tenant filter
 * already 404s them on read, so a save can carry them without leaking
 * existence. Practically these come from imported / template designs
 * that referenced media in another tenant, which the renderer would
 * 404 on at runtime anyway.
 */
export async function findForeignOwnedMedia(
  mediaRepo: Repository<MediaAsset>,
  orgId: string,
  userId: string,
  isSuperAdmin: boolean,
  mediaIds: Set<string>,
): Promise<string[]> {
  if (isSuperAdmin || mediaIds.size === 0) return [];
  const rows = await mediaRepo
    .createQueryBuilder('m')
    .select(['m.id'])
    .where('m.organizationId = :orgId', { orgId })
    .andWhere('m.id IN (:...ids)', { ids: Array.from(mediaIds) })
    .andWhere('m.uploadedByUserId != :userId', { userId })
    .getMany();
  return rows.map((r) => r.id);
}

/**
 * Throw a 422 `MEDIA_OWNERSHIP_VIOLATION` if the caller is saving a
 * payload that references media owned by another user in the same org.
 * Convenience wrapper for the save endpoints (designs.saveCanvas,
 * videoWalls.create, videoWalls.update).
 */
export async function assertNoForeignMediaRefs(
  mediaRepo: Repository<MediaAsset>,
  orgId: string,
  userId: string,
  isSuperAdmin: boolean,
  payload: unknown,
): Promise<void> {
  const ids = extractMediaIds(payload);
  const foreign = await findForeignOwnedMedia(
    mediaRepo,
    orgId,
    userId,
    isSuperAdmin,
    ids,
  );
  if (foreign.length > 0) {
    throw new UnprocessableEntityException({
      code: 'MEDIA_OWNERSHIP_VIOLATION',
      message:
        'This save references media owned by another user. ' +
        'Media sharing is not enabled — only your own uploads can be used.',
      details: { offendingMediaIds: foreign },
    });
  }
}
