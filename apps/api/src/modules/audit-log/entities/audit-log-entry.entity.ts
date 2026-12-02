import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type {
  AuditAction,
  AuditLogMetadata,
  AuditTargetType,
} from '@vewport/shared-types';

/**
 * People-action audit log row (`audit_log` table).
 *
 * Records sensitive organization-level admin actions so owners/admins
 * have an accountable trail of who did what, to which target, and when.
 *
 * Denormalisation by design:
 *  - `actorLabel` snapshots the actor's display name/email at write
 *    time so the row still reads correctly after the user is deleted.
 *  - `targetLabel` snapshots the target's identifying label (invited
 *    email, API-key name, …) so the entry survives deletion of the
 *    referenced resource.
 *
 * There are deliberately NO foreign keys to `users` / `api_keys`: an
 * audit trail must outlive the rows it references.
 *
 * `action` is stored as a plain varchar (not a PG enum type) so new
 * actions can be introduced without an `ALTER TYPE` migration; the
 * closed set is enforced at the application layer via the
 * {@link AuditAction} enum.
 */
@Entity('audit_log')
@Index('IDX_audit_log_org_created', ['organizationId', 'createdAt'])
export class AuditLogEntry {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index('IDX_audit_log_org')
  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  /**
   * User id of the actor. Nullable so system-initiated actions (no
   * human actor) can still be recorded. No FK — see class docs.
   */
  @Column({ name: 'actor_user_id', type: 'uuid', nullable: true })
  actorUserId!: string | null;

  /** Denormalised actor display name/email snapshot. */
  @Column({ name: 'actor_label', type: 'varchar', length: 320 })
  actorLabel!: string;

  /** The action performed — one of the {@link AuditAction} values. */
  @Column({ type: 'varchar', length: 64 })
  action!: AuditAction;

  /** The kind of resource targeted (e.g. 'member', 'api_key', 'org'). */
  @Column({ name: 'target_type', type: 'varchar', length: 32 })
  targetType!: AuditTargetType;

  /** Id of the targeted resource, or null when there is no single target. */
  @Column({ name: 'target_id', type: 'varchar', length: 64, nullable: true })
  targetId!: string | null;

  /** Denormalised display label of the target captured at write time. */
  @Column({ name: 'target_label', type: 'varchar', length: 320 })
  targetLabel!: string;

  /** Action-specific extras, or null when none apply. */
  @Column({ type: 'jsonb', nullable: true })
  metadata!: AuditLogMetadata | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
