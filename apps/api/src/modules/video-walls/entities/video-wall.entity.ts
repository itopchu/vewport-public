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
import type { DirectElement, Zone } from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';
import { User } from '../../users/entities/user.entity';

/**
 * TypeORM entity for the `video_walls` table.
 *
 * A video wall is the spatial canvas of a signage installation: an unbounded
 * logical pixel space holding zones and direct elements, stored as JSONB
 * columns — always read and written together with the row, mirroring how
 * `designs.canvas_data` is a JSONB column. Its physical panels are
 * first-class TILES (`video_wall_tiles` rows), not part of this row.
 *
 * Like {@link Design}, a video wall cascade-deletes with its owning
 * organization; the `created_by` / `last_edited_by` user FKs are
 * `SET NULL` on delete so a video wall outlives the user who authored it.
 */
@Entity('video_walls')
@Index('IDX_video_walls_org_created_at', ['organizationId', 'createdAt'])
export class VideoWall {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ length: 255 })
  name!: string;

  /**
   * Virtual-canvas width in logical px (Phase 8 camera model). Playlists
   * are placed onto regions of this canvas (zones) and physical tiles
   * crop a viewport rectangle out of it. Migration 1718500000000 adds
   * this column NOT NULL DEFAULT 1920.
   */
  @Column({ name: 'virtual_w', type: 'int', default: 1920 })
  virtualW!: number;

  /**
   * Virtual-canvas height in logical px (Phase 8 camera model). See
   * {@link virtualW}. Migration 1718500000000 adds it NOT NULL DEFAULT 1080.
   */
  @Column({ name: 'virtual_h', type: 'int', default: 1080 })
  virtualH!: number;

  /** Playlist-backed content regions — JSONB array, defaults to `[]`. */
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  zones!: Zone[];

  /** Items placed directly on the canvas — JSONB array, defaults to `[]`. */
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  elements!: DirectElement[];

  // NOTE (P7 cutover): the legacy `screen_bindings` JSONB column still exists
  // in the DB but is intentionally UNMAPPED — code no longer reads or writes
  // it. A follow-up migration drops the column one release later.

  /**
   * Low-res preview thumbnail URL (Feature 7). Null until the web client
   * captures a PNG of the wall on save and POSTs it to
   * `POST /v1/video-walls/:id/thumbnail`, which enqueues a `thumbnail-gen`
   * job that resizes to a 640px JPEG and stamps this column. Migration
   * 1718600000000 adds it additive + nullable.
   */
  @Column({ name: 'thumbnail_url', type: 'text', nullable: true })
  thumbnailUrl!: string | null;

  // Per-client ownership: see migration 1717000000000. Inside an org,
  // a video wall is private to its creator; SUPER_ADMIN bypasses the
  // filter for regulatory access. NOT NULL post-Phase-4b; legacy rows
  // were backfilled to the org owner or dropped if no membership
  // existed.
  @Column({ name: 'created_by_id', type: 'uuid' })
  createdById!: string;

  @Column({ name: 'last_edited_by_id', type: 'uuid', nullable: true })
  lastEditedById!: string | null;

  /**
   * First-run sample content (migration 1719900000000). True ⇒ seeded by
   * onboarding (the Vewport self-showcase "Welcome video wall"). Sample rows
   * are badged "Sample", EXCLUDED from storage usage (see
   * StorageUsageService.sumVideoWallBytes), and bulk-removable via "Clear
   * samples". Nothing references a wall, so it is always deleted (never
   * adopted). Default false.
   */
  @Column({ name: 'is_sample', type: 'boolean', default: false })
  isSample!: boolean;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'created_by_id' })
  createdBy!: User | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'last_edited_by_id' })
  lastEditedBy!: User | null;
}
