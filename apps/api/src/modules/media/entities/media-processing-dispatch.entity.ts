import { Check, Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import { MediaContent } from './media-content.entity';

@Entity('media_processing_dispatches')
@Index('IDX_media_processing_dispatch_due', ['nextAttemptAt', 'contentId'])
@Index('IDX_media_processing_dispatch_org', ['organizationId'])
@Check('CK_media_processing_dispatch_state', "state IN ('pending', 'awaiting-worker', 'blocked')")
@Check('CK_media_processing_dispatch_attempts', 'attempts >= 0 AND attempts <= 1000')
@Check('CK_media_processing_dispatch_blocked', "state <> 'blocked' OR attempt_token IS NULL")
@Check('CK_media_processing_dispatch_reason', "last_reason IS NULL OR last_reason IN ('queue-unavailable', 'job-failed', 'job-conflict', 'completion-unconfirmed', 'content-invalid')")
export class MediaProcessingDispatch {
  @PrimaryColumn({ name: 'content_id', type: 'uuid' }) contentId!: string;
  @Column({ name: 'organization_id', type: 'uuid' }) organizationId!: string;
  @Column({ type: 'varchar', length: 32, default: 'pending' }) state!: 'pending' | 'awaiting-worker' | 'blocked';
  @Column({ type: 'int', default: 0 }) attempts!: number;
  @Column({ name: 'attempt_token', type: 'uuid', nullable: true }) attemptToken!: string | null;
  @Column({ name: 'next_attempt_at', type: 'timestamptz', default: () => 'now()' }) nextAttemptAt!: Date;
  @Column({ name: 'last_reason', type: 'varchar', length: 32, nullable: true }) lastReason!: 'queue-unavailable' | 'job-failed' | 'job-conflict' | 'completion-unconfirmed' | 'content-invalid' | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt!: Date;
  @ManyToOne(() => MediaContent, { onDelete: 'CASCADE' })
  @JoinColumn([{ name: 'content_id', referencedColumnName: 'id' }, { name: 'organization_id', referencedColumnName: 'organizationId' }]) content!: MediaContent;
}
