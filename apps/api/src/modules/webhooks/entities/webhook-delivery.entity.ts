import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type {
  WebhookDeliveryStatus,
  WebhookEventType,
} from '@vewport/shared-types';
import { WebhookEndpoint } from './webhook-endpoint.entity';

/**
 * A delivery-observability row (`webhook_deliveries` table).
 *
 * Each row records one delivery attempt-set for a single
 * (endpoint, event) pair: it is created `PENDING` when a delivery job
 * is enqueued and updated by the delivery worker on every attempt —
 * `attempts` is incremented, `responseStatus` / `lastError` are
 * stamped, and `status` flips to `SUCCEEDED` (on a 2xx) or `FAILED`
 * (once all retries are exhausted).
 *
 * Only the most recent {@link WEBHOOK_DELIVERY_HISTORY_LIMIT} rows per
 * endpoint are retained — the {@link WebhookDeliveryService} prunes
 * older rows on insert so the table stays bounded without a separate
 * sweeper.
 *
 * `payloadHash` is a SHA-256 hex digest of the exact request body that
 * was (or will be) sent; it lets an operator confirm a receiver saw
 * the same bytes that were signed without persisting the full payload.
 */
@Entity('webhook_deliveries')
@Index('IDX_webhook_deliveries_endpoint', ['endpointId'])
@Index('IDX_webhook_deliveries_endpoint_created', ['endpointId', 'createdAt'])
export class WebhookDelivery {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'endpoint_id', type: 'uuid' })
  endpointId!: string;

  /** Event kind delivered — a {@link WebhookEventType}. */
  @Column({ name: 'event_type', type: 'varchar', length: 48 })
  eventType!: WebhookEventType;

  /** SHA-256 hex digest of the exact request body that was sent. */
  @Column({ name: 'payload_hash', type: 'varchar', length: 64 })
  payloadHash!: string;

  /**
   * The event-specific `data` block of the payload, persisted as JSONB.
   *
   * Stored (rather than only hashed) so a retry rebuilds the EXACT same
   * request body — the body must be byte-identical across attempts for
   * its HMAC signature to stay valid. The block is small + bounded
   * (screen id, schedule id, invitee email, …) and doubles as
   * observability: an operator can see what was delivered.
   */
  @Column({ name: 'event_data', type: 'jsonb', default: () => "'{}'::jsonb" })
  eventData!: Record<string, unknown>;

  /** Lifecycle status — a {@link WebhookDeliveryStatus}. */
  @Column({ type: 'varchar', length: 16 })
  status!: WebhookDeliveryStatus;

  /** HTTP status of the last attempt, or null if no response was received. */
  @Column({ name: 'response_status', type: 'int', nullable: true })
  responseStatus!: number | null;

  /** Number of attempts made so far (starts at 0, incremented per attempt). */
  @Column({ type: 'int', default: 0 })
  attempts!: number;

  /** Last error message, or null on success / no failure yet. */
  @Column({ name: 'last_error', type: 'text', nullable: true })
  lastError!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  /** Timestamp the delivery succeeded, or null while pending / failed. */
  @Column({ name: 'delivered_at', type: 'timestamptz', nullable: true })
  deliveredAt!: Date | null;

  @ManyToOne(() => WebhookEndpoint, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'endpoint_id' })
  endpoint!: WebhookEndpoint;
}
