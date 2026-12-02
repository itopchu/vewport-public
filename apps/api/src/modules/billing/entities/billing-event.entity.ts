import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

/**
 * Idempotency + audit ledger for Stripe webhooks.
 *
 * Each row represents exactly one webhook delivery. `stripe_event_id` is
 * unique, so re-deliveries of the same event collide on insert and the
 * handler can short-circuit without re-applying side effects.
 */
@Entity('billing_events')
export class BillingEvent {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index({ unique: true })
  @Column({ name: 'stripe_event_id', type: 'varchar', length: 255, unique: true })
  stripeEventId!: string;

  @Index()
  @Column({ type: 'varchar', length: 128 })
  type!: string;

  @Column({ type: 'jsonb' })
  payload!: Record<string, unknown>;

  @Column({ name: 'processed_at', type: 'timestamptz', nullable: true })
  processedAt!: Date | null;

  @CreateDateColumn({ name: 'received_at', type: 'timestamptz' })
  receivedAt!: Date;
}
