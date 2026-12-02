import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn, Unique } from 'typeorm';
import type { AgentPublicationCommitRecord, AgentRestoreCommitRecord } from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';
import { AgentOperation } from './agent-operation.entity';

/** Immutable private post-publication fence for independently reviewed restore. */
@Entity('agent_publication_commits')
@Index('IDX_agent_publication_commits_org', ['organizationId'])
@Unique('UQ_agent_publication_commits_id_org', ['operationId', 'organizationId'])
@Check('CK_agent_publication_commits_bytes', 'stored_bytes > 0 AND stored_bytes <= 1048576')
export class AgentPublicationCommit {
  @PrimaryColumn({ name: 'operation_id', type: 'uuid', primaryKeyConstraintName: 'PK_agent_publication_commits' }) operationId!: string;
  @Column({ name: 'organization_id', type: 'uuid', update: false }) organizationId!: string;
  @Column({ type: 'jsonb', update: false }) record!: AgentPublicationCommitRecord | AgentRestoreCommitRecord;
  @Column({ name: 'stored_bytes', type: 'int', asExpression: 'octet_length(record::text)', generatedType: 'STORED', insert: false, update: false }) storedBytes!: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id', foreignKeyConstraintName: 'FK_agent_publication_commits_org' }) organization?: Organization;
  @ManyToOne(() => AgentOperation, { onDelete: 'CASCADE', deferrable: 'INITIALLY DEFERRED' })
  @JoinColumn([{ name: 'operation_id', referencedColumnName: 'id', foreignKeyConstraintName: 'FK_agent_publication_commits_operation' }, { name: 'organization_id', referencedColumnName: 'organizationId' }]) operation?: AgentOperation;
}
