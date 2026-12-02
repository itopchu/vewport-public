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
import type {
  VideoWallPhysical,
  VideoWallRect,
  VideoWallTileOrientation,
  VideoWallTileStatus,
} from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';
import { VideoWall } from './video-wall.entity';

/**
 * TypeORM entity for the `video_wall_tiles` table — the video-wall "full fork".
 *
 * A tile is a first-class, viewport-only member of a video wall, structurally
 * separate from the `screens` system: it has its OWN identity, slug, aspect,
 * `viewport` slice of the wall canvas, and its OWN pairing/heartbeat columns
 * (mirroring `screens` one-for-one so wall-native pairing reuses the same token
 * + online-state logic). A tile carries no playlist — it is a pure CSS-crop
 * camera onto the wall, showing whichever wall-wide content windows its
 * viewport overlaps.
 *
 * ROLLOUT: created DORMANT (Phase 1). Nothing in the resolve / pairing / player
 * path reads this table yet; existing walls keep resolving through
 * `video_walls.screen_bindings`. The pairing/heartbeat columns are present but
 * unused until the wall-native pairing phase, so that phase needs no further
 * migration. The row cascade-deletes with its wall and its org.
 *
 * NULLABLE @Column types are ALWAYS explicit — a nullable column with an
 * inferred (Object) type bricks api boot (same gotcha as `screens`).
 */
@Entity('video_wall_tiles')
@Index('IDX_video_wall_tiles_video_wall_id', ['videoWallId'])
@Index('IDX_video_wall_tiles_org_created_at', ['organizationId', 'createdAt'])
@Index('IDX_video_wall_tiles_org_status', ['organizationId', 'status'])
export class VideoWallTile {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'video_wall_id', type: 'uuid' })
  videoWallId!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ length: 120 })
  name!: string;

  @Column({ length: 64, unique: true })
  slug!: string;

  /** Aspect-ratio numerator (the "RATIO" of add-tile, reduced). */
  @Column({ name: 'aspect_w', type: 'int', default: 16 })
  aspectW!: number;

  /** Aspect-ratio denominator. */
  @Column({ name: 'aspect_h', type: 'int', default: 9 })
  aspectH!: number;

  /** Native panel pixel width — drives auto-tiling + the camera-crop scale. */
  @Column({ name: 'resolution_w', type: 'int', default: 1920 })
  resolutionW!: number;

  /** Native panel pixel height. */
  @Column({ name: 'resolution_h', type: 'int', default: 1080 })
  resolutionH!: number;

  /** Panel orientation — stored as text (decoupled from the screens PG enum). */
  @Column({ type: 'varchar', length: 16, default: 'landscape' })
  orientation!: VideoWallTileOrientation;

  /** The slice of the wall canvas this tile renders (logical px). */
  @Column({
    type: 'jsonb',
    default: () => `'{"x":0,"y":0,"w":1920,"h":1080}'::jsonb`,
  })
  viewport!: VideoWallRect;

  /** Optional bezel/physical metadata for bezel-accurate compositing. */
  @Column({ type: 'jsonb', nullable: true })
  physical!: VideoWallPhysical | null;

  /** Stable display/order index within the wall, independent of createdAt. */
  @Column({ name: 'position_index', type: 'int', default: 0 })
  positionIndex!: number;

  /** Lifecycle — stored as text (decoupled from the screens PG enum). Dormant. */
  @Column({ type: 'varchar', length: 16, default: 'pairing' })
  status!: VideoWallTileStatus;

  /** Operator on/off switch — a disabled tile is retained but inactive. */
  @Column({ type: 'boolean', default: true })
  enabled!: boolean;

  // ---- Pairing / device identity (forward-looking, DORMANT in Phase 1) ----
  // These mirror the `screens` columns one-for-one so wall-native pairing
  // reuses the exact token-mint + online-state logic. NULL until a tile pairs.

  /**
   * Owner of the tile's claim (the user whose pairing code the device
   * consumed). Opaque — NO FK to users; the provisioning trail outlives the
   * user (mirrors `screens.created_by_user_id` / enrollment tokens). Paired
   * with `token_hash` under CK_video_wall_tiles_no_token_without_owner.
   */
  @Column({ name: 'created_by_user_id', type: 'uuid', nullable: true })
  createdByUserId!: string | null;

  /** SHA-256 (hex) of the device participation token; NULL ⇔ unpaired. */
  @Column({ name: 'token_hash', type: 'varchar', length: 128, nullable: true })
  tokenHash!: string | null;

  /** When the current token was minted; the WS gateway max-age check needs it. */
  @Column({ name: 'token_issued_at', type: 'timestamptz', nullable: true })
  tokenIssuedAt!: Date | null;

  /** Last heartbeat; drives online/offline. */
  @Column({ name: 'last_seen_at', type: 'timestamptz', nullable: true })
  lastSeenAt!: Date | null;

  @Column({ name: 'last_ip', type: 'varchar', length: 64, nullable: true })
  lastIp!: string | null;

  @Column({ name: 'user_agent', type: 'text', nullable: true })
  userAgent!: string | null;

  /**
   * Provenance stamp set ONLY by the Phase-6 screenBindings→tiles backfill, so
   * its `down` can delete exactly the rows it created and re-runs skip
   * already-migrated bindings. NULL for natively-created tiles. NO FK — the
   * source screen may later be deleted; this is a stamp, not a live link.
   */
  @Column({ name: 'migrated_from_screen_id', type: 'uuid', nullable: true })
  migratedFromScreenId!: string | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;

  @ManyToOne(() => VideoWall, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'video_wall_id' })
  videoWall!: VideoWall;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;
}
