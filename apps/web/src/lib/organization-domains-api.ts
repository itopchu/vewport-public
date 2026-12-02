import type {
  AddOrganizationDomainRequest,
  OrganizationDomainResponse,
} from '@vewport/shared-types';
import { apiDelete, apiGet, apiPost } from './api-client';

/**
 * Typed client for the org-scoped `/v1/organizations/me/domains` endpoints.
 *
 * SECURITY: a verified domain authorizes the org's identity provider to vouch
 * for people at that domain — it is what SAML JIT provisioning checks before
 * creating a user or linking a non-member. Every route is OWNER/ADMIN only.
 *
 * These paths are NOT under `/auth/`, so `api-client` sends `X-Org-Id`
 * normally and no `skipOrgHeader` override is needed (unlike `saml-api.ts`).
 */

/** Every domain claimed by the active organization, verified or not. */
export async function listOrganizationDomains(): Promise<
  OrganizationDomainResponse[]
> {
  return apiGet<OrganizationDomainResponse[]>('/organizations/me/domains');
}

/**
 * Claims a domain and returns the DNS TXT record to publish. The claim is
 * UNVERIFIED — it grants nothing until {@link verifyOrganizationDomain}
 * succeeds. 409s when another organization has already verified the domain.
 */
export async function addOrganizationDomain(
  payload: AddOrganizationDomainRequest,
): Promise<OrganizationDomainResponse> {
  return apiPost<OrganizationDomainResponse>(
    '/organizations/me/domains',
    payload,
  );
}

/**
 * Asks the API to read the domain's DNS TXT record and stamp it verified.
 * A missing record is a 400 `DOMAIN_VERIFICATION_PENDING` — the normal state
 * while DNS propagates, not an error worth alarming the user about.
 */
export async function verifyOrganizationDomain(
  id: string,
): Promise<OrganizationDomainResponse> {
  return apiPost<OrganizationDomainResponse>(
    `/organizations/me/domains/${id}/verify`,
    {},
  );
}

/**
 * Releases a claimed domain. Revokes the ability to provision or link users at
 * that domain via SSO; existing members keep signing in.
 */
export async function deleteOrganizationDomain(id: string): Promise<void> {
  await apiDelete(`/organizations/me/domains/${id}`);
}
