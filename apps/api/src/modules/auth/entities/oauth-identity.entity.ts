import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';

/**
 * A federated provider identity bound to a local user (R-002).
 *
 * Vewport historically merged an OAuth sign-in onto a local account by
 * EMAIL alone, which is unsafe the moment an IdP can assert an address it
 * has not verified (GitHub public profile, Microsoft personal MSA). This
 * table stores the provider's STABLE subject id — `(provider, subject_id)`
 * UNIQUE — so a returning federated user is matched by identity, not by a
 * mutable email, and a provider-asserted email can never reach someone
 * else's account. An email-only match is allowed only as an explicit link
 * of a VERIFIED address (see `AuthService.findOrCreateOAuthUser`).
 *
 * Rows cascade-delete with their owning user.
 */
@Entity('oauth_identities')
@Unique('UQ_oauth_identities_provider_subject', ['provider', 'subjectId'])
export class OAuthIdentity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Owning local user. Cascade-deletes with the user. */
  @Index('IDX_oauth_identities_user')
  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** Provider key — `google` | `apple` | `github` | `microsoft` | `odoo`. */
  @Column({ type: 'varchar', length: 32 })
  provider!: string;

  /** The provider's stable, opaque subject id (OIDC `sub` / profile id). */
  @Column({ name: 'subject_id', type: 'varchar', length: 255 })
  subjectId!: string;

  /** The email asserted at link time (audit only; matching is by subject). */
  @Column({ type: 'varchar', length: 320, nullable: true })
  email!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
