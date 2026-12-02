import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { DesignData, TemplateCategory } from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';
import { User } from '../../users/entities/user.entity';

/**
 * TypeORM entity for the `design_templates` table.
 *
 * Phase 5 seeded system-only templates (global, no org FK). Session 6.2
 * adds user-authored templates scoped to an organization via
 * `organizationId` + `createdByUserId` (nullable columns so the existing
 * seeded rows keep behaving as global catalog entries).
 *
 * Visibility rule (enforced in the service layer):
 *   `isSystem = true` OR `organizationId = <caller_org>`.
 *
 * The `category` column is varchar(32) with an app-layer CHECK constraint
 * (Decision #81 - no Postgres ENUMs).
 */
@Entity('design_templates')
@Index('IDX_templates_category', ['category'])
export class Template {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ length: 255 })
  name!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ type: 'varchar', length: 32 })
  category!: TemplateCategory;

  @Column({ name: 'thumbnail_url', type: 'text', nullable: true })
  thumbnailUrl!: string | null;

  @Column({ name: 'canvas_data', type: 'jsonb' })
  canvasData!: DesignData;

  @Column({ type: 'int' })
  width!: number;

  @Column({ type: 'int' })
  height!: number;

  @Column({ name: 'is_system', type: 'boolean', default: false })
  isSystem!: boolean;

  @Column({ name: 'usage_count', type: 'int', default: 0 })
  usageCount!: number;

  /** Org that owns this user-template. NULL for system templates. */
  @Column({ name: 'organization_id', type: 'uuid', nullable: true })
  organizationId: string | null = null;

  /** User who saved the template. NULL for system templates or if deleted. */
  @Column({ name: 'created_by_user_id', type: 'uuid', nullable: true })
  createdByUserId: string | null = null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'organization_id' })
  organization?: Organization | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'created_by_user_id' })
  createdBy?: User | null;
}
