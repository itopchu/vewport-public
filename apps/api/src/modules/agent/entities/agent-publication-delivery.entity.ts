import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import type { AgentPublicationDeliveryReason, AgentPublicationDeliveryState } from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';
import { AgentOperation } from './agent-operation.entity';

/** Durable notification ownership; no dependency on temporary plan or screen rows. */
@Entity('agent_publication_deliveries')
@Index('IDX_agent_publication_deliveries_due', ['state', 'nextAttemptAt'])
@Index('IDX_agent_publication_deliveries_org', ['organizationId'])
@Check('CK_agent_publication_deliveries_state', "state IN ('pending','notified','blocked')")
@Check('CK_agent_publication_deliveries_attempts', 'attempts BETWEEN 0 AND 100')
@Check('CK_agent_publication_deliveries_token', "state = 'pending' OR attempt_token IS NULL")
@Check('CK_agent_publication_deliveries_notified', "(state = 'notified') = (notified_at IS NOT NULL)")
@Check('CK_agent_publication_deliveries_reason', "last_reason IS NULL OR last_reason IN ('workspace-unavailable','target-unavailable','relay-unavailable','attempt-limit')")
export class AgentPublicationDelivery {
  @PrimaryColumn({ name: 'operation_id', type: 'uuid', primaryKeyConstraintName: 'PK_agent_publication_deliveries' })
  operationId!: string;

  @Column({ name: 'organization_id', type: 'uuid' }) organizationId!: string;
  @Column({ name: 'screen_id', type: 'uuid' }) screenId!: string;
  @Column({ type: 'varchar', length: 16, default: 'pending' }) state!: AgentPublicationDeliveryState;
  @Column({ type: 'int', default: 0 }) attempts!: number;
  @Column({ name: 'next_attempt_at', type: 'timestamptz', default: () => 'now()' }) nextAttemptAt!: Date;
  @Column({ name: 'attempt_token', type: 'uuid', nullable: true }) attemptToken!: string | null;
  @Column({ name: 'last_reason', type: 'varchar', length: 32, nullable: true }) lastReason!: AgentPublicationDeliveryReason | null;
  @Column({ name: 'notified_at', type: 'timestamptz', nullable: true }) notifiedAt!: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;

  @ManyToOne(() => AgentOperation, { onDelete: 'NO ACTION', deferrable: 'INITIALLY DEFERRED' })
  @JoinColumn([
    { name: 'operation_id', referencedColumnName: 'id', foreignKeyConstraintName: 'FK_agent_publication_deliveries_operation' },
    { name: 'organization_id', referencedColumnName: 'organizationId' },
  ])
  operation?: AgentOperation;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id', foreignKeyConstraintName: 'FK_agent_publication_deliveries_org' })
  organization?: Organization;
}
