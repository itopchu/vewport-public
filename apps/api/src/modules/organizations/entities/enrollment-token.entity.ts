import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Organization } from './organization.entity';

/**
 * Enrollment token — no-code screen provisioning (pairing-redesign P3.1).
 *
 * An OWNER/ADMIN mints a one-time, expiring, org-scoped enrollment token; a
 * fresh player opens a deep link carrying the PLAINTEXT token (`?enroll=<token>`)
 * and self-binds with NO on-screen code. The plaintext is shown ONCE at mint and
 * never persisted — only its SHA-256 hash is stored (mirrors `screens.token_hash`
 * / `invitations.token_hash`), so a database leak cannot reconstruct a usable
 * enrollment link.
 *
 * Lifecycle:
 *  - `expiresAt` (NOT NULL) bounds the window the token validates within.
 *  - `useCount` / `maxUses` enforce single-use (default `maxUses = 1`) or a small
 *    batch (a tech provisioning N identical screens off one link).
 *  - `usedAt` stamps the FIRST consumption (for the management list); subsequent
 *    consumptions within `maxUses` bump `useCount` but leave `usedAt` at the
 *    first.
 *  - Revoke is a hard DELETE of the row (no soft-revoke column) — the token is a
 *    provisioning convenience, not an audit artifact like an API key.
 *
 * Tenant isolation: every read/mutate is org-scoped; the FK CASCADEs on the
 * org's delete so a vanished org leaves no danling tokens.
 */
@Entity('enrollment_tokens')
@Index('idx_enrollment_tokens_org_expiry', ['organizationId', 'expiresAt'])
export class EnrollmentToken {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index('idx_enrollment_tokens_org')
  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  /**
   * Denormalized actor — the user who minted the token. Opaque (no FK to
   * `users`): the provisioning audit trail must outlive the user who minted it,
   * mirroring `recording_share_tokens.created_by_user_id`.
   */
  @Column({ name: 'created_by_user_id', type: 'uuid' })
  createdByUserId!: string;

  /**
   * SHA-256 hex of the plaintext token — NEVER the plaintext. `generateScreenToken()`
   * yields 32 random bytes → 43-char base64url; its SHA-256 hex is 64 chars.
   * `varchar(128)` matches the invitation token-hash column for headroom. Unique
   * so a hash collision (astronomically unlikely) surfaces as an insert error.
   */
  @Index('idx_enrollment_tokens_hash', { unique: true })
  @Column({ name: 'token_hash', type: 'varchar', length: 128, unique: true })
  tokenHash!: string;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  /** First-consumption stamp, or null while never used. */
  @Column({ name: 'used_at', type: 'timestamptz', nullable: true })
  usedAt!: Date | null;

  /** How many times the token may be consumed before it is exhausted. */
  @Column({ name: 'max_uses', type: 'int', default: 1 })
  maxUses!: number;

  /** Running count of successful consumptions; consumes are refused at `maxUses`. */
  @Column({ name: 'use_count', type: 'int', default: 0 })
  useCount!: number;

  /** Operator-facing label (e.g. "Lobby fleet — March rollout"), or null. */
  @Column({ type: 'varchar', length: 255, nullable: true })
  label!: string | null;

  /** Free-form provisioning hints (e.g. default name prefix, orientation). */
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  metadata!: Record<string, unknown>;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;
}
