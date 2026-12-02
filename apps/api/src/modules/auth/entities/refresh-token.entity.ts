import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';

/**
 * Why a refresh row stopped being usable.
 *
 * This exists to separate two states that both set `revoked_at` but mean
 * OPPOSITE things when the token is later presented:
 *
 *  - ROTATED — the row was CONSUMED by a successful refresh. The holder was
 *    handed a replacement. Seeing this token again means two parties hold the
 *    same credential, i.e. one of them copied it. That is theft evidence and
 *    MUST still trigger `revokeAllForUser`.
 *  - everything else — the row was DELIBERATELY revoked while it was still
 *    live (sign-out, "sign out this device", "sign out other devices",
 *    account-wide revocation). Its holder was never handed a replacement, so
 *    their client naturally retries with the token it still has. That is the
 *    expected consequence of the revocation, not evidence of a second holder,
 *    and it must NOT cascade into revoking the sessions that were kept.
 *
 * Collapsing these back into a single boolean re-introduces the bug where
 * "sign out my other device" signed the user out of every device including the
 * one in their hand — the ejected device's next silent refresh tripped reuse
 * detection. Co-located with the entity because it is the domain of exactly
 * one column.
 */
export enum RefreshTokenRevocationReason {
  /** Consumed by a successful rotation. The ONLY value that arms reuse detection. */
  ROTATED = 'rotated',
  /** The holder signed this session out (`POST /auth/logout`). */
  LOGOUT = 'logout',
  /** The owner revoked this session from the device list. */
  REVOKED_BY_USER = 'revoked-by-user',
  /** Swept by "sign out other devices". */
  REVOKED_OTHERS = 'revoked-others',
  /**
   * Swept by an account-wide revocation — password change/reset, 2FA change,
   * ban, account deletion, or a genuine reuse detection. Also the value the
   * migration backfills onto pre-existing revoked rows that were provably not
   * rotations (`replaced_by_id IS NULL`), which cannot be attributed more
   * finely after the fact.
   */
  REVOKED_ALL = 'revoked-all',
}

@Entity('refresh_tokens')
export class RefreshToken {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Index({ unique: true })
  @Column({ name: 'token_hash', length: 128, unique: true })
  tokenHash!: string;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;

  /**
   * Why this row was revoked. NULL while the row is live, and also on any row
   * revoked by an API instance that predates this column (only possible during
   * a rolling deploy — the migration backfills every row that existed before
   * it ran). Readers MUST treat a NULL on a revoked row as {@link
   * RefreshTokenRevocationReason.ROTATED}: that is the value which keeps the
   * stronger control armed, so an ambiguous row fails toward reuse detection.
   */
  @Column({ name: 'revoked_reason', type: 'varchar', length: 32, nullable: true })
  revokedReason!: RefreshTokenRevocationReason | null;

  @Column({ name: 'replaced_by_id', type: 'uuid', nullable: true })
  replacedById!: string | null;

  /**
   * When the SESSION behind this row began — carried forward unchanged across
   * every rotation, so the sign-in instant survives even though the row itself
   * is replaced on each refresh.
   *
   * NULL means "this row IS the origin" (a fresh sign-in, or a row created
   * before this column shipped); readers fall back to `createdAt`. Storing it
   * is what lets `listSessions` answer from the ACTIVE rows alone instead of
   * loading every row a user has ever held and walking `replaced_by_id`
   * backwards — an unbounded read behind an authenticated endpoint.
   */
  @Column({ name: 'chain_started_at', type: 'timestamptz', nullable: true })
  chainStartedAt!: Date | null;

  @Column({ name: 'user_agent', type: 'varchar', length: 512, nullable: true })
  userAgent!: string | null;

  @Column({ name: 'ip_address', type: 'varchar', length: 64, nullable: true })
  ipAddress!: string | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;
}
