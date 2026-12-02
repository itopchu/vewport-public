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
import type { ScreenCapabilities } from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';

/**
 * Lifecycle of a kiosk device — stored as text (decoupled from the screens PG
 * enum, exactly like `video_wall_tiles.status`). API-local for the dormant
 * Phase 1; graduates to `@vewport/shared-types` in the phase that exposes the
 * device API contract (Rule 3 applies at the boundary — this type crosses none
 * yet).
 */
export type KioskDeviceStatus = 'pairing' | 'online' | 'offline';

/** Panel orientation — stored as text (decoupled from the screens PG enum). */
export type KioskDeviceOrientation = 'landscape' | 'portrait';

/**
 * TypeORM entity for the `kiosk_devices` table — the kiosk "full fork".
 *
 * A kiosk device is a first-class, SITE-SCOPED interactive terminal,
 * structurally separate from the `screens` system (owner decision, mirroring
 * the video-wall tile fork): it has its OWN identity, slug, capabilities,
 * kiosk-app binding, and its OWN pairing/heartbeat columns (mirroring
 * `screens` / `video_wall_tiles` one-for-one so kiosk-native pairing reuses
 * the same token-mint + online-state logic). Today a kiosk is still a
 * `screens` row (`device_kind = 'kiosk'`, migrations 1722000000000 /
 * 1722200000000); this table replaces that in later phases.
 *
 * ROLLOUT: created DORMANT (Phase 1). Nothing in the pairing / gateway /
 * player / quota path reads this table yet; existing kiosks keep running as
 * `screens` rows. The pairing/heartbeat columns are present but unused until
 * the kiosk-native pairing phase, so that phase needs no further migration.
 * Quota (shared paired-display pool) is Phase 3. The row cascade-deletes with
 * its site and its org.
 *
 * The `site_id` and `current_kiosk_app_id` FKs are enforced at the DB level by
 * migration 1722900000000 (site → CASCADE, kiosk app → SET NULL, both
 * mirroring the existing kiosk tables / `screens.current_kiosk_app_id`). The
 * JS-side relations are intentionally omitted, mirroring how `KioskAppEntity`
 * carries `siteId` and `Screen` carries `currentKioskAppId` as bare columns.
 *
 * NULLABLE @Column types are ALWAYS explicit — a nullable column with an
 * inferred (Object) type bricks api boot (same gotcha as `screens`).
 */
@Entity('kiosk_devices')
@Index('IDX_kiosk_devices_org_created_at', ['organizationId', 'createdAt'])
@Index('IDX_kiosk_devices_org_status', ['organizationId', 'status'])
@Index('IDX_kiosk_devices_org_site', ['organizationId', 'siteId'])
export class KioskDeviceEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  /** The site (location) this kiosk device belongs to. Second-level tenant scope. */
  @Column({ name: 'site_id', type: 'uuid' })
  siteId!: string;

  @Column({ length: 120 })
  name!: string;

  @Column({ length: 64, unique: true })
  slug!: string;

  /** Panel orientation — stored as text (decoupled from the screens PG enum). */
  @Column({ type: 'varchar', length: 16, default: 'landscape' })
  orientation!: KioskDeviceOrientation;

  /** Native panel pixel width (mirrors `screens.resolution_w`). */
  @Column({ name: 'resolution_w', type: 'int', default: 1920 })
  resolutionW!: number;

  /** Native panel pixel height (mirrors `screens.resolution_h`). */
  @Column({ name: 'resolution_h', type: 'int', default: 1080 })
  resolutionH!: number;

  /**
   * Operator-declared hardware capabilities (touch / printer / paymentTerminal
   * / scanner / nfc / cashDrawer). Same jsonb shape as `Screen.capabilities`;
   * absent keys read as `false`.
   */
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  capabilities!: ScreenCapabilities;

  /**
   * The Kiosk App this device runs as its interactive surface, or null. FK to
   * `kiosk_apps(id)` ON DELETE SET NULL (migration 1722900000000) — deleting
   * the app simply drops the binding, mirroring `screens.current_kiosk_app_id`.
   */
  @Column({ name: 'current_kiosk_app_id', type: 'uuid', nullable: true })
  currentKioskAppId!: string | null;

  /** Lifecycle — stored as text (decoupled from the screens PG enum). Dormant. */
  @Column({ type: 'varchar', length: 16, default: 'pairing' })
  status!: KioskDeviceStatus;

  /** Operator on/off switch — a disabled device is retained but inactive. */
  @Column({ type: 'boolean', default: true })
  enabled!: boolean;

  // ---- Pairing / device identity (forward-looking, DORMANT in Phase 1) ----
  // These mirror the `screens` / `video_wall_tiles` columns one-for-one so
  // kiosk-native pairing reuses the exact token-mint + online-state logic.
  // NULL until a device pairs.

  /**
   * Owner of the device's claim (the user whose pairing code the device
   * consumed). Opaque — NO FK to users; the provisioning trail outlives the
   * user (mirrors `screens.created_by_user_id`). Paired with `token_hash`
   * under CK_kiosk_devices_no_token_without_owner.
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
   * Provenance stamp set ONLY by the eventual kiosk-screens→devices backfill,
   * so its `down` can delete exactly the rows it created and re-runs skip
   * already-migrated screens. NULL for natively-created devices. NO FK — the
   * source screen may later be deleted; this is a stamp, not a live link.
   * (Exactly mirrors `video_wall_tiles.migrated_from_screen_id`.)
   */
  @Column({ name: 'migrated_from_screen_id', type: 'uuid', nullable: true })
  migratedFromScreenId!: string | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;
}
