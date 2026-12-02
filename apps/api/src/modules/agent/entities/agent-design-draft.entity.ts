import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import type { AgentDesignDraftBody } from '@vewport/shared-types';
import { AgentOperation } from './agent-operation.entity';

/** One immutable, charged, expiring snapshot per original creation operation. */
@Entity('agent_design_drafts')
@Index('IDX_agent_design_drafts_expiry', ['expiresAt'])
@Check('CK_agent_design_drafts_hash', "sha256 ~ '^[a-f0-9]{64}$'")
@Check('CK_agent_design_drafts_body', "jsonb_typeof(snapshot) = 'object' AND COALESCE(snapshot->>'format','') = '1' AND COALESCE(snapshot->>'sourceDesignId','') = design_id::text AND COALESCE(jsonb_typeof(snapshot->'spec'),'') = 'object' AND COALESCE(jsonb_typeof(snapshot->'canvas'),'') = 'object' AND COALESCE(jsonb_typeof(snapshot->'animation'),'') IN ('object','null') AND stored_bytes > 0 AND stored_bytes <= 1048576")
@Check('CK_agent_design_drafts_age', 'created_at < expires_at')
export class AgentDesignDraft {
  @PrimaryColumn({ name: 'organization_id', type: 'uuid', primaryKeyConstraintName: 'PK_agent_design_drafts' })
  organizationId!: string;

  @PrimaryColumn({ name: 'operation_id', type: 'uuid', primaryKeyConstraintName: 'PK_agent_design_drafts' })
  operationId!: string;

  // Deliberately no FK: deleting a normal library design must not be blocked by
  // a temporary draft, and reading the snapshot never recreates a library row.
  @Column({ name: 'design_id', type: 'uuid', update: false })
  designId!: string;

  @Column({ type: 'jsonb', update: false })
  snapshot!: AgentDesignDraftBody;

  @Column({ type: 'varchar', length: 64, update: false })
  sha256!: string;

  @Column({ name: 'stored_bytes', type: 'int', asExpression: 'octet_length(snapshot::text)', generatedType: 'STORED', insert: false, update: false })
  storedBytes!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'expires_at', type: 'timestamptz', update: false })
  expiresAt!: Date;

  @ManyToOne(() => AgentOperation, { onDelete: 'CASCADE' })
  @JoinColumn([
    { name: 'operation_id', referencedColumnName: 'id', foreignKeyConstraintName: 'FK_agent_design_drafts_operation' },
    { name: 'organization_id', referencedColumnName: 'organizationId' },
  ])
  operation?: AgentOperation;
}
