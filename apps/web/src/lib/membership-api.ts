import type {
  AcceptInvitationResult,
  DiscoverableOrganization,
  JoinRequestListItem,
  MyInvitationListItem,
  OrgRole,
} from '@vewport/shared-types';
import { apiGet, apiPost, apiPostVoid, apiRequest } from './api-client';

/**
 * ADR 182 (GitHub-model membership) — client for the cross-org
 * invitation inbox, discoverable-orgs / request-to-join, admin
 * join-request review, and the last-active-org persistence endpoint.
 *
 * Mirrors:
 *   GET  /v1/invitations/me
 *   POST /v1/invitations/:id/accept
 *   POST /v1/invitations/:id/decline
 *   GET  /v1/organizations/discoverable
 *   POST /v1/organizations/:orgId/join-requests
 *   PATCH /v1/organizations/me/active
 *   GET  /v1/organizations/me/join-requests?status=pending
 *   POST /v1/organizations/me/join-requests/:reqId/approve
 *   POST /v1/organizations/me/join-requests/:reqId/deny
 */

// ── Cross-org invitation inbox ────────────────────────────────────────

/** Pending invitations for the logged-in user across every org. */
export function listMyInvitations(): Promise<MyInvitationListItem[]> {
  // Cross-org read — no org scoping. `skipOrgHeader` keeps the request
  // from advertising the current active org (which is irrelevant here).
  return apiGet<MyInvitationListItem[]>('/invitations/me', {
    skipOrgHeader: true,
  });
}

/** Accept an invitation; returns the joined org id + refreshed org list. */
export function acceptMyInvitation(
  invitationId: string,
): Promise<AcceptInvitationResult> {
  return apiPost<AcceptInvitationResult>(
    `/invitations/${invitationId}/accept`,
    {},
    { skipOrgHeader: true },
  );
}

/** Decline an invitation. 204 on success. */
export function declineMyInvitation(invitationId: string): Promise<void> {
  return apiPostVoid(`/invitations/${invitationId}/decline`, {}, {
    skipOrgHeader: true,
  });
}

// ── Discoverable orgs + request-to-join ───────────────────────────────

/** Orgs whose verified domain matches the caller's verified email. */
export function listDiscoverableOrganizations(): Promise<
  DiscoverableOrganization[]
> {
  return apiGet<DiscoverableOrganization[]>('/organizations/discoverable', {
    skipOrgHeader: true,
  });
}

/**
 * Ask to join an org. 403 `{code:'EMAIL_UNVERIFIED'}` if the caller's
 * email is unverified; 409 if a request/membership already exists.
 */
export function requestToJoinOrganization(orgId: string): Promise<void> {
  return apiPostVoid(`/organizations/${orgId}/join-requests`, {}, {
    skipOrgHeader: true,
  });
}

// ── Last-active workspace ─────────────────────────────────────────────

/** Persist the user's last-active org (UI hint; confers no access). */
export async function setLastActiveOrganization(
  organizationId: string,
): Promise<void> {
  await apiRequest<unknown>('/organizations/me/active', {
    method: 'PATCH',
    body: { organizationId },
    skipOrgHeader: true,
    allowEmptyResponse: true,
  });
}

// ── Admin join-request review (OWNER/ADMIN, active org via X-Org-Id) ──

/** Pending join requests for the active org (admin only). */
export function listJoinRequests(): Promise<JoinRequestListItem[]> {
  return apiGet<JoinRequestListItem[]>(
    '/organizations/me/join-requests',
    { query: { status: 'pending' } },
  );
}

/** Approve a join request, minting an active membership at `role`. */
export function approveJoinRequest(
  reqId: string,
  role?: OrgRole,
): Promise<void> {
  return apiPostVoid(
    `/organizations/me/join-requests/${reqId}/approve`,
    role ? { role } : {},
  );
}

/** Deny a join request. */
export function denyJoinRequest(reqId: string): Promise<void> {
  return apiPostVoid(`/organizations/me/join-requests/${reqId}/deny`, {});
}
