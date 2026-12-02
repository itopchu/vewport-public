import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { ScreenDiagnosticKind } from '@vewport/shared-types';
import { Screen } from '../../screens/entities/screen.entity';

/**
 * TypeORM entity for the `screen_diagnostics` table — see migration
 * `1715910000000-CreateScreenDiagnostics`.
 *
 * Produced by the player's diagnostics pipeline (`POST /v1/screens/:id/
 * diagnostics`), consumed by the dashboard "Recent issues" panel. The
 * service prunes the trail to the newest 50 rows per screen on every
 * insert so the table stays bounded without a background worker.
 */
@Entity('screen_diagnostics')
@Index('IDX_screen_diagnostics_screen_created_at', ['screenId', 'createdAt'])
@Index('IDX_screen_diagnostics_org_id', ['organizationId'])
export class ScreenDiagnostic {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'screen_id', type: 'uuid' })
  screenId!: string;

  @Column({
    type: 'enum',
    enum: ScreenDiagnosticKind,
    default: ScreenDiagnosticKind.UNKNOWN,
  })
  kind!: ScreenDiagnosticKind;

  @Column({ type: 'text' })
  message!: string;

  @Column({ type: 'text', nullable: true })
  stack!: string | null;

  @Column({ name: 'payload_hash', length: 128, type: 'varchar', nullable: true })
  payloadHash!: string | null;

  @Column({ name: 'user_agent', length: 512, type: 'varchar', nullable: true })
  userAgent!: string | null;

  /** true if this row is a recovery event rather than an error. */
  @Column({ type: 'boolean', default: false })
  recovered!: boolean;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @ManyToOne(() => Screen, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'screen_id' })
  screen?: Screen;
}
