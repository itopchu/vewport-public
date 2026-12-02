/**
 * Platform-owner moderation (Workstream E) — wire shapes shared between
 * the API's SUPER_ADMIN moderation endpoints and the web admin console.
 *
 * Moderation is platform-level: a SUPER_ADMIN can disable (take down) a
 * media asset / design / screen inside ANY org, or suspend an entire
 * organization. Disabled content is preserved (never deleted) and the
 * owning operator sees a "Disabled by Vewport" notice with the recorded
 * reason; re-enabling restores it. Every action writes a
 * {@link PlatformAuditAction} entry with the reason + before/after state.
 */

import type { ScreenNowPlaying } from './player-content';

/**
 * The resource kinds a moderation/governance action can target. `user` is a
 * global ban (lock a single user out of EVERY org); the other four are the
 * Workstream-E content/org takedowns. An org `downgrade` is modelled as the
 * `org` target type as well (the downgrade reuses the same reason DTO + audit
 * pipeline as a suspension), so it does not need its own target kind.
 */
export type ModerationTargetType = 'media' | 'design' | 'screen' | 'org' | 'user';

/**
 * Result of a moderation disable/enable (or org suspend/unsuspend) call.
 *
 * Idempotent semantics: re-disabling an already-disabled target (or
 * re-enabling an already-enabled one) is a NO-OP — the endpoint returns
 * the current state with `changed: false` instead of erroring, so the
 * admin console can safely retry.
 */
export interface ModerationStateResponse {
  /** Id of the moderated resource. */
  id: string;
  /** What kind of resource was moderated. */
  targetType: ModerationTargetType;
  /** Current state: `true` ⇒ disabled (suspended for an org). */
  disabled: boolean;
  /** When the target was disabled/suspended (ISO-8601), or null. */
  disabledAt: string | null;
  /** The recorded moderation reason, or null when enabled. */
  disabledReason: string | null;
  /** `false` when the call was an idempotent no-op (state unchanged). */
  changed: boolean;
}

/**
 * Error code TenantGuard returns (403) on EVERY org-scoped request —
 * reads included — while the org is suspended by platform moderation.
 * The body deliberately does NOT include the internal suspension reason.
 */
export const ORG_SUSPENDED_CODE = 'ORG_SUSPENDED' as const;

/** 403 body for {@link ORG_SUSPENDED_CODE}. */
export interface OrgSuspendedError {
  code: typeof ORG_SUSPENDED_CODE;
  message: string;
}

/**
 * SUPER_ADMIN screen inspector — `GET /admin/screens/:id/current-content`.
 * The resolved now-playing stack for one screen plus its moderation state,
 * so platform staff can see exactly what a reported screen is showing and
 * which content arm won (`nowPlaying.source`).
 */
export interface AdminScreenCurrentContent {
  screen: {
    id: string;
    name: string;
    slug: string;
    organizationId: string;
    organizationName: string;
    /** Operator on/off switch (org-side). */
    enabled: boolean;
    /** Platform moderation blackout stamp, or null. */
    moderationDisabledAt: string | null;
    /** Platform moderation reason, or null. */
    moderationDisabledReason: string | null;
    /** The owning org's suspension stamp, or null. */
    orgSuspendedAt: string | null;
  };
  /**
   * The server-resolved "Now Playing" snapshot — same shape the org
   * dashboard's now-playing card consumes. `source` names the winning
   * arm (emergency-override / videowall / schedule / playlist / …).
   */
  nowPlaying: ScreenNowPlaying;
}
