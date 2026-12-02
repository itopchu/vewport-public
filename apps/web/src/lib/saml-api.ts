import type {
  SamlConnectionResponse,
  UpsertSamlConnectionRequest,
} from '@vewport/shared-types';
import { apiDelete, apiGet, apiPut } from './api-client';

/**
 * Typed client for the org-scoped `/v1/auth/saml/connection` endpoints.
 *
 * Mirrors the API's `SamlController` admin surface. Every endpoint
 * returns the standard `{ success, data }` envelope; `api-client`
 * unwraps it to `data`.
 *
 * The response carries three things the settings UI needs:
 *  - `connection` — the org's SAML connection, or `null` if unconfigured;
 *  - `serviceProvider` — the ACS / metadata / entity-id values the
 *    customer pastes into their IdP;
 *  - `planEligible` — whether the org's plan permits enabling SAML.
 *
 * Header note: `api-client` strips the `X-Org-Id` header for any path
 * under `/auth/` (most `/auth/*` routes are unauthenticated). The SAML
 * *admin* routes live at `/auth/saml/connection` but ARE org-scoped, so
 * every call here explicitly opts back in with `skipOrgHeader: false`
 * — without it `TenantGuard` cannot resolve the active organization.
 */

/** Forces the `X-Org-Id` header back on for the org-scoped SAML routes. */
const ORG_SCOPED = { skipOrgHeader: false } as const;

/** Fetches the active organization's SAML connection + SP coordinates. */
export async function getSamlConnection(): Promise<SamlConnectionResponse> {
  return apiGet<SamlConnectionResponse>('/auth/saml/connection', ORG_SCOPED);
}

/**
 * Creates or updates the active organization's SAML connection.
 * Enabling a connection requires a Business or Enterprise plan — the
 * API rejects an over-tier `enabled: true` with a 403.
 */
export async function updateSamlConnection(
  payload: UpsertSamlConnectionRequest,
): Promise<SamlConnectionResponse> {
  return apiPut<SamlConnectionResponse>(
    '/auth/saml/connection',
    payload,
    ORG_SCOPED,
  );
}

/** Removes the active organization's SAML connection. */
export async function deleteSamlConnection(): Promise<void> {
  await apiDelete('/auth/saml/connection', ORG_SCOPED);
}
