import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';

/**
 * One row per (user, device-fingerprint) that has been warned about by the
 * new-sign-in alert. Exists purely as the rate-limit ledger: without it, a user
 * on a mobile carrier that rotates them across network prefixes would be
 * emailed on every single sign-in.
 *
 * Deliberately stores ONLY the opaque fingerprint digest — never the raw
 * user-agent or IP. Those already live on `refresh_tokens` (where the user can
 * see them in the session list); duplicating them here would widen the PII
 * surface for no gain.
 */
@Entity('login_alerts')
@Unique('uq_login_alerts_user_fingerprint', ['userId', 'fingerprint'])
export class LoginAlert {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** SHA-256 of the coarse (browser, os, device, network-prefix) tuple. */
  @Column({ name: 'fingerprint', type: 'varchar', length: 64 })
  fingerprint!: string;

  /** When the most recent alert for this pair was dispatched. */
  @Index()
  @Column({ name: 'last_sent_at', type: 'timestamptz' })
  lastSentAt!: Date;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;
}
