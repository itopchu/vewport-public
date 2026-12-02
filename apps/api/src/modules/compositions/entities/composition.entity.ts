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
import { CompositionStatus } from '@vewport/shared-types';
import type { AudioTrack, Placement } from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';
import { User } from '../../users/entities/user.entity';

/**
 * A Composition is the "page" layer — a reusable canvas that places
 * Designs / Media / widgets / livestreams at positions. `placements` is
 * a bounded JSONB array; each entry references its source by id, never
 * an embedded copy (so edits to a Design/Media propagate). See
 * `packages/shared-types/src/composition.ts` for the API shape this
 * entity is mapped to.
 *
 * Per-client ownership mirrors Design (Phase 4b): inside an org a
 * composition is private to `created_by_id`; SUPER_ADMIN bypasses the
 * filter for regulatory access.
 */
@Entity('compositions')
@Index('IDX_compositions_org_created_at', ['organizationId', 'createdAt'])
@Index('IDX_compositions_org_updated_at', ['organizationId', 'updatedAt'])
@Index('IDX_compositions_org_status', ['organizationId', 'status'])
@Index('IDX_compositions_org_creator_created_at', [
  'organizationId',
  'createdById',
  'createdAt',
])
export class Composition {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ length: 255 })
  name!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ name: 'canvas_w', type: 'int' })
  canvasW!: number;

  @Column({ name: 'canvas_h', type: 'int' })
  canvasH!: number;

  @Column({
    name: 'background_color',
    type: 'varchar',
    length: 32,
    nullable: true,
  })
  backgroundColor!: string | null;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  placements!: Placement[];

  // Optional background audio bed (migration 1718900000000). NULL ⇒ silent
  // (today's behaviour). References an AUDIO media asset by id + volume/loop.
  @Column({ name: 'audio_track', type: 'jsonb', nullable: true })
  audioTrack!: AudioTrack | null;

  @Column({ name: 'thumbnail_url', type: 'text', nullable: true })
  thumbnailUrl!: string | null;

  @Column({
    type: 'enum',
    enum: CompositionStatus,
    default: CompositionStatus.DRAFT,
  })
  status!: CompositionStatus;

  @Column({ name: 'current_version', type: 'int', default: 1 })
  currentVersion!: number;

  @Column({ name: 'is_auto', type: 'boolean', default: false })
  isAuto!: boolean;

  /**
   * First-run sample content (migration 1719600000000). True ⇒ seeded by
   * onboarding (including auto-wrappers created for the sample playlist/screen).
   * Sample rows are badged "Sample", excluded from storage usage, and
   * bulk-removable via "Clear samples". Default false.
   */
  @Column({ name: 'is_sample', type: 'boolean', default: false })
  isSample!: boolean;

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
