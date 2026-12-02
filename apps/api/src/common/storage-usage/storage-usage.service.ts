import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, type EntityManager } from 'typeorm';
import {
  MediaAssetStatus,
  type StorageUsageBreakdown,
} from '@vewport/shared-types';
import { MediaAsset } from '../../modules/media/entities/media-asset.entity';
import { MediaContent } from '../../modules/media/entities/media-content.entity';
import { Design } from '../../modules/designs/entities/design.entity';
import { Composition } from '../../modules/compositions/entities/composition.entity';
import { Playlist } from '../../modules/playlists/entities/playlist.entity';
import { VideoWall } from '../../modules/video-walls/entities/video-wall.entity';
import { PreviewRecording } from '../../modules/preview-recordings/entities/preview-recording.entity';
import { WidgetPlugin } from '../../modules/media/entities/widget-plugin.entity';
import { MediaCleanupJob } from '../../modules/media/entities/media-cleanup-job.entity';

interface ByteAggregate {
  bytes: string | number | null;
  legacyBytes?: string | number | null;
  cleanupBytes?: string | number | null;
  unknown?: string | number;
  invalidPending?: string | number;
}

/**
 * Computes an org's true storage footprint.
 *
 * Storage is no longer just the uploaded media-library bytes — it also counts
 * the serialized byte-size of the structural documents an org authors:
 * design canvas + animation JSON, composition placements + audio track,
 * playlist defaults, video-wall zones/elements/bindings, and recorded video
 * bytes. Each category is summed independently so the UI can show what is
 * consuming the quota.
 *
 * Crucially, the structural categories use `octet_length(<jsonb>::text)`, the
 * size of the document itself. Designs/compositions reference media by id
 * (never embed bytes), so this DELIBERATELY excludes the referenced library
 * assets — those are counted exactly once under `media`, never double-charged.
 */
@Injectable()
export class StorageUsageService {
  constructor(
    @InjectRepository(MediaAsset)
    private readonly mediaRepo: Repository<MediaAsset>,
    @InjectRepository(MediaContent)
    private readonly mediaContentRepo: Repository<MediaContent>,
    @InjectRepository(Design)
    private readonly designRepo: Repository<Design>,
    @InjectRepository(Composition)
    private readonly compositionRepo: Repository<Composition>,
    @InjectRepository(Playlist)
    private readonly playlistRepo: Repository<Playlist>,
    @InjectRepository(VideoWall)
    private readonly videoWallRepo: Repository<VideoWall>,
    @InjectRepository(PreviewRecording)
    private readonly recordingRepo: Repository<PreviewRecording>,
    @InjectRepository(WidgetPlugin)
    private readonly pluginRepo: Repository<WidgetPlugin>,
    @InjectRepository(MediaCleanupJob)
    private readonly cleanupRepo: Repository<MediaCleanupJob>,
  ) {}

  /** Per-category byte breakdown for an org (the six categories sum to the total). */
  async breakdown(orgId: string, manager?: EntityManager): Promise<StorageUsageBreakdown> {
    if (manager) {
      // A supplied transaction has one PostgreSQL connection. Do not enqueue
      // concurrent queries on that client (deprecated by the pg driver).
      return { media: await this.sumMediaBytes(orgId, manager), designs: await this.sumDesignBytes(orgId, manager),
        compositions: await this.sumCompositionBytes(orgId, manager), playlists: await this.sumPlaylistBytes(orgId, manager),
        videoWalls: await this.sumVideoWallBytes(orgId, manager), recordings: await this.sumRecordingBytes(orgId, manager) };
    }
    const [media, designs, compositions, playlists, videoWalls, recordings] =
      await Promise.all([
        this.sumMediaBytes(orgId, manager),
        this.sumDesignBytes(orgId, manager),
        this.sumCompositionBytes(orgId, manager),
        this.sumPlaylistBytes(orgId, manager),
        this.sumVideoWallBytes(orgId, manager),
        this.sumRecordingBytes(orgId, manager),
      ]);
    return { media, designs, compositions, playlists, videoWalls, recordings };
  }

  /** Total used bytes for an org across every storage category. */
  async usedBytes(orgId: string, manager?: EntityManager): Promise<number> {
    const b = await this.breakdown(orgId, manager);
    return toBytes(
      b.media +
      b.designs +
      b.compositions +
      b.playlists +
      b.videoWalls +
      b.recordings
    );
  }

  // ── Per-category aggregates ────────────────────────────────────────────────
  // IMPORTANT: TypeORM does NOT rewrite `alias.property` → column inside a raw
  // `.select()` expression (only in `.where()`/`.orderBy()`), so the raw SUM /
  // octet_length expressions reference the LITERAL snake_case DB columns. The
  // `.where()` clauses keep using entity properties (TypeORM maps those).

  /**
   * Storage is billed PER BLOB (content-addressed storage, RFC §7): bytes
   * stored once are charged once, no matter how many file-entries hard-link
   * them. Ordinary blobs count when a REAL (non-sample, non-FAILED) media entry
   * references them. Widget blobs also count while staged or orphaned, before
   * ownership transfers atomically to a cleanup job. Unbacked legacy plugin
   * counters and pending widget cleanup complete the total; unknown sizes deny
   * admission until inventory or cleanup completes.
   *
   * EMBED / STREAM entries have `content_id` NULL and no bytes, so they never
   * appear here (correct — external media isn't stored in our bucket).
   */
  private async sumMediaBytes(orgId: string, manager?: EntityManager): Promise<number> {
    // Every media ownership arm shares one statement snapshot. In particular a
    // pending entry can become cleanup debt while a read is in progress; reading
    // that journal in a later statement would double-count or miss a handoff.
    const legacy = (manager?.getRepository(WidgetPlugin) ?? this.pluginRepo)
      .createQueryBuilder('p')
      .select('COALESCE(SUM(p.legacy_stored_bytes), 0)', 'bytes')
      .addSelect('COUNT(*) FILTER (WHERE p.legacy_stored_bytes IS NULL)', 'unknown')
      .where('p.organizationId = :orgId', { orgId })
      .andWhere('p.bundleContentId IS NULL');
    const cleanup = (manager?.getRepository(MediaCleanupJob) ?? this.cleanupRepo)
      .createQueryBuilder('j')
      .select('COALESCE(SUM(j.charged_bytes), 0)', 'bytes')
      .addSelect('COUNT(*) FILTER (WHERE j.charged_bytes IS NULL)', 'unknown')
      .where('j.organizationId = :orgId', { orgId });
    const row = await (manager?.getRepository(MediaContent) ?? this.mediaContentRepo)
      .createQueryBuilder('c')
      .addCommonTableExpression(legacy, 'legacy_usage')
      .addCommonTableExpression(cleanup, 'cleanup_usage')
      .select('COALESCE(SUM(c.file_size), 0) + (SELECT COALESCE(SUM(ai.reserved_bytes), 0) FROM agent_media_imports ai WHERE ai.organization_id = :orgId)' +
        ' + (SELECT COALESCE(SUM(pa.file_size), 0) FROM media_assets pa WHERE pa.organization_id = :orgId AND pa.content_id IS NULL AND pa.is_sample = false AND pa.status = :pending)', 'bytes')
      .addSelect('(SELECT bytes FROM legacy_usage)', 'legacyBytes')
      .addSelect('(SELECT bytes FROM cleanup_usage)', 'cleanupBytes')
      .addSelect('COUNT(*) FILTER (WHERE c.widget_bundle_keys IS NOT NULL AND c.widget_bundle_bytes_known = false)' +
        ' + (SELECT unknown FROM legacy_usage) + (SELECT unknown FROM cleanup_usage)', 'unknown')
      .addSelect('(SELECT COUNT(*) FROM media_assets pa WHERE pa.organization_id = :orgId AND pa.content_id IS NULL AND pa.is_sample = false AND pa.status = :pending AND pa.file_size <= 0)' +
        " + (SELECT COUNT(*) FROM media_upload_grants ug WHERE ug.organization_id = :orgId AND ug.state IN ('reserved','creating','prepared','uncertain') AND ug.staging_closed_at IS NULL AND NOT EXISTS (" +
        'SELECT 1 FROM media_cleanup_jobs gj WHERE gj.organization_id = ug.organization_id AND gj.source_id = ug.id' +
        ' AND gj.source_kind = CASE WHEN ug.state = :grantReserved THEN :grantKind ELSE :transportKind END' +
        ' AND gj.charged_bytes = CASE WHEN ug.state = :grantReserved THEN ug.expected_bytes ELSE ug.transport_reserved_bytes END' +
        " AND gj.object_keys = CASE WHEN ug.state = :grantReserved THEN CAST(:emptyKeys AS jsonb) ELSE jsonb_build_array(ug.staging_prefix || 'source', ug.staging_prefix || 'source.info', ug.staging_prefix || 'source.part') END))", 'invalidPending')
      .where('c.organization_id = :orgId', { orgId, pending: MediaAssetStatus.PENDING_UPLOAD, grantReserved: 'reserved', grantKind: 'upload-grant', transportKind: 'upload-transport', emptyKeys: '[]' })
      .andWhere(
        '(c.is_immutable = true OR c.source_sha256 IS NOT NULL OR c.widget_bundle_keys IS NOT NULL OR EXISTS (' +
          'SELECT 1 FROM media_assets ma ' +
          'WHERE ma.content_id = c.id ' +
          'AND ma.organization_id = c.organization_id ' +
          'AND ma.is_sample = false ' +
          "AND ma.status != :failed))",
        { failed: MediaAssetStatus.FAILED },
      )
      .getRawOne<ByteAggregate>();
    if (toBytes(row?.invalidPending) > 0) {
      throw new ServiceUnavailableException('Workspace storage usage is unavailable');
    }
    if (toBytes(row?.unknown) > 0) {
      throw new ServiceUnavailableException({
        code: 'WIDGET_STORAGE_INVENTORY_PENDING',
        message: 'Widget storage inventory or cleanup must finish before storage usage can be confirmed',
      });
    }
    // Preserve each arm's fail-closed validation; a negative arm must never be
    // hidden by valid positive charges, even within one coherent SQL snapshot.
    return toBytes(toBytes(row?.bytes) + toBytes(row?.legacyBytes) + toBytes(row?.cleanupBytes));
  }

  private async sumDesignBytes(orgId: string, manager?: EntityManager): Promise<number> {
    const row = await (manager?.getRepository(Design) ?? this.designRepo)
      .createQueryBuilder('d')
      .select(
        'COALESCE(SUM(' +
          'COALESCE(octet_length(d.canvas_data::text), 0) + ' +
          'COALESCE(octet_length(d.animation_data::text), 0)), 0)' +
          ' + (SELECT COALESCE(SUM(ad.stored_bytes), 0) FROM agent_design_drafts ad WHERE ad.organization_id = :orgId)' +
          ' + (SELECT COALESCE(SUM(ap.stored_bytes), 0) FROM agent_publication_plans ap WHERE ap.organization_id = :orgId)' +
          ' + (SELECT COALESCE(SUM(pd.stored_bytes), 0) FROM agent_publication_decisions pd WHERE pd.organization_id = :orgId)' +
          ' + (SELECT COALESCE(SUM(pc.stored_bytes), 0) FROM agent_publication_commits pc WHERE pc.organization_id = :orgId)',
        'bytes',
      )
      .where('d.organizationId = :orgId', { orgId })
      .andWhere('d.isSample = :sample', { sample: false })
      .getRawOne<{ bytes: string | number | null }>();
    return toBytes(row?.bytes);
  }

  private async sumCompositionBytes(orgId: string, manager?: EntityManager): Promise<number> {
    const row = await (manager?.getRepository(Composition) ?? this.compositionRepo)
      .createQueryBuilder('c')
      .select(
        'COALESCE(SUM(' +
          'COALESCE(octet_length(c.placements::text), 0) + ' +
          'COALESCE(octet_length(c.audio_track::text), 0)), 0)',
        'bytes',
      )
      .where('c.organizationId = :orgId', { orgId })
      .andWhere('c.isSample = :sample', { sample: false })
      .getRawOne<{ bytes: string | number | null }>();
    return toBytes(row?.bytes);
  }

  private async sumPlaylistBytes(orgId: string, manager?: EntityManager): Promise<number> {
    const row = await (manager?.getRepository(Playlist) ?? this.playlistRepo)
      .createQueryBuilder('p')
      .select(
        'COALESCE(SUM(COALESCE(octet_length(p.defaults::text), 0)), 0)',
        'bytes',
      )
      .where('p.organizationId = :orgId', { orgId })
      .andWhere('p.isSample = :sample', { sample: false })
      .getRawOne<{ bytes: string | number | null }>();
    return toBytes(row?.bytes);
  }

  private async sumVideoWallBytes(orgId: string, manager?: EntityManager): Promise<number> {
    const row = await (manager?.getRepository(VideoWall) ?? this.videoWallRepo)
      .createQueryBuilder('v')
      .select(
        'COALESCE(SUM(' +
          'COALESCE(octet_length(v.zones::text), 0) + ' +
          'COALESCE(octet_length(v.elements::text), 0)), 0)',
        'bytes',
      )
      .where('v.organizationId = :orgId', { orgId })
      .andWhere('v.isSample = :sample', { sample: false })
      .getRawOne<{ bytes: string | number | null }>();
    return toBytes(row?.bytes);
  }

  private async sumRecordingBytes(orgId: string, manager?: EntityManager): Promise<number> {
    const row = await (manager?.getRepository(PreviewRecording) ?? this.recordingRepo)
      .createQueryBuilder('r')
      .select('COALESCE(SUM(COALESCE(r.size_bytes, 0)), 0)', 'bytes')
      .where('r.organizationId = :orgId', { orgId })
      .getRawOne<{ bytes: string | number | null }>();
    return toBytes(row?.bytes);
  }
}

/** Invalid or unsafe aggregates must never become free storage. */
function toBytes(raw: string | number | null | undefined): number {
  if (typeof raw === 'string' && !/^\d+$/.test(raw)) {
    throw new ServiceUnavailableException('Workspace storage usage is unavailable');
  }
  const n = Number(raw ?? 0);
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new ServiceUnavailableException('Workspace storage usage is unavailable');
  }
  return n;
}
