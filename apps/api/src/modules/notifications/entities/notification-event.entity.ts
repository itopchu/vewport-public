import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { NotificationRule } from './notification-rule.entity';

/**
 * The fire-state ledger for notification alerts (`notification_events`
 * table).
 *
 * The scheduler must alert ONCE per transition into an alerting
 * condition — never every tick. This entity records that transition:
 *
 *  - A row is created when a `(rule, subject)` pair first enters the
 *    alerting state. `firedAt` is set; `resolvedAt` is NULL — the event
 *    is "open".
 *  - While an open event exists the scheduler suppresses re-fires for
 *    that pair (it is already alerting).
 *  - When the condition clears the open event is resolved (`resolvedAt`
 *    set), which re-arms the pair: the next transition into the
 *    alerting state creates a fresh open event and fires again.
 *
 * `subjectId` identifies the thing the alert is about: a screen id for
 * the screen-centric kinds, or the org id for storage. A partial unique
 * index (`resolved_at IS NULL`) guarantees at most one open event per
 * `(rule, subject)`.
 */
@Entity('notification_events')
@Index('IDX_notification_events_rule_subject', ['ruleId', 'subjectId'])
export class NotificationEvent {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index('IDX_notification_events_rule')
  @Column({ name: 'rule_id', type: 'uuid' })
  ruleId!: string;

  /**
   * The subject the alert concerns — a screen id for screen-centric
   * kinds, or the org id for storage. Stored as varchar (not uuid) so a
   * future non-uuid subject would not need a migration.
   */
  @Column({ name: 'subject_id', type: 'varchar', length: 64 })
  subjectId!: string;

  /** When the `(rule, subject)` pair entered the alerting state. */
  @CreateDateColumn({ name: 'fired_at', type: 'timestamptz' })
  firedAt!: Date;

  /**
   * When the condition cleared, re-arming the pair. NULL while the
   * event is still open (the pair is currently alerting).
   */
  @Column({ name: 'resolved_at', type: 'timestamptz', nullable: true })
  resolvedAt!: Date | null;

  @ManyToOne(() => NotificationRule, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'rule_id' })
  rule!: NotificationRule;
}
