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
  AlertContentKind,
  AlertScope,
  AlertSeverity,
  AlertSource,
  AlertStatus,
} from '@vewport/shared-types';
import type { DesignData } from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';

/**
 * TypeORM entity for the `alert_broadcasts` table (P2 — Emergency Alert).
 *
 * One row per org-level broadcast. The content is BAKED here at fire time —
 * either a full `DesignData` (a chosen alert template's canvas, or a full-bleed
 * layout synthesized from a raw message) in {@link contentDesign}, or a public
 * takeover URL in {@link contentUrl} — so editing / deleting the source
 * template later never mutates a live alert.
 *
 * The affected screens carry a `screens.emergency_override_alert_id` FK back to
 * this row (`ON DELETE SET NULL`); the resolver loads this row when a screen's
 * pointer is set and returns the baked content as a `design` / `livestream`
 * ScreenContentPayload. Clearing the alert just nulls those pointers — the
 * override sits OUTSIDE the content mutex, so the resolver naturally restores
 * each screen's prior content.
 *
 * String-typed CHECK constraints (no Postgres ENUMs, Decision #81) live on the
 * migration; the enum types here are app-layer.
 */
@Entity('alert_broadcasts')
@Index('IDX_alert_broadcasts_org_status', ['organizationId', 'status'])
@Index('IDX_alert_broadcasts_org_created_at', ['organizationId', 'createdAt'])
export class AlertBroadcast {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'varchar', length: 16 })
  scope!: AlertScope;

  @Column({ type: 'varchar', length: 16, default: AlertStatus.ACTIVE })
  status!: AlertStatus;

  @Column({ type: 'varchar', length: 16, default: AlertSource.MANUAL })
  source!: AlertSource;

  @Column({ name: 'content_kind', type: 'varchar', length: 16 })
  contentKind!: AlertContentKind;

  /**
   * Baked full `DesignData` for a `design` alert (template canvas or synthesized
   * message layout). NULL for a `url` alert. Never serialized to dashboard
   * clients — delivered to players via the normal `content:updated` resolution.
   *
   * MUST keep an explicit type on the nullable @Column.
   */
  @Column({ name: 'content_design', type: 'jsonb', nullable: true })
  contentDesign!: DesignData | null;

  /** Public takeover URL for a `url` alert; NULL for a `design` alert. */
  @Column({
    name: 'content_url',
    type: 'varchar',
    length: 2048,
    nullable: true,
  })
  contentUrl!: string | null;

  /**
   * Emergency media takeover video URL for a `media` alert — a public HLS
   * (`.m3u8`) or progressive (`.mp4`) source. NULL for `design` / `url` alerts.
   * SSRF-guarded at bake time. Delivered to players as a `livestream` payload
   * (carrying {@link contentWithSound}); never serialized to dashboard clients.
   *
   * MUST keep an explicit type on the nullable @Column.
   */
  @Column({ name: 'content_media_url', type: 'text', nullable: true })
  contentMediaUrl!: string | null;

  /**
   * Whether the `media` alert requests SOUND. Defaults false (silent), matching
   * normal signage. Only the direct `<video>`/HLS path honours it; the player
   * applies a muted fallback if the browser still blocks unmuted autoplay.
   */
  @Column({ name: 'content_with_sound', type: 'boolean', default: false })
  contentWithSound!: boolean;

  /** Display label for the dashboard chrome (template name / "Custom message" / host). */
  @Column({ name: 'content_label', type: 'varchar', length: 255 })
  contentLabel!: string;

  /** Severity that styled a raw-message alert; NULL for template / URL alerts. */
  @Column({ type: 'varchar', length: 16, nullable: true })
  severity!: AlertSeverity | null;

  /** Raw message text for a message alert (echoed to the banner + history); else NULL. */
  @Column({ type: 'text', nullable: true })
  message!: string | null;

  /** Provenance: the template a `design` alert was baked from. NULL for message / URL. */
  @Column({ name: 'source_template_id', type: 'uuid', nullable: true })
  sourceTemplateId!: string | null;

  /** Requested group ids (scope=GROUPS) — a fire-time snapshot for the history. */
  @Column({ name: 'target_group_ids', type: 'jsonb', nullable: true })
  targetGroupIds!: string[] | null;

  /** Requested screen ids (scope=SCREENS) — a fire-time snapshot for the history. */
  @Column({ name: 'target_screen_ids', type: 'jsonb', nullable: true })
  targetScreenIds!: string[] | null;

  /** Number of screens taken over at fire time. */
  @Column({ name: 'screen_count', type: 'int', default: 0 })
  screenCount!: number;

  @Column({ name: 'duration_sec', type: 'int' })
  durationSec!: number;

  @Column({ name: 'auto_restore', type: 'boolean', default: true })
  autoRestore!: boolean;

  /**
   * BullMQ job id of the delayed auto-restore job, so a manual early clear can
   * cancel it (`queue.remove(jobId)`). NULL when autoRestore is off.
   */
  @Column({ name: 'expiry_job_id', type: 'varchar', length: 128, nullable: true })
  expiryJobId!: string | null;

  @Column({ name: 'started_at', type: 'timestamptz', default: () => 'now()' })
  startedAt!: Date;

  /** When the auto-restore fires / fired; NULL when autoRestore is off. */
  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt!: Date | null;

  @Column({ name: 'cleared_at', type: 'timestamptz', nullable: true })
  clearedAt!: Date | null;

  @Column({ name: 'created_by_user_id', type: 'uuid', nullable: true })
  createdByUserId!: string | null;

  /** Best-effort operator display name (or "CAP feed" for an auto-fired alert). */
  @Column({ name: 'created_by_label', type: 'varchar', length: 255, nullable: true })
  createdByLabel!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;
}
