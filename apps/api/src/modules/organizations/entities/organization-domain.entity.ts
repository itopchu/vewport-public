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
 * A DNS-verified email domain owned by an organization
 * (`organization_domains`).
 *
 * SECURITY (P0, 2026-07-19) — this table is the trust anchor that makes
 * federated JIT provisioning safe. It exists because of a live cross-tenant
 * account-takeover hole:
 *
 *   `SamlService.findOrCreateSamlUser` resolved the asserted email against the
 *   ENTIRE users table with no organization predicate, and the ACS handler then
 *   minted a full session for whatever row came back. Meanwhile the trust anchor
 *   that authenticates the assertion — `saml_connections.idp_certificate` — is
 *   tenant-supplied data any OWNER/ADMIN can write. So the cost of taking over
 *   any account on the platform was one free signup: register an org, point its
 *   SAML connection at a certificate you control, self-sign an assertion
 *   asserting the victim's email, and receive a session as them.
 *
 * The structural fix: an IdP may only vouch for an email whose domain its org
 * has PROVEN it controls. Proof is a DNS TXT record — the same mechanism every
 * comparable product uses — because it is the only check that cannot be
 * satisfied from inside the application by the attacker.
 *
 * Consequences that must not be "simplified" away later:
 *  - A row is only trustworthy when `verifiedAt` is non-null. A pending row
 *    grants NOTHING; it is an unproven claim. Never treat presence as proof.
 *  - `domain` is UNIQUE globally, not per-org. Two orgs cannot both hold
 *    `acme.com` — otherwise org B could verify a domain org A already owns and
 *    reopen the takeover against A's users. First org to verify wins; a second
 *    org attempting the same domain is refused.
 *  - Deleting a verified row immediately revokes the org's ability to
 *    JIT-provision or link users at that domain.
 *
 * Domains cascade-delete with the owning organization.
 */
@Entity('organization_domains')
export class OrganizationDomain {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Owning organization. Indexed for the per-org list query. */
  @Index()
  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @ManyToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization?: Organization;

  /**
   * The bare, lowercased domain — `acme.com`, never `@acme.com`, a URL, or a
   * subdomain wildcard. UNIQUE across ALL organizations; see the class docblock
   * for why per-org uniqueness would be a security hole rather than a nicety.
   */
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 253 })
  domain!: string;

  /**
   * The value the org must publish as a DNS TXT record at
   * `_vewport-verification.<domain>`. Random, unguessable, and stable across
   * verification attempts so a slow DNS propagation does not invalidate it.
   */
  @Column({ name: 'verification_token', type: 'varchar', length: 128 })
  verificationToken!: string;

  /**
   * When DNS ownership was last proven. NULL means UNPROVEN — the row confers
   * no authority whatsoever. Every authorization check reads this field, never
   * the mere existence of the row.
   */
  @Column({ name: 'verified_at', type: 'timestamptz', nullable: true })
  verifiedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
