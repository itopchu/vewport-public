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
import type { PlaylistItemAdvance, TransitionConfig } from '@vewport/shared-types';
import { Composition } from '../../compositions/entities/composition.entity';
import { Playlist } from './playlist.entity';

@Entity('playlist_items')
@Index('IDX_playlist_items_playlist_position', ['playlistId', 'position'])
@Index('IDX_playlist_items_composition_id', ['compositionId'])
@Unique('UQ_playlist_items_playlist_position', ['playlistId', 'position'])
export class PlaylistItem {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'playlist_id', type: 'uuid' })
  playlistId!: string;

  @ManyToOne(() => Playlist, (playlist) => playlist.items, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'playlist_id' })
  playlist!: Playlist;

  /**
   * The Composition this item plays — the content unit since Phase 3 and
   * the only content reference since Phase 7 (the legacy `design_id`
   * column was dropped by migration 1718200000000). Nullable only for the
   * vanishingly-rare not-yet-resolved legacy row; the resolver skips a
   * null-composition item.
   */
  @Column({ name: 'composition_id', type: 'uuid', nullable: true })
  compositionId!: string | null;

  @ManyToOne(() => Composition, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'composition_id' })
  composition!: Composition | null;

  @Column({ type: 'int' })
  position!: number;

  @Column({
    name: 'duration_seconds_override',
    type: 'int',
    nullable: true,
  })
  durationSecondsOverride!: number | null;

  @Column({ name: 'transition_override', type: 'jsonb', nullable: true })
  transitionOverride!: TransitionConfig | null;

  /**
   * Per-item advance policy (PLAYLIST ADVANCE CONDITIONS). `null` ⇒ legacy
   * behaviour: advance after the resolved duration. See
   * {@link PlaylistItemAdvance}. Stored as JSONB alongside
   * `transition_override` so the shape can extend without DDL.
   */
  @Column({ name: 'advance', type: 'jsonb', nullable: true })
  advance!: PlaylistItemAdvance | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
