import { createHash, randomUUID } from 'crypto';
import {
  BadRequestException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import {
  MediaAssetStatus,
  MediaType,
  PlatformAuditAction,
  type GlobalFontSource,
} from '@vewport/shared-types';
import { MediaAsset } from '../media/entities/media-asset.entity';
import { MediaContent } from '../media/entities/media-content.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { FontsService } from '../media/services/fonts.service';
import { MEDIA_STORAGE } from '../../workers/storage/media-storage.token';
import type { MediaStorage } from '../../workers/storage/media-storage.interface';
import { PLATFORM_ORG_ID } from '../../common/platform-org';
import { PlatformAuditService } from './platform-audit.service';
import type { AdminGlobalFontRow } from './types/admin-content-rows';

/** The actor + source IP threaded from the authenticated admin, for audit. */
export interface AdminFontsActor {
  userId: string;
  email: string;
  ip: string | null;
}

/**
 * Platform-admin global fonts (ADR 185, hardened by ADR 186).
 *
 * A SUPER_ADMIN PROMOTES an org's uploaded FONT to global; it then appears in
 * EVERY org's designer picker and player config through `FontsService.
 * listOrgFonts`'s deliberate cross-tenant union (SECURITY.md I-37).
 *
 * ADR 186 changed what "promote" DOES. It used to flip `is_global` on the source
 * org's row, which coupled a fleet-wide asset to one customer's lifecycle:
 * `media_assets.organization_id` and `media_contents.organization_id` are both
 * ON DELETE CASCADE, so that customer deleting their account took the font —
 * bytes included — away from every org using it. Promotion now COPIES the font
 * into the reserved platform org ({@link PLATFORM_ORG_ID}): fresh object, fresh
 * `media_contents` blob, fresh `media_assets` entry carrying `is_global = true`
 * and a {@link GlobalFontSource} provenance snapshot. The source org's row is
 * left untouched and stays an ordinary, freely deletable org font.
 *
 * Consequences worth knowing:
 *  - DEMOTE deletes the platform copy; the blob loses its last reference and
 *    `BlobGcSweepService` reclaims the object after its grace TTL.
 *  - Re-promoting the same source asset is idempotent — the provenance snapshot
 *    (`global_font_source->>'assetId'`) is the key, so the bytes are copied once.
 *  - A pre-ADR-186 LEGACY promotion (an `is_global` row NOT owned by the
 *    platform org) still delivers, but still carries the cascade exposure.
 *    Promoting it again heals it: the copy is made and the source flag cleared.
 *
 * This service owns the WRITE side of `is_global` — the only place it is mutated
 * — plus the platform-audit trail. Cross-org by design: reads/writes are by BARE
 * id, correct ONLY behind the admin guard stack.
 */
@Injectable()
export class AdminFontsService {
  private readonly logger = new Logger(AdminFontsService.name);

  constructor(
    @InjectRepository(MediaAsset)
    private readonly mediaRepo: Repository<MediaAsset>,
    @InjectRepository(MediaContent)
    private readonly contentRepo: Repository<MediaContent>,
    @InjectRepository(Organization)
    private readonly orgRepo: Repository<Organization>,
    private readonly fonts: FontsService,
    private readonly audit: PlatformAuditService,
    @Inject(MEDIA_STORAGE) private readonly storage: MediaStorage,
  ) {}

  /**
   * Promote a READY FONT asset to global by copying it into the platform org.
   *
   * Idempotent three ways: the id of an existing platform copy returns that copy,
   * a source asset that has already been promoted returns its existing copy
   * (bytes are never re-copied), and promoting a LEGACY in-place global performs
   * the copy and clears the stale source flag. 404 when the id is not a font
   * asset; 400 when it is not yet READY (a font mid-upload, or one that failed
   * magic-byte validation, must never be advertised platform-wide).
   */
  async promote(
    assetId: string,
    actor: AdminFontsActor,
  ): Promise<AdminGlobalFontRow> {
    const asset = await this.loadFontAsset(assetId);

    // Already the platform-owned copy — nothing to copy. Flip the flag only in
    // the (unreachable by design) case of a platform font that lost it.
    if (asset.organizationId === PLATFORM_ORG_ID) {
      if (!asset.isGlobal) {
        asset.isGlobal = true;
        await this.mediaRepo.save(asset);
      }
      return this.toRow(asset);
    }

    if (asset.status !== MediaAssetStatus.READY) {
      throw new BadRequestException(
        'Font ' + assetId + ' is not READY and cannot be promoted',
      );
    }

    const existing = await this.findCopyOf(assetId);
    if (existing) {
      // Already promoted. Still clear a stale source flag if this asset was
      // ALSO promoted in place before ADR 186 — the copy is the live one.
      await this.clearLegacyFlag(asset);
      return this.toRow(existing);
    }

    const copy = await this.copyToPlatformOrg(asset);
    await this.clearLegacyFlag(asset);

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: PlatformAuditAction.PROMOTE_FONT,
      targetType: 'media',
      targetId: copy.id,
      metadata: {
        organizationId: asset.organizationId,
        sourceAssetId: asset.id,
        targetLabel: asset.fontFamily ?? asset.originalName,
      },
      ip: actor.ip,
    });
    this.logger.log(
      'Promoted font ' + asset.id + ' (family "' + (asset.fontFamily ?? '?') +
        '", org ' + asset.organizationId + ') to GLOBAL as platform copy ' +
        copy.id + ' by ' + actor.email,
    );
    return this.toRow(copy);
  }

  /**
   * Withdraw a global font. For the normal (platform-owned) case this DELETES
   * the copy — the source org's own font is unaffected, and the orphaned blob is
   * reclaimed by `BlobGcSweepService` after its grace TTL. For a LEGACY in-place
   * global it just clears the flag, as ADR 185 did. Idempotent: a non-global,
   * non-platform font is a no-op. 404 when the id is not a font asset.
   */
  async demote(assetId: string, actor: AdminFontsActor): Promise<void> {
    const asset = await this.loadFontAsset(assetId);
    const isPlatformCopy = asset.organizationId === PLATFORM_ORG_ID;
    if (!isPlatformCopy && !asset.isGlobal) return;

    // Snapshot what the audit row needs before the entity is removed.
    const label = asset.fontFamily ?? asset.originalName;
    const sourceOrgId = asset.globalFontSource?.organizationId ?? asset.organizationId;

    if (isPlatformCopy) {
      await this.mediaRepo.remove(asset);
    } else {
      asset.isGlobal = false;
      await this.mediaRepo.save(asset);
    }

    await this.audit.record({
      actorUserId: actor.userId,
      actorEmail: actor.email,
      action: PlatformAuditAction.DEMOTE_FONT,
      targetType: 'media',
      targetId: assetId,
      metadata: { organizationId: sourceOrgId, targetLabel: label },
      ip: actor.ip,
    });
    this.logger.log(
      (isPlatformCopy
        ? 'Demoted global font ' + assetId + ' (platform copy deleted; source org ' +
          sourceOrgId + ')'
        : 'Demoted LEGACY in-place global font ' + assetId + ' back to org ' +
          sourceOrgId) + ' by ' + actor.email,
    );
  }

  /** List every current global font, newest first, with source-org provenance. */
  async listGlobal(): Promise<AdminGlobalFontRow[]> {
    const rows = await this.mediaRepo.find({
      where: {
        isGlobal: true,
        mediaType: MediaType.FONT,
        status: MediaAssetStatus.READY,
      },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    // Resolve the LIVE name of each provenance org in one query, so a renamed
    // org reads correctly; the snapshot is the fallback for a deleted one.
    const orgNames = await this.resolveOrgNames(
      rows.map((r) => r.globalFontSource?.organizationId ?? r.organizationId),
    );
    const out: AdminGlobalFontRow[] = [];
    for (const row of rows) {
      out.push(await this.toRow(row, orgNames));
    }
    return out;
  }

  /**
   * Copy a source FONT into the platform org: put the bytes at a platform-owned
   * key, mint (or reuse) the platform blob, then create the `is_global` entry
   * that carries the provenance snapshot.
   *
   * Blob reuse is by `(platform org, checksum)`, the same content-addressing the
   * normal upload path uses — two orgs promoting byte-identical files share one
   * platform blob, and the GC only reclaims it once BOTH copies are demoted.
   */
  private async copyToPlatformOrg(source: MediaAsset): Promise<MediaAsset> {
    if (!source.storageKey) {
      throw new BadRequestException(
        'Font ' + source.id + ' has no stored object and cannot be promoted',
      );
    }
    const bytes = await this.readSourceBytes(source.storageKey, source.id);
    const checksum = source.checksumSha256 ?? sha256Of(bytes);

    const blob = await this.findOrCreatePlatformBlob(source, bytes, checksum);
    const sourceOrgName =
      (await this.resolveOrgNames([source.organizationId])).get(
        source.organizationId,
      ) ?? source.organizationId;

    const provenance: GlobalFontSource = {
      assetId: source.id,
      organizationId: source.organizationId,
      organizationName: sourceOrgName,
      promotedAt: new Date().toISOString(),
    };

    const copyId = randomUUID();
    const entry = this.mediaRepo.create({
      id: copyId,
      organizationId: PLATFORM_ORG_ID,
      // The platform org's file-entry uniqueness is `(org, folder, fileName)`;
      // prefixing with the copy's own uuid keeps two same-named promotions from
      // colliding. Nobody browses this org's library — `originalName` carries
      // the human label.
      fileName: (copyId + '-' + source.fileName).slice(0, 512),
      originalName: source.originalName,
      mediaType: MediaType.FONT,
      mimeType: source.mimeType,
      fileSize: source.fileSize,
      width: null,
      height: null,
      duration: null,
      url: blob.storageKey,
      thumbnailUrl: null,
      storageKey: blob.storageKey,
      checksumSha256: checksum,
      tags: [],
      status: MediaAssetStatus.READY,
      // The promoting SUPER_ADMIN lives in `admin_users`, a different table from
      // this NOT NULL FK's target, so the copy inherits the source uploader.
      // Safe: user rows are ANONYMISED on account deletion, never removed
      // (AccountDeletionService), so the FK can never dangle. Nothing reads it
      // here — per-uploader media filtering needs a membership in the owning
      // org, and the platform org has none.
      uploadedByUserId: source.uploadedByUserId,
      renditions: [],
      hlsManifestKey: null,
      transcodeStatus: 'skipped',
      optimizedVariants: null,
      folderId: null,
      contentId: blob.id,
      fontFamily: source.fontFamily,
      isSample: false,
      isGlobal: true,
      globalFontSource: provenance,
    });

    try {
      return await this.mediaRepo.save(entry);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to persist the platform copy of font ' + source.id + ': ' +
          err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to promote the font to global',
      );
    }
  }

  /** Fetch the source object's bytes, mapping any storage failure to a 500. */
  private async readSourceBytes(
    storageKey: string,
    assetId: string,
  ): Promise<Buffer> {
    try {
      return await this.storage.getObject(storageKey);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Could not read font ' + assetId + ' from ' + storageKey + ': ' +
          err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Could not read the font from object storage',
      );
    }
  }

  /**
   * Find the platform blob for this checksum, or store the bytes under a
   * platform-owned key and create it. Mirrors `MediaService.findOrCreateBlob`,
   * including the orphan-object cleanup when the row write loses a race.
   */
  private async findOrCreatePlatformBlob(
    source: MediaAsset,
    bytes: Buffer,
    checksum: string,
  ): Promise<MediaContent> {
    const existing = await this.contentRepo.findOne({
      where: { organizationId: PLATFORM_ORG_ID, checksumSha256: checksum },
    });
    if (existing) {
      // Re-referenced right now — push the GC grace clock out so the sweep
      // cannot reap a blob the new entry is about to point at.
      existing.lastReferencedAt = new Date();
      await this.contentRepo.save(existing);
      return existing;
    }

    const blobId = randomUUID();
    const ext = extensionOf(source.originalName) || extensionOf(source.storageKey ?? '');
    const storageKey =
      'org/' + PLATFORM_ORG_ID + '/media/' + blobId + (ext ? '.' + ext : '');

    let putKey: string;
    try {
      const put = await this.storage.putObject(
        storageKey,
        bytes,
        source.mimeType,
        bytes.length,
      );
      putKey = put.storageKey;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Storage put failed for platform font blob ' + storageKey + ': ' +
          err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to copy the font into platform storage',
      );
    }

    const blob = this.contentRepo.create({
      id: blobId,
      organizationId: PLATFORM_ORG_ID,
      checksumSha256: checksum,
      storageKey: putKey,
      mimeType: source.mimeType,
      fileSize: bytes.length,
      width: null,
      height: null,
      duration: null,
      thumbnailUrl: null,
      renditions: [],
      hlsManifestKey: null,
      transcodeStatus: 'skipped',
      optimizedVariants: null,
      // Fonts have no derived artifacts to author, so the blob is complete the
      // moment its object lands — no media-worker job is enqueued for the copy.
      status: 'ready',
      lastReferencedAt: new Date(),
    });

    try {
      return await this.contentRepo.save(blob);
    } catch (error: unknown) {
      // A concurrent promote of the same bytes won the (org, checksum) unique
      // constraint — adopt the winner and drop the object we just orphaned.
      const winner = await this.contentRepo.findOne({
        where: { organizationId: PLATFORM_ORG_ID, checksumSha256: checksum },
      });
      if (winner) {
        this.storage.deleteObject(putKey).catch((cleanupErr: unknown) => {
          const e =
            cleanupErr instanceof Error ? cleanupErr : new Error(String(cleanupErr));
          this.logger.warn(
            'Orphan platform font object cleanup failed for ' + putKey + ': ' +
              e.message,
          );
        });
        return winner;
      }
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to persist the platform font blob ' + blobId + ': ' + err.message,
        err.stack,
      );
      this.storage.deleteObject(putKey).catch(() => undefined);
      throw new InternalServerErrorException(
        'Failed to copy the font into platform storage',
      );
    }
  }

  /**
   * The platform copy made from `sourceAssetId`, or null. The provenance
   * snapshot is the idempotency key; the tiny `is_global` partial index carries
   * the scan.
   */
  private async findCopyOf(sourceAssetId: string): Promise<MediaAsset | null> {
    return this.mediaRepo
      .createQueryBuilder('a')
      .where('a.organization_id = :orgId', { orgId: PLATFORM_ORG_ID })
      .andWhere('a.is_global = true')
      .andWhere("a.global_font_source ->> 'assetId' = :sourceId", {
        sourceId: sourceAssetId,
      })
      .getOne();
  }

  /**
   * Clear a pre-ADR-186 in-place `is_global` flag on a source row now that a
   * platform copy owns the delivery. No-op on a row that never had it.
   */
  private async clearLegacyFlag(asset: MediaAsset): Promise<void> {
    if (!asset.isGlobal) return;
    asset.isGlobal = false;
    await this.mediaRepo.save(asset);
    this.logger.log(
      'Cleared the legacy in-place global flag on font ' + asset.id +
        ' — the platform copy now owns delivery',
    );
  }

  /** Load a FONT asset by BARE id (cross-org, admin-only). 404 otherwise. */
  private async loadFontAsset(assetId: string): Promise<MediaAsset> {
    const asset = await this.mediaRepo.findOne({ where: { id: assetId } });
    if (!asset || asset.mediaType !== MediaType.FONT) {
      throw new NotFoundException('Font asset ' + assetId + ' not found');
    }
    return asset;
  }

  /** Batch-resolve org names for the listing (one query, id → name). */
  private async resolveOrgNames(orgIds: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(orgIds)];
    if (unique.length === 0) return new Map();
    const orgs = await this.orgRepo.find({
      where: { id: In(unique) },
      select: { id: true, name: true },
    });
    return new Map(orgs.map((o) => [o.id, o.name]));
  }

  /**
   * Project a global FONT row to an {@link AdminGlobalFontRow}, reusing
   * FontsService's {@link FontsService.toOrgFont} for the family/format/url so
   * the admin preview matches exactly what an org receives.
   *
   * Provenance comes from the {@link GlobalFontSource} snapshot on a platform
   * copy and from the owning org on a legacy in-place row. The org NAME prefers
   * the live value (so a rename shows through) and falls back to the snapshot —
   * which is the only thing left once the source org is deleted.
   */
  private async toRow(
    asset: MediaAsset,
    orgNames?: Map<string, string>,
  ): Promise<AdminGlobalFontRow> {
    const font = await this.fonts.toOrgFont(asset);
    const provenance = asset.globalFontSource;
    const sourceOrgId = provenance?.organizationId ?? asset.organizationId;
    const liveName =
      orgNames?.get(sourceOrgId) ??
      (
        await this.orgRepo.findOne({
          where: { id: sourceOrgId },
          select: { name: true },
        })
      )?.name ??
      null;
    return {
      id: asset.id,
      family: font?.family ?? asset.fontFamily ?? asset.originalName,
      format: font?.format ?? 'woff2',
      url: font?.url ?? '',
      sourceOrgId,
      sourceOrgName: liveName ?? provenance?.organizationName ?? null,
      sourceOrgExists: liveName !== null,
      platformOwned: asset.organizationId === PLATFORM_ORG_ID,
      createdAt: asset.createdAt.toISOString(),
    };
  }
}

/** Lowercased extension without the dot, or '' when the name carries none. */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : '';
}

/** SHA-256 of the copied bytes — only needed for a source row missing one. */
function sha256Of(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}
