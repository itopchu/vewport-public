import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type { PlayEventEndedReason } from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';
import { Screen } from '../../screens/entities/screen.entity';

/**
 * TypeORM entity for the `play_events` table — see migration
 * `1714700000000-CreateAnalytics`. Produced by the player as content
 * transitions, read by the analytics dashboard + proof-of-play reports.
 *
 * Intentionally no FK to design / playlist / playlist_item: content can be
 * deleted, but the proof-of-play audit trail must survive. Nullable id
 * columns allow "orphaned" history rows to keep existing.
 */
@Entity('play_events')
@Index('IDX_play_events_org_started', ['organizationId', 'startedAt'])
@Index('IDX_play_events_screen_started', ['screenId', 'startedAt'])
export class PlayEventEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'screen_id', type: 'uuid' })
  screenId!: string;

  @Column({ name: 'design_id', type: 'uuid', nullable: true })
  designId!: string | null;

  @Column({ name: 'playlist_id', type: 'uuid', nullable: true })
  playlistId!: string | null;

  @Column({ name: 'playlist_item_id', type: 'uuid', nullable: true })
  playlistItemId!: string | null;

  @Column({ name: 'started_at', type: 'timestamptz' })
  startedAt!: Date;

  @Column({ name: 'duration_seconds', type: 'int' })
  durationSeconds!: number;

  @Column({ name: 'ended_reason', type: 'varchar', length: 32 })
  endedReason!: PlayEventEndedReason;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;

  @ManyToOne(() => Screen, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'screen_id' })
  screen!: Screen;
}
