import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn, Unique } from 'typeorm';
import type { AgentPublicationContext, AgentPublicationRestoreData } from '@vewport/shared-types';
import { AgentOperation } from './agent-operation.entity';
import { AgentDesignDraft } from './agent-design-draft.entity';
import { AgentPublicationCommit } from './agent-publication-commit.entity';

/** Immutable prepared review; its restrictive draft FK is a temporary ownership pin. */
@Entity('agent_publication_plans')
@Unique('UQ_agent_publication_plans_id_org', ['id', 'organizationId'])
@Index('IDX_agent_publication_plans_org', ['organizationId'])
@Index('IDX_agent_publication_plans_expiry', ['expiresAt'])
@Index('IDX_agent_publication_plans_draft', ['organizationId', 'draftOperationId'])
@Index('IDX_agent_publication_plans_source', ['organizationId', 'sourcePublicationOperationId'])
@Check('CK_agent_publication_plans_kind', "(kind = 'publication' AND draft_operation_id IS NOT NULL AND source_publication_operation_id IS NULL AND restore IS NULL) OR (kind = 'restore' AND draft_operation_id IS NULL AND source_publication_operation_id IS NOT NULL AND restore IS NOT NULL AND jsonb_typeof(restore) = 'object')")
@Check('CK_agent_publication_plans_hashes', "draft_sha256 ~ '^[a-f0-9]{64}$' AND context_sha256 ~ '^[a-f0-9]{64}$'")
@Check('CK_agent_publication_plans_age', 'created_at < expires_at')
@Check('CK_agent_publication_plans_context', "jsonb_typeof(context) = 'object' AND stored_bytes > 0 AND stored_bytes <= 1048576")
export class AgentPublicationPlan {
  /** The already server-issued publish operation identity; one plan per operation. */
  @PrimaryColumn({ type: 'uuid', primaryKeyConstraintName: 'PK_agent_publication_plans' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid', update: false })
  organizationId!: string;

  @Column({ name: 'created_by_user_id', type: 'uuid', update: false })
  createdByUserId!: string;

  @Column({ name: 'api_key_id', type: 'uuid', update: false })
  apiKeyId!: string;

  @Column({ type: 'varchar', length: 16, default: 'publication', update: false })
  kind!: 'publication' | 'restore';

  @Column({ name: 'draft_operation_id', type: 'uuid', nullable: true, update: false })
  draftOperationId!: string | null;

  @Column({ name: 'source_publication_operation_id', type: 'uuid', nullable: true, update: false })
  sourcePublicationOperationId!: string | null;

  @Column({ type: 'jsonb', nullable: true, update: false })
  restore!: AgentPublicationRestoreData | null;

  @Column({ name: 'screen_id', type: 'uuid', update: false })
  screenId!: string;

  @Column({ name: 'draft_sha256', type: 'varchar', length: 64, update: false })
  draftSha256!: string;

  @Column({ name: 'context_sha256', type: 'varchar', length: 64, update: false })
  contextSha256!: string;

  @Column({ type: 'jsonb', update: false })
  context!: AgentPublicationContext;

  @Column({ name: 'stored_bytes', type: 'int', asExpression: 'octet_length(context::text) + COALESCE(octet_length(restore::text), 0)', generatedType: 'STORED', insert: false, update: false })
  storedBytes!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'expires_at', type: 'timestamptz', update: false })
  expiresAt!: Date;

  @ManyToOne(() => AgentOperation, { onDelete: 'CASCADE' })
  @JoinColumn([{ name: 'id', referencedColumnName: 'id', foreignKeyConstraintName: 'FK_agent_publication_plans_operation' }, { name: 'organization_id', referencedColumnName: 'organizationId' }])
  operation?: AgentOperation;

  @ManyToOne(() => AgentDesignDraft, { onDelete: 'NO ACTION', deferrable: 'INITIALLY DEFERRED' })
  @JoinColumn([{ name: 'organization_id', referencedColumnName: 'organizationId', foreignKeyConstraintName: 'FK_agent_publication_plans_draft' }, { name: 'draft_operation_id', referencedColumnName: 'operationId' }])
  draft?: AgentDesignDraft;

  @ManyToOne(() => AgentPublicationCommit, { onDelete: 'NO ACTION', deferrable: 'INITIALLY DEFERRED' })
  @JoinColumn([{ name: 'source_publication_operation_id', referencedColumnName: 'operationId', foreignKeyConstraintName: 'FK_agent_publication_plans_source' }, { name: 'organization_id', referencedColumnName: 'organizationId' }])
  sourcePublication?: AgentPublicationCommit;
}
