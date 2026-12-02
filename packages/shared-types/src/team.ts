import { OrgRole } from './enums';

/**
 * Single member row as returned by `GET /organizations/me/members`.
 *
 * Mirrors the api-side `MemberListItemDto`. `lastLoginAt` is documented
 * here as optional because the api may not project it yet — see the
 * Sprint 9.2 audit (`plans/sprint-9.2-team-page-build.md` §3) for the
 * additive change required to surface `users.last_login_at`.
 */
export interface MemberListItem {
  /** Membership row id (UUID). */
  id: string;
  /** User id (UUID) — distinct from membership id. */
  userId: string;
  email: string;
  firstName: string;
  lastName: string;
  avatarUrl: string | null;
  role: OrgRole;
  /** Soft-delete flag — false means the membership is currently revoked. */
  isActive: boolean;
  /** True once the user has finished onboarding. */
  emailVerified: boolean;
  /** ISO-8601 timestamp the membership row was created. */
  createdAt: string;
  /**
   * ISO-8601 timestamp of the user's last login, or `null` if the user
   * has not logged in since the column was added. Always present —
   * the api projects this field on every list response.
   */
  lastLoginAt: string | null;
}

/**
 * Roles the invite + role-change flows are allowed to assign.
 *
 * OWNER is intentionally excluded: the api DTOs (`InviteMemberDto`,
 * `UpdateMemberRoleDto`) reject it. Owner promotion is a dedicated
 * "transfer ownership" flow planned for Sprint 9.3.
 */
export type InvitableOrgRole =
  | OrgRole.ADMIN
  | OrgRole.EDITOR
  | OrgRole.VIEWER;

export interface InviteMemberPayload {
  email: string;
  role: InvitableOrgRole;
}

/**
 * Response from `POST /organizations/me/members/invite`.
 *
 * ADR 182 (GitHub-model membership): inviting no longer mints a
 * membership row. The invitation IS the pending state and the invitee
 * only becomes a member when they accept — so the response returns the
 * pending invitation, not a member. The invitee appears in the
 * Invitations tab, never the Members list.
 *
 * `acceptUrl` is non-null only when the api is running with the console
 * mail driver (dev/test), so the inviter can copy + share the link
 * manually.
 */
export interface InviteMemberResponse {
  invitation: PendingInvitationListItem;
  acceptUrl: string | null;
}

export interface UpdateMemberRolePayload {
  role: InvitableOrgRole;
}

/**
 * Pending invitation row as returned by
 * `GET /organizations/me/members/invitations?status=pending`.
 *
 * This is a distinct shape from {@link MemberListItem} because pending
 * invitations may not yet have a backing user/membership row that the
 * UI should treat as a "member". Mirrors the api-side
 * `PendingInvitationListItemDto`.
 */
export interface PendingInvitationListItem {
  /** Invitation row id (UUID). */
  id: string;
  /** Email the invitation was sent to. */
  email: string;
  /** Role the invitee will receive on acceptance. */
  role: OrgRole;
  /** UUID of the user who sent the invitation. */
  invitedByUserId: string;
  /**
   * Display name of the inviter, derived from the inviter's first +
   * last name. Falls back to the inviter's email when both names are
   * empty.
   */
  invitedByName: string;
  /** ISO-8601 timestamp the invitation row was created. */
  invitedAt: string;
  /** ISO-8601 timestamp the invitation token expires. */
  expiresAt: string;
}

/**
 * Filter applied to `GET /organizations/me/members/invitations`.
 *
 * - `pending` (default): status === 'pending' AND expires_at > now()
 * - `expired`: status === 'pending' AND expires_at <= now()
 * - `all`: every row whose status is not yet 'accepted' (i.e. pending,
 *   expired, or revoked) so the UI can show full history if it asks for it.
 */
export type InvitationListStatusFilter = 'pending' | 'expired' | 'all';

/**
 * Body for `POST /organizations/me/members/:membershipId/transfer-ownership`.
 *
 * `confirmEmail` must equal the target member's email (case-insensitive)
 * — this is a UX safety guard so the action cannot be triggered by a
 * single fat-fingered click.
 */
export interface TransferOwnershipPayload {
  confirmEmail: string;
}

/**
 * Response from `POST /organizations/me/members/:membershipId/transfer-ownership`.
 *
 * Returns BOTH affected rows (the new OWNER + the demoted previous
 * OWNER) so the caller can re-render the table without an extra
 * round-trip.
 */
export interface TransferOwnershipResponse {
  newOwner: MemberListItem;
  previousOwner: MemberListItem;
}

/**
 * Response from `POST /organizations/me/members/invitations/:id/resend`.
 *
 * The api re-issues the invitation (rotates the token + extends the
 * expiry) and returns the new acceptUrl so dev/test callers running
 * the console mail transport can copy + share the link manually.
 */
export interface ResendInvitationResponse {
  invitationId: string;
  /** Non-null in dev/test (console mail transport); null in production. */
  acceptUrl: string | null;
  /** New expiry — bumped 7 days into the future on each resend. */
  expiresAt: string;
}
