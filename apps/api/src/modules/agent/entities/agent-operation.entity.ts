import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, Unique } from 'typeorm';
import type { AgentOperationAction, AgentOperationResult } from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';

/** Identity/result receipt. Separate restrictive AgentMediaImport rows own unfinished image staging. */
@Entity('agent_operations')
@Unique('UQ_agent_operations_nonce', ['organizationId', 'createdByUserId', 'apiKeyId', 'clientNonce'])
@Unique('UQ_agent_operations_id_org', ['id', 'organizationId'])
@Check('CK_agent_operations_action', "action IN ('create_design','import_media','stage_widget','publish','restore')")
@Check('CK_agent_operations_fingerprint', "request_fingerprint ~ '^[a-f0-9]{64}$'")
@Check('CK_agent_operations_retention', 'created_at < expires_at AND expires_at <= retained_until')
@Check('CK_agent_operations_cancelled', 'cancelled_at IS NULL OR (result IS NULL AND completed_at IS NULL AND cancelled_at >= created_at AND cancelled_at < retained_until)')
@Check('CK_agent_operations_result', "(result IS NULL AND completed_at IS NULL) OR (result IS NOT NULL AND completed_at IS NOT NULL AND jsonb_typeof(result) = 'object' AND ((action = 'create_design' AND COALESCE(result->>'kind','') = 'design') OR (action = 'import_media' AND COALESCE(result->>'kind','') = 'media') OR (action = 'publish' AND COALESCE(result->>'kind','') = 'publication') OR (action = 'restore' AND COALESCE(result->>'kind','') = 'restore')) AND octet_length(result::text) <= 4096)")
@Index('IDX_agent_operations_expiry', ['organizationId', 'expiresAt'])
@Index('IDX_agent_operations_retention', ['retainedUntil'])
@Index('IDX_agent_operations_creator', ['createdByUserId'])
@Index('IDX_agent_operations_key', ['apiKeyId'])
export class AgentOperation {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id', foreignKeyConstraintName: 'FK_agent_operations_org' })
  organization?: Organization;

  // Principal ids deliberately survive key/member deletion until metadata expiry.
  @Column({ name: 'created_by_user_id', type: 'uuid' })
  createdByUserId!: string;

  @Column({ name: 'api_key_id', type: 'uuid' })
  apiKeyId!: string;

  @Column({ name: 'client_nonce', type: 'uuid' })
  clientNonce!: string;

  @Column({ type: 'varchar', length: 24 })
  action!: AgentOperationAction;

  @Column({ name: 'request_fingerprint', type: 'varchar', length: 64 })
  requestFingerprint!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ name: 'retained_until', type: 'timestamptz' })
  retainedUntil!: Date;

  @Column({ type: 'jsonb', nullable: true })
  result!: AgentOperationResult | null;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt!: Date | null;

  @Column({ name: 'cancelled_at', type: 'timestamptz', nullable: true })
  cancelledAt!: Date | null;
}
