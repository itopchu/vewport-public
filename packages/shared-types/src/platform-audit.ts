/**
 * Platform-level (SUPER_ADMIN) audit-log domain types shared between the
 * API and the web dashboard.
 *
 * This is the audit trail for the *owner admin console* — privileged,
 * platform-wide actions that a {@link SystemRole.SUPER_ADMIN} performs:
 * granting/revoking super-admin, editing plan limits, changing the
 * content-retention window. These actions cross organization boundaries
 * (or have no owning org at all), so unlike the org-scoped
 * {@link AuditAction}/`audit_log`, the platform audit trail is
 * deliberately NOT org-scoped — see {@link PlatformAuditLogEntry}.
 *
 * Actor labels are denormalised snapshots taken at write time. They
 * intentionally do NOT join back to the live `users` row so the log
 * still reads correctly after the referenced actor is deleted.
 */

/**
 * The closed set of privileged platform-level admin actions recorded by
 * the platform (SUPER_ADMIN) audit log.
 *
 * String values are stable wire identifiers — they are persisted in the
 * `platform_audit_log.action` column and surfaced to the web client, so
 * they must never be renamed without a migration + a client release.
 */
export enum PlatformAuditAction {
  /** A user was granted platform SUPER_ADMIN. */
  GRANT_SUPER_ADMIN = 'grant_super_admin',
  /** A user's platform SUPER_ADMIN was revoked. */
  REVOKE_SUPER_ADMIN = 'revoke_super_admin',
  /** One plan's runtime limit overrides were edited. */
  EDIT_PLAN_LIMITS = 'edit_plan_limits',
  /** The post-cancellation content-retention window (days) was changed. */
  EDIT_RETENTION = 'edit_retention',
  // ── Workstream E — platform moderation (inspect + takedown) ──
  /** A media asset was disabled (taken down) by platform staff. */
  DISABLE_MEDIA = 'disable_media',
  /** A previously-disabled media asset was re-enabled. */
  ENABLE_MEDIA = 'enable_media',
  /** A design was disabled (taken down) by platform staff. */
  DISABLE_DESIGN = 'disable_design',
  /** A previously-disabled design was re-enabled. */
  ENABLE_DESIGN = 'enable_design',
  /** A screen was moderation-disabled (blacked out) by platform staff. */
  DISABLE_SCREEN = 'disable_screen',
  /** A previously moderation-disabled screen was re-enabled. */
  ENABLE_SCREEN = 'enable_screen',
  /** An entire organization was suspended (all access blocked). */
  SUSPEND_ORG = 'suspend_org',
  /** A previously-suspended organization was un-suspended. */
  UNSUSPEND_ORG = 'unsuspend_org',
  // ── Platform-admin identity (admin.vewport.com — separate admin accounts) ──
  /** A new platform-admin account was created. */
  CREATE_ADMIN = 'create_admin',
  /** A platform-admin account was disabled (its sessions revoked). */
  DISABLE_ADMIN = 'disable_admin',
  /** A previously-disabled platform-admin account was re-enabled. */
  ENABLE_ADMIN = 'enable_admin',
  // ── Platform governance — user ban + org subscription downgrade ──
  /** A platform user was globally banned (locked out of ALL orgs). */
  DISABLE_USER = 'disable_user',
  /** A previously-banned platform user was reinstated. */
  ENABLE_USER = 'enable_user',
  /** An organization's paid subscription was force-downgraded to FREE. */
  DOWNGRADE_ORG_PLAN = 'downgrade_org_plan',
  /**
   * An organization's FREE-period expiry was set, extended, or cleared by
   * platform staff (support unlock — or, with a past date, a deliberate
   * lock). Before/after record both the stored column and the resolved
   * expiry.
   */
  SET_ORG_FREE_PERIOD = 'set_org_free_period',
  // ── Platform-admin content editing (admin opens a tenant's editor) ──
  /**
   * A design's canvas or metadata was edited by platform staff through the
   * admin console editor (NOT a moderation disable/enable — a real content
   * write). The before/after snapshot records the version + name change.
   */
  EDIT_DESIGN = 'edit_design',
  /**
   * A screen's settings (name / slug / orientation / resolution) were edited
   * by platform staff through the admin console. Distinct from the moderation
   * DISABLE_SCREEN/ENABLE_SCREEN actions — this is a real settings write.
   */
  EDIT_SCREEN = 'edit_screen',
  /** A screen's assigned playlist (now-playing content) was changed by staff. */
  ASSIGN_SCREEN_CONTENT = 'assign_screen_content',
  /** A screen's group membership was changed by staff. */
  ASSIGN_SCREEN_GROUP = 'assign_screen_group',
  /** A playlist's metadata or items were edited by platform staff. */
  EDIT_PLAYLIST = 'edit_playlist',
  /** A composition's placements or metadata were edited by platform staff. */
  EDIT_COMPOSITION = 'edit_composition',
  /** A video wall's zones / elements / bindings or metadata were edited by staff. */
  EDIT_VIDEOWALL = 'edit_videowall',
  // ── Platform maintenance (admin-triggered ops) ──
  /**
   * A batch of missing `-token.m3u8` HLS manifest twins was backfilled for
   * legacy media assets (admin maintenance endpoint; the `after` metadata
   * snapshot records the run's counters, including dry runs).
   */
  BACKFILL_HLS_TOKEN_MANIFESTS = 'backfill_hls_token_manifests',
  /**
   * An org's uploaded FONT was PROMOTED to a global font (ADR 185) — it becomes
   * available to every org's designer picker and player config. `metadata`
   * records the family, format, and source org.
   */
  PROMOTE_FONT = 'promote_font',
  /** A previously-promoted global font was DEMOTED back to its source org. */
  DEMOTE_FONT = 'demote_font',
}

/**
 * The kind of resource a platform audit entry targets. A free-form
 * string on the wire (and in the DB) so future privileged actions can
 * introduce new target kinds without a shared-types release; the values
 * below are the ones emitted today.
 *
 *  - `user`     — a platform user (system-role grant/revoke).
 *  - `platform` — a platform-wide setting with no single addressable
 *                 resource (plan limits, retention window).
 *  - `org`      — an organization (suspend / unsuspend).
 *  - `media`    — a media asset (moderation disable / enable).
 *  - `design`   — a design (moderation disable / enable, or admin edit).
 *  - `screen`   — a screen (moderation disable / enable, or admin edit/assign).
 *  - `playlist` — a playlist (admin edit).
 *  - `composition` — a composition (admin edit).
 *  - `videowall` — a video wall (admin edit).
 */
export type PlatformAuditTargetType =
  | 'user'
  | 'platform'
  | 'org'
  | 'media'
  | 'design'
  | 'screen'
  | 'playlist'
  | 'composition'
  | 'videowall'
  | 'admin';

/**
 * Action-specific extra context attached to a platform audit entry.
 * Persisted as JSONB and always optional. Where a setting changed, the
 * `before`/`after` snapshots make the diff auditable after the fact.
 */
export interface PlatformAuditMetadata {
  /** Previous system role — present on grant/revoke. */
  fromRole?: string;
  /** New system role — present on grant/revoke. */
  toRole?: string;
  /** The plan whose limits were edited — present on `EDIT_PLAN_LIMITS`. */
  plan?: string;
  /**
   * Operator-facing moderation reason — present on every moderation
   * disable/enable/suspend/unsuspend entry. Required (5–1000 chars) on a
   * disable/suspend; optional on the re-enable direction.
   */
  reason?: string;
  /**
   * The owning organization of moderated CONTENT (media/design/screen) —
   * present on moderation entries so the trail stays readable even after
   * the content row itself is deleted.
   */
  organizationId?: string;
  /** Denormalised display label of the moderated target (file name, design
   *  name, screen name, org name) captured at write time. */
  targetLabel?: string;
  /**
   * The org-side asset a platform-owned copy was made FROM — present on
   * `PROMOTE_FONT` (ADR 186), where the entry's `targetId` is the platform copy
   * and this is the source font it was copied from. Keeps the two ids linked in
   * the trail after either row is gone.
   */
  sourceAssetId?: string;
  /**
   * Snapshot of the relevant value before the change. Shape depends on
   * the action: a `{ days }` object for retention, a partial-limits
   * object for plan limits, a `{ systemRole }` object for role changes.
   */
  before?: unknown;
  /** Snapshot of the relevant value after the change. See `before`. */
  after?: unknown;
}

/**
 * A single platform-audit-log row.
 *
 * Mirrors the API-side `platform_audit_log` table. Unlike the org-scoped
 * audit log there is NO `organizationId` field: these are platform-wide
 * actions with no owning tenant.
 */
export interface PlatformAuditLogEntry {
  /** Audit row id (UUID). */
  id: string;
  /**
   * User id of the SUPER_ADMIN actor who performed the action, or `null`
   * for system-initiated actions with no human actor.
   */
  actorUserId: string | null;
  /**
   * Denormalised email snapshot of the actor, captured at write time.
   * Survives deletion of the actor's user row.
   */
  actorEmail: string;
  /** The action performed. */
  action: PlatformAuditAction;
  /** The kind of resource the action targeted. */
  targetType: PlatformAuditTargetType;
  /**
   * Id of the targeted resource (a user id, a plan key, …), or `null`
   * when the action has no single addressable target.
   */
  targetId: string | null;
  /** Action-specific extras (incl. before/after), or `null` when none apply. */
  metadata: PlatformAuditMetadata | null;
  /** Source IP the action was performed from, or `null` if unresolved. */
  ip: string | null;
  /** ISO-8601 timestamp the action was recorded. */
  createdAt: string;
}

/**
 * One page of platform-audit-log entries plus the opaque keyset cursor for
 * the next (older) page.
 *
 * Returned newest-first by `GET /v1/admin/audit-log`. `nextCursor` is an
 * opaque base64url token encoding the `{ createdAt, id }` of the last row in
 * `data` — pass it back as the `cursor` query param to fetch the following
 * page. It is `null` once the final (oldest) page has been returned. Same
 * keyset-cursor convention as the per-org listings (designs / video-walls /
 * media) and the cross-org admin-content listings.
 */
export interface PlatformAuditLogPage {
  /** This page of entries, ordered created-at DESC then id DESC. */
  data: PlatformAuditLogEntry[];
  /** Opaque cursor for the next (older) page, or `null` when exhausted. */
  nextCursor: string | null;
}
