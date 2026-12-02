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
import { DesignStatus } from '@vewport/shared-types';
import type { DesignData } from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';
import { User } from '../../users/entities/user.entity';

/**
 * TypeORM entity for the `designs` table per Spec §5.2 lines 993-1054.
 *
 * Optimistic concurrency: `currentVersion` is bumped atomically on every
 * `PUT /canvas`. DesignsService uses a conditional `UPDATE ... WHERE
 * currentVersion = :expected` to detect conflicts without a lock.
 */
@Entity('designs')
@Index('IDX_designs_org_created_at', ['organizationId', 'createdAt'])
@Index('IDX_designs_org_status', ['organizationId', 'status'])
@Index('IDX_designs_org_updated_at', ['organizationId', 'updatedAt'])
export class Design {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ length: 255 })
  name!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ type: 'text', array: true, default: () => "'{}'::text[]" })
  tags!: string[];

  @Column({ type: 'int' })
  width!: number;

  @Column({ type: 'int' })
  height!: number;

  @Column({
    type: 'enum',
    enum: DesignStatus,
    default: DesignStatus.DRAFT,
  })
  status!: DesignStatus;

  @Column({ name: 'thumbnail_url', type: 'text', nullable: true })
  thumbnailUrl!: string | null;

  @Column({ name: 'current_version', type: 'int', default: 1 })
  currentVersion!: number;

  @Column({ name: 'canvas_data', type: 'jsonb', nullable: true })
  canvasData!: DesignData | null;

  @Column({ name: 'animation_data', type: 'jsonb', nullable: true })
  animationData!: Record<string, unknown> | null;

  /**
   * First-run sample content (migration 1719600000000). True ⇒ this design was
   * seeded by onboarding to teach the workflow. Sample rows are badged "Sample"
   * in the UI, EXCLUDED from the `designs` plan-limit count and from storage
   * usage, and bulk-removable via "Clear samples". Default false — real designs
   * are never affected.
   */
  @Column({ name: 'is_sample', type: 'boolean', default: false })
  isSample!: boolean;

  /**
   * Platform-moderation takedown (migration 1721100000000). Stamped by a
   * SUPER_ADMIN; while set the design is preserved but skipped by player
   * content resolution and refused by publish/assign paths. The owning
   * operator sees "Disabled by Vewport: <reason>". NULL ⇒ not moderated.
   */
  @Column({ name: 'disabled_at', type: 'timestamptz', nullable: true })
  disabledAt!: Date | null;

  /** Operator-facing reason recorded with the takedown. */
  @Column({ name: 'disabled_reason', type: 'text', nullable: true })
  disabledReason!: string | null;

  // Per-client ownership: see migration 1716900000000. Inside an org,
  // a design is private to its creator; SUPER_ADMIN bypasses the
  // filter for regulatory access. NOT NULL post-Phase-4b; legacy rows
  // were backfilled to the org owner or dropped if no membership
  // existed.
  @Column({ name: 'created_by_id', type: 'uuid' })
  createdById!: string;

  @Column({ name: 'last_edited_by_id', type: 'uuid', nullable: true })
  lastEditedById!: string | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'created_by_id' })
  createdBy!: User | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'last_edited_by_id' })
  lastEditedBy!: User | null;
}
