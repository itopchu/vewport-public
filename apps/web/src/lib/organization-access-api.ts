import type {
  DomainAccessMode,
  OrganizationAccessPolicyResponse,
  OrganizationAccessRuleKind,
  OrganizationAccessRuleResponse,
} from '@vewport/shared-types';
import { apiDelete, apiGet, apiPatch, apiPost } from './api-client';

/**
 * Typed client for the org-scoped invitation domain access policy (ADR 176) —
 * `/v1/organizations/me/access-policy` (OrganizationAccessPolicyController).
 *
 * The policy decides who may be INVITED to (and may ACCEPT an invite into)
 * the organization, keyed on the invitee's email:
 *
 *  - `off`       — no policy; owners/admins can invite anyone.
 *  - `allowlist` — invites/accepts allowed only when the invitee's email
 *                  domain is a VERIFIED org domain, or the email/domain
 *                  matches an `allow` entry.
 *  - `blocklist` — invites/accepts refused when the email/domain matches a
 *                  `block` entry.
 *
 * IMPORTANT: whatever the mode, the policy is INERT (allow-all) while the org
 * has ZERO verified domains — `armed` on the policy response is the server's
 * word on whether it can take effect. A refused invite/accept is HTTP 403
 * `DOMAIN_POLICY_BLOCKED` (`DOMAIN_POLICY_BLOCKED_CODE` in shared-types).
 *
 * Every route is OWNER/ADMIN only, matching the verified-domains CRUD tier.
 * Cross-boundary shapes live in `@vewport/shared-types` (`organization.ts`).
 */

const BASE = '/organizations/me/access-policy';

/**
 * Normalizes an entry the way the server stores and matches it: trimmed and
 * lowercased (emails and domains are case-insensitive). Applied client-side
 * before POST so what the user sees in the list is exactly what the server
 * will match against.
 */
export function normalizeAccessRulePattern(raw: string): string {
  return raw.trim().toLowerCase();
}

/**
 * Cheap client-side shape check: a bare domain (`acme.com`) or a full email
 * (`person@acme.com`). The API enforces the real validation; this only
 * catches obvious typos before a round-trip.
 */
export function isPlausibleAccessRulePattern(pattern: string): boolean {
  if (pattern.includes('@')) {
    return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(pattern);
  }
  return /^[^@\s]+\.[^@\s]+$/.test(pattern);
}

/** The policy: mode, whether it is armed (≥1 verified domain), and all entries. */
export async function getOrganizationAccessPolicy(): Promise<OrganizationAccessPolicyResponse> {
  return apiGet<OrganizationAccessPolicyResponse>(BASE);
}

/**
 * Switches the policy mode. Allowed even with zero verified domains — the
 * mode is then stored but INERT until a domain verification completes.
 * Returns the full refreshed policy.
 */
export async function updateDomainAccessMode(
  mode: DomainAccessMode,
): Promise<OrganizationAccessPolicyResponse> {
  return apiPatch<OrganizationAccessPolicyResponse>(BASE, { mode });
}

/** Adds an allow/block entry. 409s on a duplicate within the same list. */
export async function addOrganizationAccessRule(payload: {
  rule: OrganizationAccessRuleKind;
  pattern: string;
}): Promise<OrganizationAccessRuleResponse> {
  return apiPost<OrganizationAccessRuleResponse>(`${BASE}/rules`, {
    rule: payload.rule,
    pattern: normalizeAccessRulePattern(payload.pattern),
  });
}

/** Removes an allow/block entry by id. Takes effect on the next invite/accept. */
export async function deleteOrganizationAccessRule(id: string): Promise<void> {
  await apiDelete(`${BASE}/rules/` + encodeURIComponent(id));
}
