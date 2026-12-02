import type {
  EnrollmentTokenResult,
  EnrollmentTokenSummary,
  OrgPlan,
  OrgRole,
  OrganizationBusinessProfile,
  OrganizationCompanySize,
  OrganizationPairingSettings,
} from '@vewport/shared-types';
import { ORGANIZATION_COMPANY_SIZES } from '@vewport/shared-types';
import { apiDelete, apiGet, apiPatch, apiPost } from './api-client';
import { LOCALES, LOCALE_LABELS } from '@/i18n/routing';

/**
 * Mirrors apps/api/.../dto/organization-detail.dto.ts.
 * Kept here as a local type so the web app does not depend on shared-types
 * being regenerated for every backend tweak.
 */
export interface OrganizationDetail {
  id: string;
  name: string;
  slug: string;
  plan: OrgPlan;
  role: OrgRole;
  branding: Record<string, unknown> | null;
  limits: Record<string, number>;
  timezone: string;
  locale: string;
  businessProfile: OrganizationBusinessProfile | null;
  /**
   * Pairing kill-switch (pairing-redesign P2.3). When true, only the OWNER
   * (and platform SUPER_ADMIN) may pair screens; ADMIN/EDITOR are refused
   * 403 server-side. Always present — defaults `false` on every pre-existing
   * org (backward-compatible). Mirrors `OrganizationPairingSettings`.
   */
  disableSelfServicePairing: OrganizationPairingSettings['disableSelfServicePairing'];
  /**
   * Disconnect-PIN presence flag (pairing-redesign P2.4). True when the org has
   * set a 4..8 digit disconnect PIN — the on-device disconnect button then
   * collects the PIN and the server verifies it before a screen unpairs.
   * Presence only: the PIN and its sha256 hash are NEVER exposed by the API.
   * Defaults `false` (no PIN ⇒ immediate disconnect). Mirrors
   * `OrganizationPairingSettings`.
   */
  disconnectPinRequired: OrganizationPairingSettings['disconnectPinRequired'];
  /**
   * Org-level schedule-gap default content (ADR 181 follow-up). The id of the
   * playlist a screen falls back to when it would otherwise render nothing (no
   * active schedule AND no assigned playlist). `null` when unset (blank on gap).
   * The display name is resolved from the playlists list, not returned here.
   */
  defaultContentPlaylistId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UpdateOrganizationPayload {
  name?: string;
  slug?: string;
  timezone?: string;
  locale?: string;
  businessProfile?: OrganizationBusinessProfile;
  /** Flip the pairing kill-switch. OWNER-only — the API rejects others 403. */
  disableSelfServicePairing?: OrganizationPairingSettings['disableSelfServicePairing'];
  /**
   * Set or clear the org disconnect PIN (pairing-redesign P2.4). OWNER-only —
   * the API rejects others 403. A 4..8 DIGIT string SETS the PIN (the server
   * stores only its sha256 hash); `null` (or omit `''`) CLEARS it. Omit the key
   * entirely to leave the PIN unchanged. Plaintext is sent over TLS only and is
   * never persisted by the client.
   */
  disconnectPin?: string | null;
  /**
   * Org-level schedule-gap default content (ADR 181 follow-up). OWNER-only —
   * the API rejects others 403. A playlist UUID SETS the default a screen plays
   * when nothing is scheduled and no playlist is assigned; `null` CLEARS it
   * (back to blank-on-gap). Omit the key to leave it unchanged. The API
   * validates the playlist belongs to this org.
   */
  defaultContentPlaylistId?: string | null;
}

/** Company-size buckets offered by the business-profile picker (mirrors the API). */
export const COMPANY_SIZE_OPTIONS: ReadonlyArray<OrganizationCompanySize> =
  ORGANIZATION_COMPANY_SIZES;

/** An empty business profile (all fields null) — the form's reset baseline. */
export const EMPTY_BUSINESS_PROFILE: OrganizationBusinessProfile = {
  billingEmail: null,
  vatId: null,
  legalName: null,
  industry: null,
  companySize: null,
  addressLine1: null,
  addressLine2: null,
  city: null,
  postalCode: null,
  country: null,
};

export function getCurrentOrganization(): Promise<OrganizationDetail> {
  return apiGet<OrganizationDetail>('/organizations/me/current');
}

export function updateOrganization(
  payload: UpdateOrganizationPayload,
): Promise<OrganizationDetail> {
  return apiPatch<OrganizationDetail>('/organizations/me', payload);
}

// ===========================================================================
// Enrollment tokens — no-code screen provisioning (pairing-redesign P3.4).
//
// An OWNER/ADMIN mints a one-time, expiring, org-scoped enrollment token; a
// fresh player opens `<playerUrl>?enroll=<token>` and self-binds with NO
// on-screen code. The plaintext token is returned ONCE at mint; the list and
// revoke endpoints never expose plaintext or hash. The cross-boundary contract
// lives in `@vewport/shared-types` (`enrollment.ts`) — never re-declare it.
// ===========================================================================

/** Bounds enforced server-side by `CreateEnrollmentTokenDto` (mirror only). */
export const ENROLLMENT_TOKEN_LIMITS = {
  /** TTL clamp, seconds: 5 minutes … 30 days. */
  minExpiresInSeconds: 300,
  maxExpiresInSeconds: 2_592_000,
  defaultExpiresInSeconds: 86_400,
  /** Consumption cap: a single device … 500 devices. */
  minMaxUses: 1,
  maxMaxUses: 500,
  defaultMaxUses: 1,
  /** Operator label length. */
  maxLabelLength: 120,
} as const;

/**
 * Body of `POST /v1/organizations/me/enrollment-tokens`. All fields optional;
 * the server applies the defaults in {@link ENROLLMENT_TOKEN_LIMITS} when a
 * field is omitted.
 */
export interface CreateEnrollmentTokenPayload {
  /** Optional human label shown in the management list. */
  label?: string;
  /** Token lifetime in seconds (clamped 300…2_592_000). */
  expiresInSeconds?: number;
  /** How many screens this token may provision before it is exhausted (1…500). */
  maxUses?: number;
}

/**
 * Mint a one-time enrollment token. The returned {@link EnrollmentTokenResult.token}
 * is PLAINTEXT and shown exactly ONCE — it is never recoverable afterwards.
 */
export function createEnrollmentToken(
  payload: CreateEnrollmentTokenPayload,
): Promise<EnrollmentTokenResult> {
  return apiPost<EnrollmentTokenResult>(
    '/organizations/me/enrollment-tokens',
    payload,
  );
}

/** List the active org's enrollment tokens (secret-free summaries). */
export function listEnrollmentTokens(): Promise<EnrollmentTokenSummary[]> {
  return apiGet<EnrollmentTokenSummary[]>('/organizations/me/enrollment-tokens');
}

/** Revoke (delete) an enrollment token by id. Resolves on the 204. */
export function revokeEnrollmentToken(id: string): Promise<void> {
  return apiDelete('/organizations/me/enrollment-tokens/' + encodeURIComponent(id));
}

/**
 * Mirrors UpdateOrganizationDto.SUPPORTED_TIMEZONES on the API. If you add
 * one here, add it on the backend too — it is enforced via @IsIn().
 */
export const SUPPORTED_TIMEZONES = [
  'UTC',
  'Europe/Amsterdam',
  'Europe/Brussels',
  'Europe/Luxembourg',
  'Europe/Berlin',
  'Europe/Paris',
  'Europe/Madrid',
  'Europe/Rome',
  'Europe/London',
  'Europe/Istanbul',
  'Europe/Warsaw',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Australia/Sydney',
  'Asia/Singapore',
  'Asia/Tokyo',
] as const;

/**
 * Locales offered in the organization "Language" combobox. Derived from
 * the single dashboard locale source of truth (`@/i18n/routing`) so the
 * org picker and the personal "Dashboard language" radio group can never
 * diverge again — both surface exactly the fully-translated locales.
 *
 * Must stay in sync with `SUPPORTED_LOCALES` in the API's
 * `update-organization.dto.ts`, which enforces the same set via @IsIn().
 */
export const SUPPORTED_LOCALES: ReadonlyArray<{ code: string; label: string }> =
  LOCALES.filter((code) => LOCALE_LABELS[code].translated).map((code) => ({
    code,
    label: LOCALE_LABELS[code].nativeName,
  }));
