import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import type {
  MediaContentStatus,
  MediaRendition,
  OptimizedImageVariants,
  TranscodeStatus,
} from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';

/**
 * Content-addressed storage blob — the "inode" half of the three-layer media
 * model (RFC: media-folders-content-addressed-storage §5.3). The bytes for a
 * given content are stored ONCE per `(organizationId, checksumSha256)`; many
 * file-entries ({@link MediaAsset}) soft-link to a single blob via
 * `media_assets.content_id`.
 *
 * This row OWNS every byte-derived artifact: the single stored object
 * (`storageKey`), its mime/size/dimensions, the generated thumbnail, the HLS
 * bitrate ladder, and the optimized webp/avif variants. The file-entry keeps a
 * SYNCED denormalized copy of these fields so the hot read path (URL signer /
 * player payload signer / media-response DTO) reads the same columns it always
 * did — the blob is the canonical store, the entry columns are a written-through
 * cache. See RFC R4.
 *
 * The `UQ(organizationId, checksumSha256)` dedupe constraint that used to live
 * on `media_assets` moves HERE (it was `UQ_media_assets_org_checksum`).
 *
 * Reclamation: when no `media_assets` row references a blob and the blob is
 * older than the GC grace TTL, `BlobGcSweepService` deletes the object (+
 * thumbnail/HLS/variants) and the row (RFC §6.4).
 */
@Entity('media_contents')
@Unique('UQ_media_contents_org_checksum', ['organizationId', 'checksumSha256'])
@Unique('UQ_media_contents_id_org', ['id', 'organizationId'])
@Index('IDX_media_contents_org_created_at', ['organizationId', 'createdAt'])
@Check('CK_media_contents_source_digest', "source_sha256 IS NULL OR (source_sha256 ~ '^[a-f0-9]{64}$' AND file_size > 0 AND widget_bundle_keys IS NULL AND storage_key LIKE 'protected/' || organization_id::text || '/%')")
@Check('CK_media_contents_immutable', "(is_immutable = false AND immutable_sha256 IS NULL) OR (is_immutable = true AND immutable_sha256 IS NOT NULL AND immutable_sha256 ~ '^[a-f0-9]{64}$' AND mime_type = 'image/png' AND width IS NOT NULL AND width > 0 AND height IS NOT NULL AND height > 0 AND file_size > 0 AND widget_bundle_keys IS NULL)")
export class MediaContent {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'checksum_sha256', type: 'varchar', length: 64 })
  checksumSha256!: string;

  /** Exact private source bytes; internal dedup identity is separate from legacy writable blobs. */
  @Column({ name: 'source_sha256', type: 'varchar', length: 64, nullable: true })
  sourceSha256!: string | null;

  /** A canonical raster import owns fixed raw bytes; no worker may rewrite them. */
  @Column({ name: 'is_immutable', type: 'boolean', default: false })
  isImmutable!: boolean;

  @Column({ name: 'immutable_sha256', type: 'varchar', length: 64, nullable: true })
  immutableSha256!: string | null;

  @Column({ name: 'storage_key', type: 'text' })
  storageKey!: string;

  @Column({ name: 'mime_type', length: 128 })
  mimeType!: string;

  @Column({
    name: 'file_size',
    type: 'bigint',
    transformer: {
      to: (v: number): number => v,
      from: (v: string | number): number =>
        typeof v === 'string' ? Number(v) : v,
    },
  })
  fileSize!: number;

  /** Raw ZIP and every expanded asset owned by a widget bundle; null for ordinary media. */
  @Column({ name: 'widget_bundle_keys', type: 'jsonb', nullable: true })
  widgetBundleKeys!: string[] | null;

  @Column({ name: 'widget_bundle_entry_key', type: 'text', nullable: true })
  widgetBundleEntryKey!: string | null;

  /** Legacy bundles must be inventoried before storage admission can trust their size. */
  @Column({ name: 'widget_bundle_bytes_known', type: 'boolean', default: true })
  widgetBundleBytesKnown!: boolean;

  @Column({ type: 'int', nullable: true })
  width!: number | null;

  @Column({ type: 'int', nullable: true })
  height!: number | null;

  @Column({ type: 'float', nullable: true })
  duration!: number | null;

  @Column({ name: 'thumbnail_url', type: 'text', nullable: true })
  thumbnailUrl!: string | null;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  renditions!: MediaRendition[];

  @Column({ name: 'hls_manifest_key', type: 'varchar', length: 512, nullable: true })
  hlsManifestKey!: string | null;

  @Column({ name: 'transcode_status', type: 'varchar', length: 16, default: 'pending' })
  transcodeStatus!: TranscodeStatus;

  @Column({ name: 'optimized_variants', type: 'jsonb', nullable: true })
  optimizedVariants!: OptimizedImageVariants | null;

  // 'processing' until the media worker authors the derived artifacts; then
  // 'ready' (or 'failed'). Distinct from the entry's MediaAssetStatus, which
  // also carries the EMBED/STREAM 'ready' and the pre-blob 'pending_upload'.
  @Column({ type: 'varchar', length: 16, default: 'processing' })
  status!: MediaContentStatus;

  // GC grace clock (finding #5). Set to `now()` on blob create AND refreshed in
  // every dedup-reuse branch (a finalized/new file-entry re-referencing the
  // blob). `BlobGcSweepService` judges the grace window from THIS column, not
  // `createdAt`, so a long-lived blob that keeps gaining references is never
  // reaped inside the window. Defaults to `now()` so a blob inserted without an
  // explicit value (and every backfilled row) carries a sane clock.
  @Column({
    name: 'last_referenced_at',
    type: 'timestamptz',
    default: () => 'now()',
  })
  lastReferencedAt!: Date;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;
}
