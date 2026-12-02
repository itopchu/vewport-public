import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Screen } from './screen.entity';

/**
 * TypeORM entity for the `screen_heartbeats` append-only trail — see migration
 * `1715300000000-ScreenHeartbeats`. Produced by `ScreensGateway.onHeartbeat`
 * as a fire-and-forget insert, consumed by `AnalyticsService.screenUptime`
 * and pruned to a 7-day window by `HeartbeatRetentionService`.
 *
 * Naming: the class is `ScreenHeartbeat` scoped to this module; the
 * same-named DTO in `@vewport/shared-types` describes the WS payload
 * shape and is intentionally distinct — the DTO is the on-wire envelope,
 * this class is the row we persist for analytics.
 */
@Entity('screen_heartbeats')
@Index('IDX_screen_heartbeats_screen_received_at', ['screenId', 'receivedAt'])
export class ScreenHeartbeat {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'screen_id', type: 'uuid' })
  screenId!: string;

  @CreateDateColumn({ name: 'received_at', type: 'timestamptz' })
  receivedAt!: Date;

  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  metadata!: Record<string, unknown>;

  @ManyToOne(() => Screen, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'screen_id' })
  screen?: Screen;
}
