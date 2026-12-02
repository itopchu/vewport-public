import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Organization } from '../../organizations/entities/organization.entity';
import { User } from '../../users/entities/user.entity';
import { BillingEvent } from './billing-event.entity';

export type BillingNoticeKind = 'failed' | 'action-required';
export type BillingNoticeState = 'pending' | 'sending' | 'delivered' | 'suppressed' | 'exhausted' | 'uncertain';
export type BillingNoticeReason = 'workspace-unavailable' | 'episode-ended' | 'recipient-unavailable' | 'self-deployed'
  | 'delivery-failed' | 'delivery-uncertain' | 'attempt-limit' | 'lease-expired' | 'shutdown' | 'closure-unconfirmed';

/** Durable per-owner intent. No mailbox, rendered email, provider secret or response is retained. */
@Entity('billing_notice_intents')
@Index('UQ_billing_notice_episode_recipient', ['organizationId', 'subscriptionId', 'episodeAt', 'kind', 'userId'], { unique: true })
@Index('IDX_billing_notice_due', ['state', 'nextAttemptAt'])
@Index('IDX_billing_notice_org', ['organizationId'])
@Index('IDX_billing_notice_user', ['userId'])
@Index('IDX_billing_notice_event', ['sourceEventId'])
@Check('CK_billing_notice_kind', "kind IN ('failed','action-required')")
@Check('CK_billing_notice_state', "state IN ('pending','sending','delivered','suppressed','exhausted','uncertain')")
@Check('CK_billing_notice_attempts', 'attempts BETWEEN 0 AND 20')
@Check('CK_billing_notice_token', "(state = 'sending') = (attempt_token IS NOT NULL)")
export class BillingNoticeIntent {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ name: 'organization_id', type: 'uuid' }) organizationId!: string;
  @Column({ name: 'source_event_id', type: 'uuid' }) sourceEventId!: string;
  @Column({ name: 'user_id', type: 'uuid' }) userId!: string;
  @Column({ name: 'subscription_id', type: 'varchar', length: 255 }) subscriptionId!: string;
  @Column({ name: 'episode_at', type: 'timestamptz' }) episodeAt!: Date;
  @Column({ name: 'grace_deadline', type: 'timestamptz' }) graceDeadline!: Date;
  @Column({ type: 'varchar', length: 16 }) kind!: BillingNoticeKind;
  @Column({ type: 'varchar', length: 16, default: 'pending' }) state!: BillingNoticeState;
  @Column({ type: 'int', default: 0 }) attempts!: number;
  @Column({ name: 'attempt_token', type: 'uuid', nullable: true }) attemptToken!: string | null;
  @Column({ name: 'next_attempt_at', type: 'timestamptz', default: () => 'now()' }) nextAttemptAt!: Date;
  @Column({ name: 'last_reason', type: 'varchar', length: 32, nullable: true }) lastReason!: BillingNoticeReason | null;
  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true }) completedAt!: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id', foreignKeyConstraintName: 'FK_billing_notice_org' }) organization?: Organization;
  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id', foreignKeyConstraintName: 'FK_billing_notice_user' }) user?: User;
  @ManyToOne(() => BillingEvent, { onDelete: 'NO ACTION' })
  @JoinColumn({ name: 'source_event_id', foreignKeyConstraintName: 'FK_billing_notice_event' }) sourceEvent?: BillingEvent;
}
