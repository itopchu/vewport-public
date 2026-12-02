import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import type {
  WidgetPluginManifest,
  WidgetPluginMode,
  WidgetPluginStatus,
} from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';
import { User } from '../../users/entities/user.entity';
import { MediaContent } from './media-content.entity';

/**
 * An installed third-party widget plugin (ADR 183).
 *
 * ORG-PRIVATE by construction: `organizationId` is NEVER nullable in this wave
 * (no marketplace / global promotion). The `.zip` bundle bytes are stored as a
 * WIDGET_BUNDLE media blob for quota/GC accounting (`bundleContentId`, nullable
 * for legacy installs or a future declarative-only plugin with no bundle); its
 * accounted bytes include the ZIP plus served assets. The bundle is unpacked
 * at ingest into immutable blob keys under `entryKey` + `objectKeys`, each
 * served over the token gateway. `manifest` is the validated manifest.json.
 *
 * Uniqueness: one row per (organizationId, slug, version) — re-uploading the
 * same slug+version replaces rather than duplicates.
 */
@Entity('widget_plugins')
@Index('IDX_widget_plugins_org', ['organizationId'])
@Index('IDX_widget_plugins_org_status', ['organizationId', 'status'])
@Index('IDX_widget_plugins_bundle_content', ['bundleContentId'])
@Index('UQ_widget_plugins_org_slug_version', ['organizationId', 'slug', 'version'], {
  unique: true,
})
export class WidgetPlugin {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization?: Organization;

  @Column({ name: 'name', length: 120 })
  name!: string;

  @Column({ name: 'slug', length: 140 })
  slug!: string;

  @Column({ name: 'version', length: 40 })
  version!: string;

  /**
   * The WIDGET_BUNDLE media blob storing the raw `.zip` bytes (quota + GC).
   * Nullable for legacy installs and future bundle-less declarative plugins.
   */
  @Column({ name: 'bundle_content_id', type: 'uuid', nullable: true })
  bundleContentId!: string | null;

  @ManyToOne(() => MediaContent, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn([
    { name: 'bundle_content_id', referencedColumnName: 'id', foreignKeyConstraintName: 'FK_widget_plugins_bundle_content' },
    { name: 'organization_id', referencedColumnName: 'organizationId' },
  ])
  bundleContent?: MediaContent | null;

  /** Only legacy installs without a blob use this counter; null means not yet inventoried. */
  @Column({
    name: 'legacy_stored_bytes', type: 'bigint', nullable: true, default: 0,
    transformer: {
      to: (value: number | null): number | null => value,
      from: (value: string | number | null): number | null => value === null ? null : Number(value),
    },
  })
  legacyStoredBytes!: number | null;

  @VersionColumn({ type: 'int', default: 1 })
  revision!: number;

  /**
   * Storage key of the unpacked entry HTML (the iframe src, signed at read
   * time). Null only for a bundle-less declarative plugin.
   */
  @Column({ name: 'entry_key', type: 'varchar', length: 1024, nullable: true })
  entryKey!: string | null;

  /**
   * Every unpacked object key (entry HTML + assets) under the plugin prefix, so
   * retirement can retain a durable cleanup plan. `[]` for a bundle-less plugin.
   */
  @Column({ name: 'object_keys', type: 'jsonb', default: () => "'[]'::jsonb" })
  objectKeys!: string[];

  @Column({ name: 'manifest', type: 'jsonb' })
  manifest!: WidgetPluginManifest;

  @Column({ name: 'mode', type: 'varchar', length: 20 })
  mode!: WidgetPluginMode;

  @Column({
    name: 'status',
    type: 'enum',
    enum: ['draft', 'active', 'disabled'],
    default: 'active',
  })
  status!: WidgetPluginStatus;

  @Column({ name: 'created_by_user_id', type: 'uuid', nullable: true })
  createdByUserId!: string | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'created_by_user_id' })
  createdByUser?: User | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}
