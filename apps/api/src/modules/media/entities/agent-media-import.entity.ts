import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, Unique } from 'typeorm';
import { AgentOperation } from '../../agent/entities/agent-operation.entity';
import { MediaContent } from './media-content.entity';

/** Durable budget/key owner before remote I/O; restrictive references survive receipt pruning. */
@Entity('agent_media_imports')
@Unique('UQ_agent_media_import_operation', ['operationId'])
@Index('IDX_agent_media_import_org', ['organizationId'])
@Index('IDX_agent_media_import_content', ['contentId'])
@Index('IDX_agent_media_import_retirement', ['retireAfter'])
@Check('CK_agent_media_import_budget', 'reserved_bytes >= 0 AND expires_at < retire_after')
@Check('CK_agent_media_import_phase', "(phase = 'downloading' AND content_id IS NULL AND reserved_bytes > 0) OR (phase = 'prepared' AND content_id IS NOT NULL AND reserved_bytes = 0)")
export class AgentMediaImport {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ name: 'organization_id', type: 'uuid' }) organizationId!: string;
  @Column({ name: 'operation_id', type: 'uuid' }) operationId!: string;
  @Column({ type: 'varchar', length: 16 }) phase!: 'downloading' | 'prepared';
  @Column({ name: 'reserved_bytes', type: 'bigint', transformer: { to: (value: number): number => value, from: (value: string | number): number => Number(value) } }) reservedBytes!: number;
  @Column({ name: 'content_id', type: 'uuid', nullable: true }) contentId!: string | null;
  @Column({ name: 'expires_at', type: 'timestamptz' }) expiresAt!: Date;
  @Column({ name: 'retire_after', type: 'timestamptz' }) retireAfter!: Date;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;

  @ManyToOne(() => AgentOperation, { onDelete: 'RESTRICT' })
  @JoinColumn([{ name: 'operation_id', referencedColumnName: 'id', foreignKeyConstraintName: 'FK_agent_media_import_operation' },
    { name: 'organization_id', referencedColumnName: 'organizationId' }])
  operation?: AgentOperation;

  @ManyToOne(() => MediaContent, { onDelete: 'RESTRICT' })
  @JoinColumn([{ name: 'content_id', referencedColumnName: 'id', foreignKeyConstraintName: 'FK_agent_media_import_content' },
    { name: 'organization_id', referencedColumnName: 'organizationId' }])
  content?: MediaContent;
}
