import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  PreviewRecordingSource,
  PreviewRecordingStatus,
  PreviewRecordingTranscodeStatus,
} from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';

/**
 * Session 7.3 Track A — server-side library row for a single live-preview
 * recording. The `<canvas>.captureStream()` MediaRecorder blob authored
 * by the designer (Session 7.2) lands in S3 at `storage_key`; this row
 * tracks its lifecycle + metadata.
 *
 * Tenant isolation: every read/write must be scoped by `organizationId`.
 * The matching FK has `ON DELETE CASCADE` so wiping an org cleans up
 * its recordings rows (S3 objects need a separate sweep — see Track C).
 *
 * `designerUserId` deliberately has NO foreign key to `users`. A
 * recording's history must outlive the user who captured it (so an
 * admin can still see "who recorded this" in the UI even after that
 * user leaves the org). The service treats the column as opaque for
 * presentation — there's no DB-level RI to maintain.
 */
@Entity('live_preview_recordings')
@Index('idx_recordings_org_started', ['organizationId', 'startedAt'])
@Index('idx_recordings_screen_id', ['screenId'])
export class PreviewRecording {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'designer_user_id', type: 'uuid' })
  designerUserId!: string;

  @Column({ length: 200 })
  name!: string;

  /**
   * Postgres `uuid[]` of the screens the designer was previewing to when
   * the recording started. Defaults to the empty array so a designer can
   * record an offline canvas (no screens connected) without breaking the
   * NOT NULL constraint.
   */
  @Column({
    name: 'target_screen_ids',
    type: 'uuid',
    array: true,
    default: () => "'{}'::uuid[]",
  })
  targetScreenIds!: string[];

  @Column({ name: 'started_at', type: 'timestamptz' })
  startedAt!: Date;

  @Column({ name: 'ended_at', type: 'timestamptz', nullable: true })
  endedAt!: Date | null;

  @Column({ name: 'duration_ms', type: 'int', nullable: true })
  durationMs!: number | null;

  /**
   * Authoritative byte count reported by the browser at finalize. Stored
   * as `bigint` because a single 4K@60 webm can blow past 2 GB on long
   * captures; the transformer converts to a JS number on read because
   * the column never realistically exceeds `Number.MAX_SAFE_INTEGER`.
   */
  @Column({
    name: 'size_bytes',
    type: 'bigint',
    nullable: true,
    transformer: {
      to: (v: number | null): number | null => v,
      from: (v: string | number | null): number | null =>
        v === null || v === undefined ? null : typeof v === 'string' ? Number(v) : v,
    },
  })
  sizeBytes!: number | null;

  @Column({ name: 'mime_type', type: 'varchar', length: 64, nullable: true })
  mimeType!: string | null;

  @Column({ name: 'storage_key', type: 'varchar', length: 500, nullable: true })
  storageKey!: string | null;

  /**
   * Screen-capture (SA-16 / ST-11) — what PRODUCED this row.
   * `'designer_preview'` (the default) for the legacy designer self-record
   * path; `'screen_capture'` for a server-side headless render of a
   * deployed screen. Every pre-existing row backfills to the default via
   * the migration's column DEFAULT, so the designer path is unchanged.
   *
   * `varchar` (not enum) for the same forward-compat reason `status` uses
   * varchar — adding a source in a future migration avoids an
   * `ALTER TYPE … ADD VALUE`.
   */
  @Column({
    name: 'source',
    type: 'varchar',
    length: 32,
    default: 'designer_preview',
  })
  source!: PreviewRecordingSource;

  /**
   * Screen-capture — the recorded screen's id, or NULL for a
   * `designer_preview` row. No DB-level FK (soft reference): a recording's
   * history must outlive the screen it captured, mirroring the no-FK
   * `designerUserId` decision. Indexed so "recordings for this screen"
   * lookups stay cheap.
   *
   * Explicit `type: 'uuid'` is required — TypeORM reflection reads
   * `string | null` as `Object`, which Postgres rejects. The supporting
   * index `idx_recordings_screen_id` is created by the migration (the
   * class-level `@Index` decorator below mirrors it for schema-sync).
   */
  @Column({ name: 'screen_id', type: 'uuid', nullable: true })
  screenId!: string | null;

  /**
   * Session 8.0 Track A — bucket-relative key of the JPEG thumbnail the
   * post-finalize worker extracts from the first I-frame of the webm.
   * NULL until the thumbnail job has succeeded; thumbnail extraction is
   * best-effort, so the row remains usable (and playable) before this
   * column is populated.
   *
   * Explicit `type: 'varchar'` mirrors the 7.3 fix on `mimeType` and
   * `storageKey` — TypeORM's reflection metadata reads `string | null`
   * as `Object`, which Postgres rejects, so the type must be stated.
   */
  @Column({ name: 'thumbnail_storage_key', type: 'varchar', length: 500, nullable: true })
  thumbnailStorageKey!: string | null;

  /**
   * Session 8.1 Track A — bucket-relative key of the HLS master.m3u8
   * authored by the post-finalize transcode worker. NULL until the
   * ladder has been authored. Consumers MUST gate on `transcodeStatus
   * === 'succeeded'` rather than truthiness — a failed run can leave
   * partial uploads behind whose master key would 404 if served.
   *
   * Explicit `type: 'varchar'` mirrors the 7.3 fix on `storageKey`
   * and the 8.0 fix on `thumbnailStorageKey` — TypeORM reflection
   * reads `string | null` as `Object`, which Postgres rejects.
   */
  @Column({ name: 'hls_manifest_key', type: 'varchar', length: 500, nullable: true })
  hlsManifestKey!: string | null;

  /**
   * Session 8.1 Track A — lifecycle of the HLS transcode pipeline.
   * Decoupled from `status`: the recording is viewable (raw webm) the
   * moment it goes `'ready'`, while transcode progresses asynchronously.
   *
   * NULL means the transcode was never enqueued (pre-Track-A row, or a
   * rare race where finalize succeeded but the producer-side enqueue
   * threw). The api treats `null` the same as `'failed'` when
   * resolving `/manifest.m3u8`.
   *
   * `varchar(32)` (not enum) for the same forward-compat reason
   * `status` uses varchar — adding a new state in a future migration
   * would otherwise need an `ALTER TYPE … ADD VALUE`.
   */
  @Column({ name: 'transcode_status', type: 'varchar', length: 32, nullable: true })
  transcodeStatus!: PreviewRecordingTranscodeStatus | null;

  /**
   * Lifecycle state. The DB enforces the value set via a CHECK constraint
   * (see migration). We deliberately use a varchar-with-CHECK over an enum
   * so adding a new state in a future migration does not require a full
   * `ALTER TYPE … ADD VALUE` (which is forward-only in Postgres).
   */
  /**
   * Session 8.1 Track B — widened from `varchar(16)` to `varchar(32)` to
   * fit `'pending_upload'` (14 chars) plus future room for any longer
   * lifecycle states. Migration `1715830000000-AddRecordingStatusColumn`
   * widens the column AND replaces the CHECK constraint to allow the
   * full union (`'pending' | 'uploading' | 'pending_upload' |
   * 'processing' | 'ready' | 'failed'`).
   */
  @Column({
    type: 'varchar',
    length: 32,
    default: 'pending',
  })
  status!: PreviewRecordingStatus;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;
}
