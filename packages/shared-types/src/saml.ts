/**
 * SAML 2.0 SSO domain types shared between the API and the web
 * dashboard.
 *
 * Each enterprise organization can connect its own identity provider
 * (Okta, Azure AD / Microsoft Entra, OneLogin, …) so its users sign in
 * with corporate credentials. The connection is **per-organization** —
 * unlike the env-configured OAuth providers (Google, GitHub, Microsoft,
 * Odoo), every SAML connection is a DB row owned by exactly one org.
 *
 * Flow: SP-initiated. The user hits
 * `GET /v1/auth/saml/<orgSlug>/login`, the API redirects the browser
 * to the org's IdP, the IdP authenticates and POSTs a signed SAML
 * assertion back to the Assertion Consumer Service
 * (`POST /v1/auth/saml/<orgSlug>/acs`). The API verifies the assertion
 * signature (via `@node-saml/passport-saml`), JIT-provisions the user
 * into the connection's organization, and mints a normal Vewport
 * session.
 *
 * SAML SSO is gated to the BUSINESS and ENTERPRISE plans — enabling a
 * connection on a lower-tier org is rejected by the API.
 */

import { OrgRole } from './enums';

/**
 * The subset of {@link OrgRole} a SAML-provisioned (JIT) user may be
 * granted. `OWNER` is deliberately excluded — ownership is a billing /
 * account-control role and must never be handed out automatically by an
 * external IdP. The API DTO enforces this same restriction.
 */
export const SAML_JIT_ROLES: readonly OrgRole[] = [
  OrgRole.VIEWER,
  OrgRole.EDITOR,
  OrgRole.ADMIN,
] as const;

/** The org plans on which a SAML connection may be enabled. */
export const SAML_ELIGIBLE_PLANS = ['business', 'enterprise'] as const;

/**
 * A per-organization SAML connection as returned by
 * `GET /v1/auth/saml/connection`.
 *
 * The `idpCertificate` (the IdP's public x509 signing certificate) is
 * not secret — it is the public half of the IdP signing key and is
 * required by the org admin to verify the connection — so it is
 * returned in full. There is no SP-side private key material in this
 * shape: signature *verification* needs only the IdP's public cert, and
 * v1 does not sign SP-originated AuthnRequests.
 */
export interface SamlConnection {
  /** Connection id (UUID). */
  id: string;
  /** Owning organization id (UUID). Exactly one connection per org. */
  organizationId: string;
  /** Whether SP-initiated SAML login is currently active for this org. */
  enabled: boolean;
  /** The IdP's entity ID / issuer (the `Issuer` of inbound assertions). */
  idpEntityId: string;
  /** The IdP's SSO login URL the browser is redirected to (entryPoint). */
  idpSsoUrl: string;
  /** The IdP's public x509 signing certificate (PEM). */
  idpCertificate: string;
  /** Role granted to JIT-provisioned users (never `OWNER`). */
  defaultRole: OrgRole;
  /** ISO-8601 timestamp the connection was created. */
  createdAt: string;
  /** ISO-8601 timestamp the connection was last updated. */
  updatedAt: string;
}

/**
 * The SP-side (Service Provider) coordinates the customer's IdP admin
 * needs to register Vewport as a relying party. All three values
 * are derived from the API base URL + the org slug; none are secret.
 */
export interface SamlServiceProviderInfo {
  /** SP entity ID — identifies Vewport to the IdP. */
  entityId: string;
  /** Assertion Consumer Service URL — where the IdP POSTs assertions. */
  acsUrl: string;
  /** SP metadata URL — an XML descriptor the IdP can import. */
  metadataUrl: string;
  /** The org slug used to build the URLs above. */
  orgSlug: string;
}

/**
 * Response envelope for `GET /v1/auth/saml/connection`.
 *
 * `connection` is `null` when the org has never configured SAML.
 * `serviceProvider` is always present so the settings UI can show the
 * ACS / metadata / entity-id values the customer must paste into their
 * IdP even before a connection row exists.
 */
export interface SamlConnectionResponse {
  /** The org's connection, or `null` if none has been configured. */
  connection: SamlConnection | null;
  /** SP-side coordinates for the customer's IdP admin. */
  serviceProvider: SamlServiceProviderInfo;
  /**
   * Whether the org's plan permits enabling SAML (BUSINESS / ENTERPRISE).
   * The UI shows an upgrade-gated state when this is `false`.
   */
  planEligible: boolean;
}

/**
 * Body for `PUT /v1/auth/saml/connection` — creates the connection if
 * none exists, otherwise updates it. Mirrors the API-side
 * `SamlConnectionDto`.
 */
export interface UpsertSamlConnectionRequest {
  /** Whether SP-initiated SAML login is active. */
  enabled: boolean;
  /** The IdP's entity ID / issuer. */
  idpEntityId: string;
  /** The IdP's SSO login URL (must be an http(s) URL). */
  idpSsoUrl: string;
  /** The IdP's public x509 signing certificate (PEM, non-empty). */
  idpCertificate: string;
  /** Role for JIT-provisioned users — `viewer`, `editor`, or `admin`. */
  defaultRole: OrgRole;
}
