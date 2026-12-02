import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import type { SiteMetadata } from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';

/**
 * A site (location / venue) within an organization. An org has many sites; every
 * site-scoped resource (screens, kiosk apps/menus/orders, and — later phases —
 * signage content) belongs to exactly one site. Each org has exactly one
 * {@link isDefault} site, auto-created with the org and undeletable while default.
 */
@Entity('sites')
@Index('IDX_sites_org', ['organizationId'])
@Unique('UQ_sites_org_slug', ['organizationId', 'slug'])
export class SiteEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ length: 120 })
  name!: string;

  @Column({ length: 80 })
  slug!: string;

  @Column({ type: 'varchar', length: 64, nullable: true })
  timezone!: string | null;

  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  metadata!: SiteMetadata;

  @Column({ name: 'is_default', type: 'boolean', default: false })
  isDefault!: boolean;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;
}
