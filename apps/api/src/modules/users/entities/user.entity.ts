import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { SystemRole } from '@vewport/shared-types';
import type {
  EmailPreferences,
  MarketingConsentSource,
} from '@vewport/shared-types';
import { Membership } from '../../organizations/entities/membership.entity';

@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index({ unique: true })
  @Column({ length: 255, unique: true })
  email!: string;

  @Column({ name: 'password_hash', length: 255 })
  passwordHash!: string;

  @Column({ name: 'first_name', length: 100 })
  firstName!: string;

  @Column({ name: 'last_name', length: 100 })
  lastName!: string;

  @Column({ name: 'avatar_url', type: 'varchar', length: 1024, nullable: true })
  avatarUrl!: string | null;

  @Column({ name: 'email_verified', type: 'boolean', default: false })
  emailVerified!: boolean;

  @Column({
    name: 'system_role',
    type: 'enum',
    enum: SystemRole,
    default: SystemRole.USER,
  })
  systemRole!: SystemRole;

  @Column({ name: 'last_login_at', type: 'timestamptz', nullable: true })
  lastLoginAt!: Date | null;

  @Column({
    name: 'password_reset_token_hash',
    type: 'varchar',
    length: 128,
    nullable: true,
  })
  passwordResetTokenHash!: string | null;

  @Column({
    name: 'password_reset_expires_at',
    type: 'timestamptz',
    nullable: true,
  })
  passwordResetExpiresAt!: Date | null;

  @Column({
    name: 'email_verification_token_hash',
    type: 'varchar',
    length: 128,
    nullable: true,
  })
  emailVerificationTokenHash!: string | null;

  @Column({
    name: 'email_verification_expires_at',
    type: 'timestamptz',
    nullable: true,
  })
  emailVerificationExpiresAt!: Date | null;

  /**
   * RFC-6238 TOTP seed, stored as a SecretCipher `v1:` AES-256-GCM envelope
   * (sealed via `sealTotpSecret`; encrypted at rest since migration
   * 1723800000000). Legacy rows may still hold the bare base32 seed — reads
   * fall back via `readTotpSecret`. `text` because the envelope outgrows the
   * old varchar(64).
   */
  @Column({ name: 'totp_secret', type: 'text', nullable: true })
  totpSecret!: string | null;

  @Column({ name: 'totp_enabled', type: 'boolean', default: false })
  totpEnabled!: boolean;

  /**
   * One-time recovery codes (sha256 hashes; plaintext shown to the user
   * exactly once at enrollment). Each entry is consumed by stamping
   * `usedAt`. Null until 2FA is activated.
   */
  @Column({ name: 'totp_recovery_codes', type: 'jsonb', nullable: true })
  totpRecoveryCodes!: Array<{ hash: string; usedAt: string | null }> | null;

  // Marketing-email consent & preferences (migration 1719800000000). The user
  // is the GDPR data subject, so consent lives here, not on the organization.
  // Transactional email (verification, reset, invites, security, account/billing
  // status) is never gated by any of these.

  /** When the user opted into marketing/lifecycle email, or NULL if never. */
  @Column({ name: 'marketing_consent_at', type: 'timestamptz', nullable: true })
  marketingConsentAt!: Date | null;

  /** How that opt-in was obtained — `signup` | `preference_center` | `double_opt_in`. */
  @Column({
    name: 'marketing_consent_source',
    type: 'varchar',
    length: 40,
    nullable: true,
  })
  marketingConsentSource!: MarketingConsentSource | null;

  /** Hard opt-out instant — supersedes consent + every category toggle. */
  @Column({ name: 'marketing_unsubscribed_at', type: 'timestamptz', nullable: true })
  marketingUnsubscribedAt!: Date | null;

  /** Soft "pause all product email until" instant (the friendly snooze), or NULL. */
  @Column({
    name: 'lifecycle_email_paused_until',
    type: 'timestamptz',
    nullable: true,
  })
  lifecycleEmailPausedUntil!: Date | null;

  /** Per-category opt-in map; absent key = the category default (on once consented). */
  @Column({ name: 'email_prefs', type: 'jsonb', default: () => "'{}'::jsonb" })
  emailPrefs!: EmailPreferences;

  /**
   * Tombstone for self-service account deletion (migration 1720000000000).
   * NULL = active. When set, the row has been anonymised (PII scrubbed,
   * credentials wiped, email freed) and the auth layer refuses to issue or
   * accept any session for it — see JwtStrategy.validate + AuthService.login.
   * The row is kept (not hard-deleted) so audit/referral history and the
   * created_by_user_id foreign keys on api_keys / playlists stay valid.
   */
  @Column({ name: 'deleted_at', type: 'timestamptz', nullable: true })
  deletedAt!: Date | null;

  /**
   * True for an account created via a federated provider (Google / Apple)
   * that has not yet chosen a local password (migration 1720100000000).
   * Vewport keeps no OAuth-only accounts: the web app gates such a user to
   * /set-password until they pick one, after which this flips to false.
   */
  @Column({ name: 'must_set_password', type: 'boolean', default: false })
  mustSetPassword!: boolean;

  /**
   * Instant a HUMAN-CHOSEN password was last written to this row
   * (migration 1723600000000). NULL means no human has ever set one — the
   * account currently holds only a machine-generated placeholder hash that
   * nobody knows: an invite stub created by `MembersService.inviteNewUser`,
   * or a federated account still gated on `mustSetPassword`.
   *
   * SECURITY: this is the discriminator two flows depend on, because a row
   * carrying a password somebody chose is a row somebody can sign in as.
   *  - `acceptInvite` refuses to OVERWRITE the password of a row where this is
   *    non-null; an invitation token is authority to join an org, never
   *    authority to re-credential an established account.
   *  - `findOrCreateOAuthUser` will silently adopt a pre-existing local row
   *    only when this is NULL (nobody can be holding a password for it) or the
   *    row is `emailVerified` (the mailbox has been proven at some point).
   *
   * Read it as "someone knows a password for this account", not as an audit
   * timestamp — nothing in the product surfaces it to users.
   */
  @Column({ name: 'password_set_at', type: 'timestamptz', nullable: true })
  passwordSetAt!: Date | null;

  /**
   * Monotonic session generation (migration 1720700000000). Embedded in every
   * access-token JWT and re-checked on each request: bumping it instantly
   * invalidates ALL outstanding access tokens for the account — the access-token
   * counterpart to revoking refresh tokens. Bumped on password reset and 2FA
   * disable so a stolen token can't outlive the credential change.
   */
  @Column({ name: 'token_version', type: 'integer', default: 0 })
  tokenVersion!: number;

  /**
   * Global platform ban (migration 1721900000000). Stamped by a platform
   * admin via the staff console; while set, the auth layer refuses to issue
   * (AuthService.login) or accept (JwtStrategy.validate) ANY session for this
   * user across EVERY org — even live, unexpired access tokens stop working —
   * mirroring the `deletedAt` lockout. NULL ⇒ not banned (the default, and the
   * value on every pre-existing row). Distinct from a per-org suspension: this
   * restricts the human, not a tenant.
   */
  @Column({ name: 'disabled_at', type: 'timestamptz', nullable: true })
  disabledAt!: Date | null;

  /**
   * Staff-internal ban reason recorded with the ban. Lives in the admin
   * console + platform audit trail only; never surfaced to the banned user.
   */
  @Column({ name: 'disabled_reason', type: 'varchar', length: 1000, nullable: true })
  disabledReason!: string | null;

  /**
   * ADR 182 — the org the user last acted in (migration 1724300000000). Purely a
   * UI hint for the multi-workspace chooser: it confers NO access, and every
   * tenant-scoped request is still membership-verified by TenantGuard. No FK
   * constraint (a deleted org just leaves a dangling hint the chooser ignores).
   * NULL until the user first switches workspaces.
   */
  @Column({ name: 'last_active_org_id', type: 'uuid', nullable: true })
  lastActiveOrgId!: string | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt!: Date;

  @OneToMany(() => Membership, (m) => m.user)
  memberships!: Membership[];
}
