import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type {
  PlatformAuditAction,
  PlatformAuditMetadata,
  PlatformAuditTargetType,
} from '@vewport/shared-types';

/**
 * Platform-level (SUPER_ADMIN) audit-log row (`platform_audit_log` table).
 *
 * Records the privileged owner-console actions a platform SUPER_ADMIN
 * performs — granting/revoking super-admin, editing plan limits, changing
 * the retention window — so there is an accountable trail of who did
 * what, with the before/after of any setting they touched, and from where.
 *
 * WHY THIS TABLE IS NOT ORG-SCOPED (the one legitimate exception):
 *  The org-scoped `audit_log` table hard-requires a NOT-NULL
 *  `organization_id` with a cascade FK to `organizations`. But the
 *  actions recorded here are *platform-wide*: granting SUPER_ADMIN, or
 *  editing the plan-limit / retention defaults, belong to no single
 *  tenant. Forcing an `organization_id` onto them would be semantically
 *  wrong (whose org owns "edit the STARTER plan's limits"?) and would
 *  expose them to org-cascade deletion — exactly the data we most need to
 *  retain. So `platform_audit_log` deliberately has NO `organization_id`
 *  column and NO org FK. Read access is gated by `SystemRoleGuard`
 *  (SUPER_ADMIN only), not by tenant isolation.
 *
 * Denormalisation by design:
 *  - `actorEmail` snapshots the actor's email at write time so the row
 *    still reads correctly after the user is deleted.
 *  - There are deliberately NO foreign keys to `users`: an audit trail
 *    must outlive the rows it references.
 *
 * `action` / `target_type` are stored as plain varchars (not PG enum
 * types) so new actions can be introduced without an `ALTER TYPE`
 * migration; the closed sets are enforced at the application layer via
 * the {@link PlatformAuditAction} / {@link PlatformAuditTargetType} types.
 */
@Entity('platform_audit_log')
@Index('IDX_platform_audit_log_created', ['createdAt'])
export class PlatformAuditLogEntry {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /**
   * User id of the SUPER_ADMIN actor. Nullable so system-initiated
   * actions (no human actor) can still be recorded. No FK — see class
   * docs.
   */
  @Column({ name: 'actor_user_id', type: 'uuid', nullable: true })
  actorUserId!: string | null;

  /** Denormalised actor email snapshot. */
  @Column({ name: 'actor_email', type: 'varchar', length: 320 })
  actorEmail!: string;

  /** The action performed — one of the {@link PlatformAuditAction} values. */
  @Index('IDX_platform_audit_log_action')
  @Column({ type: 'varchar', length: 64 })
  action!: PlatformAuditAction;

  /** The kind of resource targeted ('user' | 'platform'). */
  @Column({ name: 'target_type', type: 'varchar', length: 32 })
  targetType!: PlatformAuditTargetType;

  /** Id of the targeted resource, or null when there is no single target. */
  @Column({ name: 'target_id', type: 'varchar', length: 64, nullable: true })
  targetId!: string | null;

  /** Action-specific extras (incl. before/after), or null when none apply. */
  @Column({ type: 'jsonb', nullable: true })
  metadata!: PlatformAuditMetadata | null;

  /** Source IP the action was performed from, or null if unresolved. */
  @Column({ type: 'varchar', length: 64, nullable: true })
  ip!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
