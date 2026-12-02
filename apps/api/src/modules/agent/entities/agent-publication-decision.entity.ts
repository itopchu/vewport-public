import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, Unique } from 'typeorm';
import type { AgentPublicationDecisionKind, AgentPublicationDecisionSnapshot } from '@vewport/shared-types';
import { AgentPublicationPlan } from './agent-publication-plan.entity';

/** Bounded immutable consent history; current consent is the greatest per-plan sequence. */
@Entity('agent_publication_decisions')
@Unique('UQ_agent_publication_decisions_nonce', ['organizationId', 'planId', 'clientNonce'])
@Unique('UQ_agent_publication_decisions_sequence', ['organizationId', 'planId', 'sequence'])
@Index('IDX_agent_publication_decisions_plan', ['organizationId', 'planId'])
@Index('IDX_agent_publication_decisions_reviewer', ['reviewerUserId'])
@Check('CK_agent_publication_decisions_bounds', "sequence BETWEEN 1 AND 256 AND decision IN ('approved','rejected') AND NOT (sequence = 256 AND decision = 'approved') AND stored_bytes > 0 AND stored_bytes <= 4096")
export class AgentPublicationDecision {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'PK_agent_publication_decisions' })
  id!: string;
  @Column({ name: 'organization_id', type: 'uuid', update: false }) organizationId!: string;
  @Column({ name: 'plan_id', type: 'uuid', update: false }) planId!: string;
  @Column({ name: 'client_nonce', type: 'uuid', update: false }) clientNonce!: string;
  @Column({ name: 'expected_decision_id', type: 'uuid', nullable: true, update: false }) expectedDecisionId!: string | null;
  @Column({ type: 'int', update: false }) sequence!: number;
  @Column({ type: 'varchar', length: 8, update: false }) decision!: AgentPublicationDecisionKind;
  @Column({ name: 'reviewer_user_id', type: 'uuid', update: false }) reviewerUserId!: string;
  @Column({ name: 'context_sha256', type: 'varchar', length: 64, update: false }) contextSha256!: string;
  @Column({ name: 'draft_sha256', type: 'varchar', length: 64, update: false }) draftSha256!: string;
  @Column({ type: 'jsonb', update: false }) record!: AgentPublicationDecisionSnapshot;
  @Column({ name: 'stored_bytes', type: 'int', asExpression: 'octet_length(record::text)', generatedType: 'STORED', insert: false, update: false }) storedBytes!: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @Column({ name: 'expires_at', type: 'timestamptz', update: false }) expiresAt!: Date;
  @ManyToOne(() => AgentPublicationPlan, { onDelete: 'CASCADE' })
  @JoinColumn([{ name: 'plan_id', referencedColumnName: 'id', foreignKeyConstraintName: 'FK_agent_publication_decisions_plan' }, { name: 'organization_id', referencedColumnName: 'organizationId' }])
  plan?: AgentPublicationPlan;
}
