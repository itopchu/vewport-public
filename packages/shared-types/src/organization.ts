/**
 * Organization "business account" profile — the company/billing identity an org
 * owner can fill in for invoicing, tax compliance, and audience segmentation.
 *
 * Stored as a single nullable JSONB column (`organizations.business_profile`) so
 * the whole profile is one additive column with no per-field migration. Every
 * field is independently nullable: a partial profile is valid, and a brand-new
 * org reads back `businessProfile: null` until the owner saves one.
 *
 * Keep this file in lockstep with:
 *  - apps/api  · Organization entity (`business_profile` column) + the
 *    BusinessProfileDto on UpdateOrganizationDto + OrganizationDetailDto
 *  - apps/web  · BusinessProfileCard + organizations-api `UpdateOrganizationPayload`
 *  - docs/FEATURE_MAP.md · Organizations row (Rule 11)
 */

import type { JoinRequestStatus, OrgRole } from './enums';
import type { AuthOrganization } from './auth';

/**
 * Coarse company-size buckets surfaced in the business-profile picker. Stored
 * verbatim as a string in `businessProfile.companySize`, so adding a bucket is
 * additive (no migration) — but the DTO's `@IsIn` guard and the web Select must
 * be updated together to accept/offer it.
 */
export type OrganizationCompanySize =
  | '1-10'
  | '11-50'
  | '51-200'
  | '201-1000'
  | '1000+';

/** The allowed company-size values as a runtime array (for `@IsIn` + the UI). */
export const ORGANIZATION_COMPANY_SIZES: ReadonlyArray<OrganizationCompanySize> =
  ['1-10', '11-50', '51-200', '201-1000', '1000+'];

/**
 * Org-level pairing security settings (pairing-redesign P2.3). The single
 * cross-boundary source of truth for the pairing kill-switch — mirrored by:
 *  - apps/api · Organization entity (`disable_self_service_pairing` column),
 *    UpdateOrganizationDto (OWNER-only toggle) + OrganizationDetailDto (GET).
 *  - apps/web · OrganizationDetail + UpdateOrganizationPayload mirrors.
 *  - docs/FEATURE_MAP.md · Screens & pairing row (Rule 11).
 *
 * `disableSelfServicePairing` (revised by ADR 175): the org-wide pairing-lock
 * DEFAULT. When true, generating a pairing code or binding / confirming a
 * device is refused with 403 for EVERY dashboard role — ADR 175 removed the
 * former "restrict pairing to owners" arm (only a platform SUPER_ADMIN
 * bypasses; the OWNER lifts the lock instead of bypassing it). A screen can
 * override the default via its tri-state `pairingLocked`
 * (`PATCH /v1/screens/:id`, OWNER-only): screen true/false wins, null
 * inherits. Defaults to `false`, which is the value on every pre-existing org
 * — backward-compatible (nothing changes until an OWNER turns it on).
 *
 * `disconnectPinRequired` (pairing-redesign P2.4): true when the org has set an
 * optional "disconnect PIN" — a 4..8 digit code the on-device disconnect button
 * must collect (and the server verify) before a screen will unpair. Only the
 * boolean PRESENCE flag is ever exposed; the PIN's bcrypt hash lives solely on
 * `organizations.disconnect_pin_hash` and the plaintext is never stored, logged,
 * or returned. Defaults to `false` (no PIN ⇒ the on-device button unpairs
 * immediately, exactly as before — dark by default). Set/cleared OWNER-only via
 * `PATCH /v1/organizations/me` (`disconnectPin`). This is the org-level
 * DEFAULT: a per-screen PIN override (`screens.disconnect_pin_hash`, ADR 175)
 * takes precedence for that screen when set.
 */
export interface OrganizationPairingSettings {
  /**
   * Org-wide pairing-lock default (ADR 175): when true, self-service pairing
   * is refused for every dashboard role unless a screen explicitly overrides
   * via `pairingLocked: false`. Default false.
   */
  disableSelfServicePairing: boolean;
  /**
   * When true, the org has an active disconnect PIN: the on-device disconnect
   * button must collect the PIN and the server must verify it before unpairing.
   * Default false. Never carries the PIN or its hash — presence only.
   */
  disconnectPinRequired: boolean;
}

/**
 * Body of `POST /v1/player/verify-disconnect-pin` (pairing-redesign P2.4). An
 * authenticated screen (device token) submits the operator-entered PIN over TLS;
 * the server bcrypt-compares it against the EFFECTIVE stored
 * `disconnect_pin_hash` — the screen's own override when set, else the org's
 * (ADR 175). The plaintext PIN is NEVER persisted by the player — it is
 * collected, posted, and discarded.
 */
export interface VerifyDisconnectPinRequest {
  /** The operator-entered PIN (4..8 digits) to verify. */
  pin: string;
}

/**
 * Response of `POST /v1/player/verify-disconnect-pin`. `ok:true` (HTTP 200) means
 * the player may proceed with the disconnect. A wrong PIN is HTTP 403 (the player
 * never receives `ok:false`); a screen with NO effective PIN (neither its own
 * override nor an org PIN) returns `ok:true` as a no-op so a stale
 * `disconnectPinRequired` flag on the device can never strand a screen (the
 * gate degrades to "nothing to gate").
 */
export interface VerifyDisconnectPinResponse {
  ok: true;
}

/**
 * The org's business/company account identity. All fields are nullable — the
 * owner may fill in any subset. Persisted on `organizations.business_profile`.
 */
export interface OrganizationBusinessProfile {
  /** Where invoices/receipts are sent. May differ from the owner's login email. */
  billingEmail: string | null;
  /** VAT / tax registration id (e.g. an EU VAT number). Free-form string. */
  vatId: string | null;
  /** Registered legal entity name, if it differs from the display name. */
  legalName: string | null;
  /** Self-reported industry / sector (free-form). */
  industry: string | null;
  /** Coarse company-size bucket. */
  companySize: OrganizationCompanySize | null;
  /** Business postal address. */
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  postalCode: string | null;
  /** Country (free-form or ISO name/code — not constrained). */
  country: string | null;
}

// ---------------------------------------------------------------------------
// Verified email domains
// ---------------------------------------------------------------------------

/**
 * A domain an organization has claimed, and possibly proven it controls.
 *
 * SECURITY: a verified domain is what authorizes an organization's identity
 * provider to vouch for a person. SAML JIT provisioning refuses to create a
 * user, or link an existing non-member, unless the org has proven DNS control
 * of that email's domain — see the API's `OrganizationDomain` entity for the
 * cross-tenant account-takeover this closes. `verified` false confers NOTHING.
 *
 * `verificationToken` is a challenge to publish in public DNS, not a
 * credential: holding it verifies nothing, and publishing it is only possible
 * for someone who already controls the zone.
 */
export interface OrganizationDomainResponse {
  id: string;
  /** Bare, lowercased domain — `acme.com`. */
  domain: string;
  /** True once DNS ownership has been proven. Only then does it confer authority. */
  verified: boolean;
  /** When ownership was proven, or null while pending. */
  verifiedAt: string | null;
  /** DNS host at which the TXT record must be published. */
  verificationHost: string;
  /** Exact TXT record value to publish. */
  verificationToken: string;
  createdAt: string;
}

/** Body of `POST /v1/organizations/me/domains`. */
export interface AddOrganizationDomainRequest {
  /** Bare domain, e.g. `acme.com`. An email address or URL is reduced to its domain. */
  domain: string;
}

// ---------------------------------------------------------------------------
// Domain access policy (ADR 176) — invite/accept allow/block lists
// ---------------------------------------------------------------------------

/**
 * Org-wide invitation access-policy mode (`organizations.domain_access_mode`,
 * ADR 176). Gates ONLY the two membership-adding invitation paths —
 * `POST /v1/organizations/me/members/invite` and invite ACCEPT — never
 * registration, OAuth org-assignment, or SAML JIT (which has its own
 * verified-domain gate, SECURITY.md I-21).
 *
 *  - `off` (default, and the value on every pre-existing org): no restriction.
 *  - `allowlist`: an invitee is allowed only when their email domain is a
 *    VERIFIED org domain, or their email/domain matches an `allow` rule.
 *  - `blocklist`: an invitee is refused when their email/domain matches a
 *    `block` rule; everyone else is allowed.
 *
 * ACTIVATION GATE: both modes are INERT (allow-all) while the org has ZERO
 * verified domains — the policy only arms once the org has proven ownership of
 * at least one domain. A refused invite/accept is 403 `DOMAIN_POLICY_BLOCKED`.
 */
export type DomainAccessMode = 'off' | 'allowlist' | 'blocklist';

/** The allowed access-policy modes as a runtime array (for `@IsIn` + the UI). */
export const DOMAIN_ACCESS_MODES: ReadonlyArray<DomainAccessMode> = [
  'off',
  'allowlist',
  'blocklist',
];

/** Which list an access rule belongs to. */
export type OrganizationAccessRuleKind = 'allow' | 'block';

/** The allowed rule kinds as a runtime array (for `@IsIn` + the UI). */
export const ORGANIZATION_ACCESS_RULE_KINDS: ReadonlyArray<OrganizationAccessRuleKind> =
  ['allow', 'block'];

/** 403 error code when an invite or accept is refused by the domain access policy. */
export const DOMAIN_POLICY_BLOCKED_CODE = 'DOMAIN_POLICY_BLOCKED' as const;

/** 403 body for {@link DOMAIN_POLICY_BLOCKED_CODE}. */
export interface DomainPolicyBlockedError {
  code: typeof DOMAIN_POLICY_BLOCKED_CODE;
  message: string;
}

/**
 * One allow/block entry (`organization_access_rules`). `pattern` is stored
 * LOWERCASE: containing `@` it is an exact email (`ceo@partner.com`), otherwise
 * a bare domain (`partner.com`) matching every address at that domain.
 */
export interface OrganizationAccessRuleResponse {
  id: string;
  rule: OrganizationAccessRuleKind;
  pattern: string;
  createdAt: string;
}

/** Response of `GET /v1/organizations/me/access-policy`. */
export interface OrganizationAccessPolicyResponse {
  mode: DomainAccessMode;
  /** True when the org has ≥1 VERIFIED domain — i.e. the policy can arm at all. */
  armed: boolean;
  rules: OrganizationAccessRuleResponse[];
}

/** Body of `PATCH /v1/organizations/me/access-policy`. */
export interface UpdateDomainAccessModeRequest {
  mode: DomainAccessMode;
}

/** Body of `POST /v1/organizations/me/access-policy/rules`. */
export interface AddOrganizationAccessRuleRequest {
  rule: OrganizationAccessRuleKind;
  /** Exact email (contains `@`) or bare domain. Normalized to lowercase server-side. */
  pattern: string;
}

// ── ADR 182 (GitHub-model membership) — cross-org invitation inbox + join requests ──

/**
 * One pending cross-org invitation as returned by `GET /v1/invitations/me` —
 * every org the AUTHENTICATED caller has an outstanding invite to. Distinct
 * from `PendingInvitationListItemDto` (an admin's view of a single org's
 * outbox): this is the invitee's own inbox and names the org, not the invitee.
 */
export interface MyInvitationListItem {
  id: string;
  organizationId: string;
  organizationName: string;
  role: OrgRole;
  /** Display name of the inviter (first + last), or their email when blank. */
  invitedByName: string;
  invitedAt: string;
  expiresAt: string;
}

/**
 * An organization the caller could request to join (`GET /v1/organizations/discoverable`)
 * — its VERIFIED domain matches the caller's VERIFIED email domain, its access
 * policy admits the caller, and the caller is not already a member and has no
 * pending invite/request.
 */
export interface DiscoverableOrganization {
  id: string;
  name: string;
  logoUrl: string | null;
  memberCount: number;
}

/**
 * Result of accepting a cross-org invitation (`POST /v1/invitations/:id/accept`).
 * Returns the id of the org just joined plus the caller's refreshed org list so
 * the client can merge it into the auth store and switch into the new workspace
 * without a separate session refetch.
 */
export interface AcceptInvitationResult {
  joinedOrganizationId: string;
  organizations: AuthOrganization[];
}

/** One admin-facing pending join request row. */
export interface JoinRequestListItem {
  id: string;
  organizationId: string;
  userId: string;
  email: string;
  /** Requester display name (first + last), or their email when blank. */
  requesterName: string;
  status: JoinRequestStatus;
  createdAt: string;
  decidedAt: string | null;
}
