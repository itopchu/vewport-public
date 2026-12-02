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
import type { WebhookEventType } from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';

/**
 * A registered outbound-webhook endpoint (`webhook_endpoints` table).
 *
 * Each row is a URL Vewport `POST`s a signed JSON event to whenever
 * one of the org events in `eventTypes` occurs. The `secret` is the
 * per-endpoint HMAC signing key — it is generated server-side on create
 * and is the only secret material here. Unlike API keys (which store a
 * hash), the secret is stored in plaintext because the delivery worker
 * must read it back to sign every outgoing request; it is, however,
 * NEVER projected onto a response DTO after creation (only a 4-char
 * `secretHint` is exposed) and is re-revealed solely via the explicit
 * rotate-secret action.
 *
 * Design notes:
 *  - `eventTypes` is JSONB (a string array of {@link WebhookEventType})
 *    so a new event kind can ship without an `ALTER TYPE` migration;
 *    the closed set is enforced in the application layer.
 *  - The endpoint cascade-deletes with its owning organization; its
 *    `webhook_deliveries` rows cascade with it.
 */
@Entity('webhook_endpoints')
@Index('IDX_webhook_endpoints_org', ['organizationId'])
export class WebhookEndpoint {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  /** Destination URL — validated to be an `http(s)://` address. */
  @Column({ type: 'varchar', length: 2048 })
  url!: string;

  /**
   * Per-endpoint HMAC-SHA256 signing secret (format `whsec_<...>`).
   * Stored plaintext because the delivery worker must sign with it.
   */
  @Column({ type: 'varchar', length: 128 })
  secret!: string;

  /** Whether deliveries are currently dispatched to this endpoint. */
  @Column({ type: 'boolean', default: true })
  enabled!: boolean;

  /** Subscribed event kinds — a JSONB string array of {@link WebhookEventType}. */
  @Column({ name: 'event_types', type: 'jsonb', default: () => "'[]'::jsonb" })
  eventTypes!: WebhookEventType[];

  /** Optional human-readable description. */
  @Column({ type: 'varchar', length: 500, nullable: true })
  description!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;
}
