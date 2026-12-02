import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { MediaContent } from './media-content.entity';

/** Durable in-flight reference: GC cannot retire a bundle while an installer uses it. */
@Entity('widget_bundle_installs')
@Index('IDX_widget_bundle_installs_org', ['organizationId'])
@Index('IDX_widget_bundle_installs_content', ['contentId'])
@Index('IDX_widget_bundle_installs_target', ['organizationId', 'slug', 'version'])
@Index('IDX_widget_bundle_installs_expiry', ['expiresAt'])
export class WidgetBundleInstall {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'varchar', length: 140 })
  slug!: string;

  @Column({ type: 'varchar', length: 40 })
  version!: string;

  @Column({ name: 'content_id', type: 'uuid' })
  contentId!: string;

  @ManyToOne(() => MediaContent, { onDelete: 'RESTRICT' })
  @JoinColumn([
    { name: 'content_id', referencedColumnName: 'id', foreignKeyConstraintName: 'FK_widget_bundle_installs_content' },
    { name: 'organization_id', referencedColumnName: 'organizationId' },
  ])
  content?: MediaContent;

  @Column({ name: 'plugin_id', type: 'uuid', nullable: true })
  pluginId!: string | null;

  @Column({ name: 'expected_revision', type: 'int', nullable: true })
  expectedRevision!: number | null;

  @Column({ type: 'boolean', default: false })
  cancelled!: boolean;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
