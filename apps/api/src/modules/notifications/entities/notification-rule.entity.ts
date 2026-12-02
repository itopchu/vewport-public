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
  NotificationChannel,
  NotificationRuleConditions,
  NotificationRuleKind,
} from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';

/**
 * A per-organization notification rule (`notification_rules` table).
 *
 * Each rule names an operational condition to watch and the channels an
 * alert is delivered to when that condition is met. The
 * {@link NotificationSchedulerService} scans every enabled rule on a
 * fixed interval and emails the channels on a new transition into the
 * alerting state.
 *
 * Design notes:
 *  - `kind` is a plain varchar (not a PG enum type) so a new kind can
 *    ship without an `ALTER TYPE` migration; the closed set is enforced
 *    in the application layer via the {@link NotificationRuleKind} enum.
 *  - `conditions` is JSONB because the shape varies per kind
 *    (`{ minutes }`, `{ percent }`, `{}`).
 *  - `channels` is JSONB — a small array of channel descriptors.
 *    EMAIL-only in this subset.
 */
@Entity('notification_rules')
@Index('IDX_notification_rules_org_created', ['organizationId', 'createdAt'])
@Index('IDX_notification_rules_enabled', ['enabled'])
export class NotificationRule {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index('IDX_notification_rules_org')
  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  /** The condition this rule watches — a {@link NotificationRuleKind}. */
  @Column({ type: 'varchar', length: 48 })
  kind!: NotificationRuleKind;

  /** Whether the scheduler currently evaluates this rule. */
  @Column({ type: 'boolean', default: true })
  enabled!: boolean;

  /** Kind-specific condition payload (e.g. `{ minutes: 15 }`). */
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  conditions!: NotificationRuleConditions;

  /** Delivery channels — email descriptors only in this subset. */
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  channels!: NotificationChannel[];

  /**
   * Optional free-text note the operator wrote about this rule —
   * "what this alert means" in their own words. Capped at 1000 chars
   * by the DTO. `null` when blank.
   */
  @Column({ type: 'varchar', length: 1000, nullable: true })
  description!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;
}
