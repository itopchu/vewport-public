import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { PlaylistDefaults } from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';
import { PlaylistItem } from './playlist-item.entity';

@Entity('playlists')
@Index('IDX_playlists_org_updated_at', ['organizationId', 'updatedAt'])
export class Playlist {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;

  // Per-client ownership: see migration 1717100000000. Inside an org,
  // a playlist is private to its creator; SUPER_ADMIN bypasses the
  // filter for regulatory access. NOT NULL post-Phase-4b; legacy rows
  // were backfilled to the org owner or dropped if no membership
  // existed.
  @Column({ name: 'created_by_user_id', type: 'uuid' })
  createdByUserId!: string;

  @Column({ length: 255 })
  name!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({
    type: 'jsonb',
    default: () =>
      `'{"itemDurationSeconds":10,"transition":{"type":"fade","durationMs":400}}'::jsonb`,
  })
  defaults!: PlaylistDefaults;

  /**
   * First-run sample content (migration 1719600000000). True ⇒ seeded by
   * onboarding. Sample rows are badged "Sample", excluded from storage usage,
   * and bulk-removable via "Clear samples". Default false.
   */
  @Column({ name: 'is_sample', type: 'boolean', default: false })
  isSample!: boolean;

  @Column({ name: 'item_count', type: 'int', default: 0 })
  itemCount!: number;

  @Column({ name: 'total_duration_seconds', type: 'int', default: 0 })
  totalDurationSeconds!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @OneToMany(() => PlaylistItem, (item) => item.playlist)
  items!: PlaylistItem[];
}
