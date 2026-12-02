import type {
  InvitationListStatusFilter,
  InviteMemberPayload,
  InviteMemberResponse,
  MemberListItem,
  PendingInvitationListItem,
  ResendInvitationResponse,
  TransferOwnershipPayload,
  TransferOwnershipResponse,
  UpdateMemberRolePayload,
} from '@vewport/shared-types';
import { apiDelete, apiGet, apiPatch, apiPost } from './api-client';

/**
 * Vewport team / membership API client.
 *
 * Mirrors the routes mounted on `MembersController`
 * (`apps/api/src/modules/organizations/members.controller.ts`). After
 * Sprint 9.3 the surface covers the full team-management lifecycle:
 *
 *   GET    /organizations/me/members
 *   POST   /organizations/me/members/invite
 *   PATCH  /organizations/me/members/:membershipId
 *   DELETE /organizations/me/members/:membershipId
 *   GET    /organizations/me/members/invitations[?status=...]
 *   POST   /organizations/me/members/invitations/:invitationId/resend
 *   DELETE /organizations/me/members/invitations/:invitationId
 *   POST   /organizations/me/members/:membershipId/transfer-ownership
 *   DELETE /organizations/me/members/me
 */

export interface ListMembersParams {
  /** Include soft-deleted memberships in the response. Defaults to false on the api. */
  includeInactive?: boolean;
  page?: number;
  pageSize?: number;
}

const BASE = '/organizations/me/members';

/**
 * Lists members of the active organization.
 *
 * The api returns `{ success, data: MemberListItem[], meta: PaginationMeta }`,
 * but the shared `apiGet` wrapper unwraps `data` and discards `meta`. For
 * the /team page we only need the rows, so we accept that and return the
 * array directly. A meta-aware variant can be layered on top via
 * `apiRequest` when pagination UI lands.
 */
export function listMembers(
  params: ListMembersParams = {},
): Promise<MemberListItem[]> {
  return apiGet<MemberListItem[]>(BASE, {
    query: {
      includeInactive: params.includeInactive,
      page: params.page,
      pageSize: params.pageSize,
    },
  });
}

export function inviteMember(
  payload: InviteMemberPayload,
): Promise<InviteMemberResponse> {
  return apiPost<InviteMemberResponse>(`${BASE}/invite`, payload);
}

export function updateMemberRole(
  membershipId: string,
  payload: UpdateMemberRolePayload,
): Promise<MemberListItem> {
  return apiPatch<MemberListItem>(`${BASE}/${membershipId}`, payload);
}

export function removeMember(membershipId: string): Promise<void> {
  return apiDelete(`${BASE}/${membershipId}`);
}

/**
 * Fetches outstanding invitations for the active organization.
 *
 * The api defaults to `status=pending`. Pass `'expired'` to surface
 * invitations whose tokens have aged out, or `'all'` to include
 * revoked + expired rows for a full audit view.
 */
export function listPendingInvitations(
  status?: InvitationListStatusFilter,
): Promise<PendingInvitationListItem[]> {
  return apiGet<PendingInvitationListItem[]>(`${BASE}/invitations`, {
    query: { status },
  });
}

/**
 * Re-issues an invitation: rotates the token (the previous accept-link
 * is invalidated), bumps the expiry 7 days into the future, and
 * re-emails the invitee through the configured mail transport.
 */
export function resendInvitation(
  invitationId: string,
): Promise<ResendInvitationResponse> {
  return apiPost<ResendInvitationResponse>(
    `${BASE}/invitations/${invitationId}/resend`,
    {},
  );
}

/**
 * Cancels (revokes) a pending invitation. Soft-delete: the row is
 * preserved with status='revoked' for audit purposes.
 */
export function cancelInvitation(invitationId: string): Promise<void> {
  return apiDelete(`${BASE}/invitations/${invitationId}`);
}

/**
 * Atomically transfers organization ownership to another active
 * member. The current OWNER is demoted to ADMIN and the target
 * membership is promoted to OWNER in a single transaction. The api
 * returns BOTH affected rows so callers can re-render without
 * an extra round-trip.
 *
 * `confirmEmail` (in {@link TransferOwnershipPayload}) must equal the
 * target member's email — this is a UX safety guard enforced by the
 * api.
 */
export function transferOwnership(
  membershipId: string,
  payload: TransferOwnershipPayload,
): Promise<TransferOwnershipResponse> {
  return apiPost<TransferOwnershipResponse>(
    `${BASE}/${membershipId}/transfer-ownership`,
    payload,
  );
}

/**
 * Removes the current user from the active organization.
 *
 * The api enforces two safety rules and signals each with a 409 +
 * machine-readable error code that the UI should branch on:
 *
 *   `OWNER_CANNOT_LEAVE`   — must transfer ownership first.
 *   `LAST_ORG_MEMBERSHIP`  — this is the user's only org; they would
 *                            be left with nothing to log into.
 */
export function leaveOrg(): Promise<void> {
  return apiDelete(`${BASE}/me`);
}
