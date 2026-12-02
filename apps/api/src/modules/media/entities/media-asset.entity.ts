import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import {
  MediaAssetStatus,
  MediaType,
  type EmbedProvider,
  type GlobalFontSource,
  type ImportSource,
  type MediaRendition,
  type OptimizedImageVariants,
  type StreamProtocol,
  type TranscodeStatus,
} from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';
import { User } from '../../users/entities/user.entity';
import { MediaContent } from './media-content.entity';
import { MediaFolder } from './media-folder.entity';

@Entity('media_assets')
@Index('IDX_media_assets_org_created_at', ['organizationId', 'createdAt'])
@Index('IDX_media_assets_org_type', ['organizationId', 'mediaType'])
@Index('IDX_media_assets_org_status', ['organizationId', 'status'])
// NOTE: the old `UQ_media_assets_org_checksum (organizationId, checksumSha256)`
// dedupe constraint MOVED to `media_contents` (the content blob) as part of the
// media-folders + content-addressed-storage RFC — one row is no longer both the
// named file AND the content pointer. The file-entry's uniqueness is now
// `(organizationId, COALESCE(folderId, sentinel), fileName)`, created as an
// EXPRESSION index by the migration (TypeORM decorators can't express the
// COALESCE that makes root-folder names unique despite NULL folderId).
//
// P1 — re-import upsert key. (org, NULL, NULL) rows stay distinct (Postgres
// treats NULLs as unequal), so non-imported assets never collide; a repeat
// Canva/office import of the same source overwrites in place.
@Index('UQ_media_assets_org_import', ['organizationId', 'importSource', 'importRef'], {
  unique: true,
})
@Index('IDX_media_assets_content_id', ['contentId'])
@Index('IDX_media_assets_org_folder', ['organizationId', 'folderId'])
export class MediaAsset {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'file_name', length: 512 })
  fileName!: string;

  @Column({ name: 'original_name', length: 512 })
  originalName!: string;

  @Column({
    name: 'media_type',
    type: 'enum',
    enum: MediaType,
  })
  mediaType!: MediaType;

  @Column({ name: 'mime_type', length: 128 })
  mimeType!: string;

  @Column({ name: 'file_size', type: 'bigint', transformer: {
    to: (v: number) => v,
    from: (v: string | number) => (typeof v === 'string' ? Number(v) : v),
  } })
  fileSize!: number;

  @Column({ type: 'int', nullable: true })
  width!: number | null;

  @Column({ type: 'int', nullable: true })
  height!: number | null;

  @Column({ type: 'float', nullable: true })
  duration!: number | null;

  @Column({ type: 'text' })
  url!: string;

  @Column({ name: 'thumbnail_url', type: 'text', nullable: true })
  thumbnailUrl!: string | null;

  // NULL for EMBED assets — they have no bucket object. See migration
  // 1718800000000 (MediaEmbedSupport), which drops the NOT NULL constraint.
  @Column({ name: 'storage_key', type: 'text', nullable: true })
  storageKey!: string | null;

  // NULL for EMBED assets — there are no bytes to hash. The (org, checksum)
  // uniqueness constraint treats NULLs as distinct in Postgres, so multiple
  // embed rows coexist without colliding.
  @Column({ name: 'checksum_sha256', type: 'varchar', length: 64, nullable: true })
  checksumSha256!: string | null;

  // ── External embed support (migration 1718800000000) ──
  // Populated only on EMBED assets: the operator-supplied external URL
  // (YouTube / Vimeo / webpage) and the detected provider. NULL on every
  // uploaded (bucket-backed) row.
  @Column({ name: 'external_url', type: 'varchar', length: 2048, nullable: true })
  externalUrl!: string | null;

  @Column({ name: 'embed_provider', type: 'varchar', length: 16, nullable: true })
  embedProvider!: EmbedProvider | null;

  // ── External stream support (migration 1719100000000) ──
  // Populated only on STREAM assets: the transport protocol (`hls` / `file`
  // in v1). NULL on every non-stream row. The authenticated connection (if
  // any) is a separate `stream_connections` row — its secret is never stored
  // on this entity.
  @Column({ name: 'stream_protocol', type: 'varchar', length: 16, nullable: true })
  streamProtocol!: StreamProtocol | null;

  @Column({ type: 'text', array: true, default: () => "'{}'::text[]" })
  tags!: string[];

  @Column({
    type: 'enum',
    enum: MediaAssetStatus,
    default: MediaAssetStatus.PROCESSING,
  })
  status!: MediaAssetStatus;

  // Per-client ownership: see migration 1716800000000. Inside an org,
  // a media asset is private to its uploader; SUPER_ADMIN bypasses the
  // filter for regulatory access. The column is NOT NULL post-Phase-4;
  // legacy rows were backfilled to the org owner or dropped if no
  // membership existed.
  @Column({ name: 'uploaded_by_user_id', type: 'uuid' })
  uploadedByUserId!: string;

  // ── Track A (Session 6.3) — HLS bitrate ladder ──
  // Populated by MediaProcessor after FFmpeg authors the ladder. Non-video /
  // skipped sources stay at the defaults (`[]`, `null`, `'skipped'`).
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  renditions!: MediaRendition[];

  @Column({ name: 'hls_manifest_key', type: 'varchar', length: 512, nullable: true })
  hlsManifestKey!: string | null;

  @Column({ name: 'transcode_status', type: 'varchar', length: 16, default: 'pending' })
  transcodeStatus!: TranscodeStatus;

  // ── Track B (Session 6.7) — server-side image optimizer ──
  // Sparse manifest of `webp` + `avif` variants the media worker authored
  // at fixed target widths (480/768/1280/1920). NULL until the optimizer
  // runs, on non-image rows, or on sources < 480 px wide. The renderer
  // emits a `<picture>` with these when present and falls back to the
  // single `url` (`<img>`) when absent — both paths must keep working.
  @Column({ name: 'optimized_variants', type: 'jsonb', nullable: true })
  optimizedVariants!: OptimizedImageVariants | null;

  // ── P1 content-source bridges (migration 1720500000000) ──
  // EMBED-only iframe-reload cadence (seconds); NULL ⇒ no reload.
  @Column({ name: 'embed_refresh_seconds', type: 'int', nullable: true })
  embedRefreshSeconds!: number | null;

  // Import provenance: 'canva' | 'office' (NULL for normal uploads/embeds).
  @Column({ name: 'import_source', type: 'varchar', length: 32, nullable: true })
  importSource!: ImportSource | null;

  // Source-side id: a Canva design id, or `<sourceMediaId>:<pageIndex>`.
  // Indexed with org for re-import upsert (UQ_media_assets_org_import).
  @Column({ name: 'import_ref', type: 'varchar', length: 255, nullable: true })
  importRef!: string | null;

  // For a `.pptx`/`.pdf` source DOCUMENT: the generated per-page Playlist id.
  @Column({ name: 'derived_playlist_id', type: 'uuid', nullable: true })
  derivedPlaylistId!: string | null;

  // ── Org brand fonts (ADR 179, migration 1724200000000) ──
  // The operator-chosen CSS/display family name for a FONT-type upload. This is
  // what a text element persists as its `fontFamily` (plus a fallback stack) and
  // what the player/designer register the FontFace under (see the OrgFont
  // contract). NULL on every non-font row.
  @Column({ name: 'font_family', type: 'varchar', length: 256, nullable: true })
  fontFamily!: string | null;

  // ── Media folders + content-addressed storage (RFC §5.2) ──
  // The folder this file-entry lives in; NULL ⇒ the org root. FK →
  // media_folders ON DELETE SET NULL (a deleted folder orphans its files to
  // root, never cascade-deletes content). The `(org, COALESCE(folderId,…),
  // fileName)` uniqueness is the migration's expression index.
  @Column({ name: 'folder_id', type: 'uuid', nullable: true })
  folderId!: string | null;

  // The content blob this file-entry soft-links to. NULL for EMBED/STREAM
  // entries (no bytes). Many entries may share one blob — the content-dedup
  // soft-link. FK → media_contents ON DELETE RESTRICT (a blob can't be deleted
  // out from under a live reference; the GC sweep removes orphan blobs only).
  // The byte-derived fields above (url/storageKey/thumbnailUrl/width/height/
  // duration/renditions/hlsManifestKey/optimizedVariants/transcodeStatus) are
  // a SYNCED denormalized copy of the linked blob, kept current on link and on
  // processing completion so the signer/player/DTO read path is unchanged.
  @Column({ name: 'content_id', type: 'uuid', nullable: true })
  contentId!: string | null;

  /**
   * First-run sample content (migration 1719900000000). True ⇒ seeded by
   * onboarding (the Vewport self-showcase media library: brand images + the
   * demo video embed). Sample rows are badged "Sample", EXCLUDED from storage
   * usage (see StorageUsageService.sumMediaBytes), and bulk-removable via
   * "Clear samples" (adopt-on-reference: a sample asset woven into REAL content
   * is promoted to real instead of deleted). Default false.
   */
  @Column({ name: 'is_sample', type: 'boolean', default: false })
  isSample!: boolean;

  /**
   * Global operator font (migration 1724600000000, ADR 185). A platform
   * SUPER_ADMIN can PROMOTE an org's uploaded FONT to global; while set, the
   * font is delivered to EVERY org's designer picker and player config through
   * `FontsService.listOrgFonts`'s deliberate cross-tenant OR-union (the sole
   * such read — SECURITY.md I-37), like a curated Google family but a
   * self-hosted binary. The row KEEPS its source `organization_id` for
   * provenance (unlike system templates, whose org is NULL — `media_assets.
   * organization_id` is NOT NULL). Writing this flag is admin-only
   * (`/admin/fonts/*`); an org endpoint never sets it and cannot delete a
   * row where it is true. Default false.
   *
   * ADR 186 moved WHERE such a row lives. A promoted font is now a COPY owned by
   * the reserved platform org ({@link PLATFORM_ORG_ID}) — its own blob, its own
   * entry — because `organization_id` is ON DELETE CASCADE and a global font
   * parked in a customer org died fleet-wide the moment that customer deleted
   * their account. The copy carries {@link globalFontSource}; the source org's
   * own row stays a plain, freely deletable org font. A row that is `is_global`
   * but NOT platform-owned is a pre-ADR-186 LEGACY promotion: still delivered,
   * still carrying the old cascade exposure, and healed by re-promoting it.
   */
  @Column({ name: 'is_global', type: 'boolean', default: false })
  isGlobal!: boolean;

  /**
   * Promotion provenance on a platform-owned global-font copy (migration
   * 1724700000000, ADR 186): which asset, in which org (by id AND snapshotted
   * name), was promoted, and when. NULL on every other row — including a legacy
   * in-place global. A deliberate snapshot, not FK columns: the source org may
   * be deleted, and an FK would erase the provenance exactly then. Also the
   * promote idempotency key (`global_font_source->>'assetId'`).
   */
  @Column({ name: 'global_font_source', type: 'jsonb', nullable: true })
  globalFontSource!: GlobalFontSource | null;

  /**
   * Platform-moderation takedown (migration 1721100000000). Stamped by a
   * SUPER_ADMIN; while set the asset is preserved but skipped by player
   * content resolution and refused by publish/assign paths. The owning
   * operator sees "Disabled by Vewport: <reason>". NULL ⇒ not moderated.
   */
  @Column({ name: 'disabled_at', type: 'timestamptz', nullable: true })
  disabledAt!: Date | null;

  /** Operator-facing reason recorded with the takedown. */
  @Column({ name: 'disabled_reason', type: 'text', nullable: true })
  disabledReason!: string | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'uploaded_by_user_id' })
  uploadedBy!: User | null;

  // ON DELETE SET NULL — a deleted folder orphans its files to root.
  @ManyToOne(() => MediaFolder, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'folder_id' })
  folder!: MediaFolder | null;

  // ON DELETE RESTRICT — the GC sweep only deletes a blob with zero references.
  @ManyToOne(() => MediaContent, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'content_id' })
  content!: MediaContent | null;
}
