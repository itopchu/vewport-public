import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * One stored one-time TOTP recovery code: a sha256 hash (never plaintext)
 * plus the instant it was consumed (null = still usable). Mirrors the tenant
 * `users.totp_recovery_codes` shape so the shared `totp` helpers apply verbatim.
 */
export interface AdminTotpRecoveryCode {
  hash: string;
  usedAt: string | null;
}

/**
 * A PLATFORM-ADMIN identity — deliberately a SEPARATE table from tenant
 * `users`. Admin accounts never overlap with customer accounts: they have
 * their own credentials, their own TOTP, their own sessions
 * (`admin_refresh_tokens`), and tokens signed with a different secret. The
 * only way to mint the first one is the `seed-admin` script; further admins
 * are created from within the console by an existing admin.
 */
@Entity('admin_users')
export class AdminUser {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 255, unique: true })
  email!: string;

  @Column({ name: 'password_hash', type: 'varchar', length: 255 })
  passwordHash!: string;

  @Column({ name: 'display_name', type: 'varchar', length: 120 })
  displayName!: string;

  /** A disabled admin cannot authenticate; its live sessions are revoked. */
  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive!: boolean;

  /**
   * TOTP seed — SecretCipher `v1:` envelope, same sealing helpers as the
   * tenant `users.totp_secret` (migration 1723800000000); legacy plaintext
   * rows keep verifying via the `readTotpSecret` fallback.
   */
  @Column({ name: 'totp_secret', type: 'text', nullable: true })
  totpSecret!: string | null;

  @Column({ name: 'totp_enabled', type: 'boolean', default: false })
  totpEnabled!: boolean;

  @Column({ name: 'totp_recovery_codes', type: 'jsonb', nullable: true })
  totpRecoveryCodes!: AdminTotpRecoveryCode[] | null;

  /**
   * Session generation. A password change, TOTP reset, or forced sign-out
   * bumps this, instantly invalidating every previously-minted access token
   * (the strategy compares the token's `tokenVersion` against this).
   */
  @Column({ name: 'token_version', type: 'integer', default: 0 })
  tokenVersion!: number;

  @Column({ name: 'last_login_at', type: 'timestamptz', nullable: true })
  lastLoginAt!: Date | null;

  /** Consecutive failed password attempts; reset to 0 on a clean login. */
  @Column({ name: 'failed_login_count', type: 'integer', default: 0 })
  failedLoginCount!: number;

  /** When set and in the future, login is refused (brute-force lockout). */
  @Column({ name: 'locked_until', type: 'timestamptz', nullable: true })
  lockedUntil!: Date | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;
}
