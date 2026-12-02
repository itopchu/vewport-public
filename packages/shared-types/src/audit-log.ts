/**
 * People-action audit log domain types shared between the API and the
 * web dashboard.
 *
 * The audit log records sensitive organization-level admin actions —
 * who did what, to which target, and when — so org owners/admins have
 * an accountable trail. Every row is org-scoped; the API never returns
 * rows belonging to another organization.
 *
 * Actor and target labels are denormalised snapshots taken at write
 * time. They intentionally do NOT join back to the live `users` /
 * `api_keys` rows so the log still reads correctly after the referenced
 * user or resource is deleted.
 */

/**
 * The closed set of sensitive admin actions the audit log records.
 *
 * String values are stable wire identifiers — they are persisted in the
 * `audit_log.action` column and surfaced to the web client, so they
 * must never be renamed without a migration + a client release.
 */
export enum AuditAction {
  /** A new member was invited to the organization (by email). */
  MEMBER_INVITED = 'member_invited',
  /**
   * ADR 182 — an invitee declined a pending invitation from their authenticated
   * invitation inbox (`POST /v1/invitations/:id/decline`). The invitation row is
   * flipped to `declined` + `revoked_at` stamped; no membership is created.
   */
  INVITE_DECLINED = 'invite_declined',
  /**
   * ADR 182 — a user requested to join a discoverable organization (their
   * verified email domain matches the org's verified domain). Creates a pending
   * `organization_join_requests` row; no membership until an admin approves.
   */
  JOIN_REQUEST_CREATED = 'join_request_created',
  /**
   * ADR 182 — an OWNER/ADMIN approved a pending join request; an active
   * membership was created for the requester with the chosen role.
   */
  JOIN_REQUEST_APPROVED = 'join_request_approved',
  /** ADR 182 — an OWNER/ADMIN denied a pending join request; no membership. */
  JOIN_REQUEST_DENIED = 'join_request_denied',
  /**
   * A pending invitation was revoked (and its invite-time stub seat
   * deactivated) because the org's domain access policy refused the email —
   * either at accept time, or during the pending-invite sweep that runs after
   * every policy-affecting change (ADR 176, SECURITY.md I-34).
   */
  INVITE_BLOCKED_BY_POLICY = 'invite_blocked_by_policy',
  /** A member was removed from the organization. */
  MEMBER_REMOVED = 'member_removed',
  /** A member's organization role was changed. */
  MEMBER_ROLE_CHANGED = 'member_role_changed',
  /** Organization ownership was transferred to another member. */
  OWNERSHIP_TRANSFERRED = 'ownership_transferred',
  /** A new API key was created. */
  API_KEY_CREATED = 'api_key_created',
  /** An API key was revoked. */
  API_KEY_REVOKED = 'api_key_revoked',
  /** An emergency takeover URL was set on a screen (full-screen override). */
  EMERGENCY_OVERRIDE_SET = 'emergency_override_set',
  /** A screen's emergency takeover URL was cleared (normal content resumes). */
  EMERGENCY_OVERRIDE_CLEARED = 'emergency_override_cleared',
  /**
   * A physical device was bound to a screen (token minted + owner stamped).
   * Recorded for both the immediate-bind flow and the second phase of the
   * mutual-confirmation flow (the actual token mint).
   */
  SCREEN_DEVICE_BOUND = 'screen_device_bound',
  /**
   * A deferred device binding was finalized via the mutual-confirmation
   * handshake — the operator confirmed the on-screen verification phrase.
   */
  SCREEN_BINDING_CONFIRMED = 'screen_binding_confirmed',
  /**
   * A pairing/bind attempt was rejected — the per-code attempt budget was
   * exhausted and the live code was burned (over-cap invalidation).
   */
  SCREEN_BINDING_REJECTED = 'screen_binding_rejected',
  /**
   * A screen's per-client claim + device token were released, returning the
   * screen to the unclaimed pool.
   */
  SCREEN_RELEASED = 'screen_released',
}

/**
 * The kind of resource an audit entry targets. A free-form string on
 * the wire (and in the DB) so future actions can introduce new target
 * kinds without a shared-types release; the values below are the ones
 * emitted today.
 */
export type AuditTargetType =
  | 'member'
  | 'api_key'
  | 'org'
  | 'screen'
  | 'join_request';

/**
 * Action-specific extra context attached to an audit entry. Persisted
 * as JSONB and always optional — most actions need no extras.
 */
export interface AuditLogMetadata {
  /** Previous role — present on `MEMBER_ROLE_CHANGED`. */
  fromRole?: string;
  /** New role — present on `MEMBER_ROLE_CHANGED`. */
  toRole?: string;
  /** Email the invitation was sent to — present on `MEMBER_INVITED`. */
  invitedEmail?: string;
  /**
   * What caused a policy refusal — present on `INVITE_BLOCKED_BY_POLICY`:
   * `'accept'` (the invitee tried to accept) or `'policy_change'` (a
   * policy/domain mutation swept the pending invite).
   */
  policyTrigger?: string;
  /** Role granted on invite — present on `MEMBER_INVITED`. */
  invitedRole?: string;
  /** Prefix of the affected API key — present on API-key actions. */
  apiKeyPrefix?: string;
  /** The emergency takeover URL that was set — present on `EMERGENCY_OVERRIDE_SET`. */
  emergencyOverrideUrl?: string;
  /**
   * Opaque device handle bound/confirmed — present on screen-pairing actions
   * (`SCREEN_DEVICE_BOUND`, `SCREEN_BINDING_CONFIRMED`, `SCREEN_BINDING_REJECTED`).
   */
  deviceId?: string;
  /**
   * The PRIOR claim holder of the screen — the user who owned it before this
   * action re-bound or released it (`screen.createdByUserId` at the time).
   * Recorded on screen-pairing actions, only when it differs from the acting
   * user, so the trail names BOTH parties honestly on an ownership transfer.
   * It's the closest honest proxy for "who set this up before" — the original
   * code issuer is not carried on the device-bind path. Omitted when unknown.
   */
  priorClaimHolderUserId?: string;
  /**
   * Why a pairing/bind was rejected — present on `SCREEN_BINDING_REJECTED`
   * (e.g. `'attempt_budget_exceeded'`, `'already_paired'`).
   */
  rejectionReason?: string;
  /**
   * `true` when the screen was provisioned via a no-code enrollment token
   * (pairing-redesign P3.2) rather than an on-screen pairing code — present on
   * `SCREEN_DEVICE_BOUND` from the `POST /v1/player/enroll` path.
   */
  enrolled?: boolean;
  /**
   * `true` when the bind came through the device-auth TV sign-in flow (I-38)
   * — present on `SCREEN_DEVICE_BOUND` from the
   * `POST /v1/player/device-auth/bind` provision path; the claim-existing path
   * instead carries a `deviceId` of the form `devauth:<requestId>`.
   */
  deviceAuth?: boolean;
}

/**
 * A single audit-log row as returned by `GET /v1/audit-log`.
 *
 * Mirrors the API-side `AuditLogEntryResponseDto`.
 */
export interface AuditLogEntry {
  /** Audit row id (UUID). */
  id: string;
  /** Owning organization id (UUID). */
  organizationId: string;
  /**
   * User id of the actor who performed the action, or `null` for
   * system-initiated actions with no human actor.
   */
  actorUserId: string | null;
  /**
   * Denormalised display name / email snapshot of the actor, captured
   * at write time. Survives deletion of the actor's user row.
   */
  actorLabel: string;
  /** The action performed. */
  action: AuditAction;
  /** The kind of resource the action targeted. */
  targetType: AuditTargetType;
  /**
   * Id of the targeted resource (UUID or other identifier), or `null`
   * when the action has no single addressable target.
   */
  targetId: string | null;
  /**
   * Denormalised display label of the target captured at write time
   * (e.g. the invited email, the API-key name). Survives deletion of
   * the targeted resource.
   */
  targetLabel: string;
  /** Action-specific extras, or `null` when none apply. */
  metadata: AuditLogMetadata | null;
  /** ISO-8601 timestamp the action was recorded. */
  createdAt: string;
}

/**
 * Response envelope for `GET /v1/audit-log`. The audit log is always
 * paginated — rows are returned newest-first.
 */
export interface ListAuditLogResponse {
  entries: AuditLogEntry[];
}
