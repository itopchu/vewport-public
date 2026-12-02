import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  OneToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { OrgRole } from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';

/**
 * A per-organization SAML 2.0 SSO connection (`saml_connections` table).
 *
 * Each enterprise customer connects its own identity provider (Okta,
 * Azure AD / Microsoft Entra, OneLogin, …). Unlike the env-configured
 * OAuth providers (Google, GitHub, Microsoft, Odoo) — which are global
 * to the deployment — a SAML connection is a DB row owned by exactly
 * one organization, so `organizationId` carries a UNIQUE index.
 *
 * Stored fields are the three coordinates `@node-saml/passport-saml`
 * needs to validate an inbound assertion:
 *  - `idpEntityId`  — the IdP's issuer; the expected `Issuer` of a
 *    SAML response.
 *  - `idpSsoUrl`    — the IdP's SSO login URL the browser is redirected
 *    to (passport's `entryPoint`).
 *  - `idpCertificate` — the IdP's public x509 signing certificate (PEM)
 *    used to verify the assertion signature (passport's `idpCert`).
 *
 * The certificate is the *public* half of the IdP signing key — it is
 * not secret material — so it is safely returned to org admins. There
 * is no SP-side private key here: signature *verification* needs only
 * the IdP's public cert, and v1 does not sign SP-originated
 * AuthnRequests.
 *
 * The connection cascade-deletes with its owning organization.
 */
@Entity('saml_connections')
export class SamlConnection {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /**
   * Owning organization. UNIQUE — an org may have at most one SAML
   * connection. The login path resolves a connection from an org slug,
   * so a 1:1 relationship keeps that lookup unambiguous.
   */
  @Index({ unique: true })
  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  /** Whether SP-initiated SAML login is currently active for this org. */
  @Column({ type: 'boolean', default: false })
  enabled!: boolean;

  /** The IdP's entity ID / issuer (the `Issuer` of inbound assertions). */
  @Column({ name: 'idp_entity_id', type: 'varchar', length: 1024 })
  idpEntityId!: string;

  /** The IdP's SSO login URL the browser is redirected to (entryPoint). */
  @Column({ name: 'idp_sso_url', type: 'varchar', length: 2048 })
  idpSsoUrl!: string;

  /** The IdP's public x509 signing certificate (PEM). */
  @Column({ name: 'idp_certificate', type: 'text' })
  idpCertificate!: string;

  /**
   * Role granted to JIT-provisioned users. Defaults to `viewer` — the
   * least-privilege role — and is constrained to viewer/editor/admin by
   * the request DTO (`OWNER` is never assignable via SSO).
   */
  @Column({
    name: 'default_role',
    type: 'enum',
    enum: OrgRole,
    default: OrgRole.VIEWER,
  })
  defaultRole!: OrgRole;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @OneToOne(() => Organization, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization!: Organization;
}
