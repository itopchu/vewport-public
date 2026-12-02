import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type { DesignData } from '@vewport/shared-types';
import { User } from '../../users/entities/user.entity';
import { Design } from './design.entity';

/**
 * TypeORM entity for the `design_versions` table per Spec §5.2 lines 1060-1091.
 * A version row is created on every explicit "Save Version", every publish,
 * and every restore. Auto-save does NOT create versions — the `designs.canvas_data`
 * column is authoritative for live state.
 */
@Entity('design_versions')
@Index('IDX_design_versions_design_version', ['designId', 'versionNumber'])
export class DesignVersion {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'design_id', type: 'uuid' })
  designId!: string;

  @Column({ name: 'version_number', type: 'int' })
  versionNumber!: number;

  @Column({ name: 'canvas_data', type: 'jsonb' })
  canvasData!: DesignData;

  @Column({ name: 'animation_data', type: 'jsonb', nullable: true })
  animationData!: Record<string, unknown> | null;

  @Column({ name: 'change_note', type: 'text', nullable: true })
  changeNote!: string | null;

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  createdById!: string | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @ManyToOne(() => Design, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'design_id' })
  design!: Design;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'created_by_id' })
  createdBy!: User | null;
}
