import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from './user.entity';

/**
 * One retired bcrypt digest of a password this user previously held.
 *
 * Rows hold the SAME irreversible artefact as `users.password_hash` — a bcrypt
 * digest at the shared cost factor — and never plaintext, never a reversible
 * encoding. The table exists solely so a password-set path can refuse a
 * password the account has recently used; nothing reads it to authenticate.
 *
 * Retention is capped at PASSWORD_HISTORY_LIMIT rows per user
 * (`PasswordHistoryService.recordPrevious` prunes on every write), because the
 * reuse check costs one bcrypt comparison per retained row and an unbounded
 * table would turn a password change into a CPU amplification vector.
 *
 * Lifecycle: the FK is ON DELETE CASCADE for hard deletes, and the account
 * anonymisation path purges explicitly (a tombstoned user keeps its row, so a
 * cascade never fires there) — see `AccountDeletionService.anonymizeUser`.
 */
@Entity('password_history')
export class PasswordHistory {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'password_hash', type: 'varchar', length: 255 })
  passwordHash!: string;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;
}
