import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Fire-once + frequency-cap ledger (table created by migration 1719800000000).
 * A unique (user_id, campaign_key) deduplicates successful send records; the
 * (user_id, sent_at) index backs the 72h frequency cap. The record follows mail
 * transport, so this is not a pending outbox or an exactly-once delivery guarantee.
 */
@Entity('lifecycle_sends')
@Index('UQ_lifecycle_sends_user_campaign', ['userId', 'campaignKey'], { unique: true })
@Index('IDX_lifecycle_sends_user_sent', ['userId', 'sentAt'])
export class LifecycleSend {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'campaign_key', type: 'varchar', length: 64 })
  campaignKey!: string;

  @Column({ name: 'channel', type: 'varchar', length: 20, default: 'email' })
  channel!: string;

  @Column({ name: 'idempotency_key', type: 'varchar', length: 128, nullable: true })
  idempotencyKey!: string | null;

  @Column({ name: 'sent_at', type: 'timestamptz', default: () => 'now()' })
  sentAt!: Date;
}
