import type {
  AlertContentKind,
  AlertScope,
  AlertSeverity,
  AlertSource,
  AlertStatus,
} from './enums';

/**
 * P2 — Emergency Alert.
 *
 * An org-level broadcast sets the per-screen emergency override (resolver
 * priority 0) on every targeted screen, reusing the same primitive + REALTIME
 * `content:updated` fan-out the single-screen override uses, and schedules an
 * auto-restore. The content is baked ONCE at fire time (a chosen template's
 * `DesignData`, a full-bleed layout synthesized from a raw message, or a
 * public takeover URL) so a later edit / delete of the source never mutates a
 * live alert.
 *
 * The baked `DesignData` is NEVER serialized to dashboard clients — it lives on
 * the server alert row and is delivered to PLAYERS through the normal
 * `content:updated` resolution. Clients receive this lean summary.
 */
export interface AlertBroadcastSummary {
  id: string;
  organizationId: string;
  scope: AlertScope;
  status: AlertStatus;
  source: AlertSource;
  contentKind: AlertContentKind;
  /** Human label for the chrome: the template name, "Custom message", or the takeover host. */
  contentLabel: string;
  /** The severity that styled a raw-message alert; null for template / URL alerts. */
  severity: AlertSeverity | null;
  /** The message text for a raw-message alert (echoed to the banner + history); else null. */
  message: string | null;
  /** The takeover URL for a URL alert; else null. */
  url: string | null;
  /** Number of screens this broadcast took over at fire time. */
  screenCount: number;
  /** Auto-restore window in seconds. */
  durationSec: number;
  autoRestore: boolean;
  startedAt: string;
  /** ISO timestamp the auto-restore fires / fired, or null when autoRestore is off. */
  expiresAt: string | null;
  clearedAt: string | null;
  createdByUserId: string | null;
  /** Best-effort display name of the operator (or "CAP feed" for an auto-fired alert). */
  createdByLabel: string | null;
}

/** Response of `GET /v1/alerts/active`. */
export interface ActiveAlertsResponse {
  active: AlertBroadcastSummary[];
}

/** A page of `GET /v1/alerts` (broadcast history, newest first). */
export interface AlertsHistoryPage {
  data: AlertBroadcastSummary[];
  meta: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

/**
 * Client-side request shape for `POST /v1/alerts/broadcast`. Exactly one of
 * `message` / `templateId` / `url` / `mediaUrl` must be supplied (validated
 * server-side by `BroadcastAlertDto`).
 *
 *   - `scope: ALL`    — ignore `target`; every active non-wall-member screen.
 *   - `scope: GROUPS` — `target` is a list of screen-group ids.
 *   - `scope: SCREENS`— `target` is an explicit list of screen ids.
 */
export interface BroadcastAlertRequest {
  scope: AlertScope;
  target?: string[];
  message?: string;
  templateId?: string;
  url?: string;
  /**
   * Public http(s) takeover VIDEO url (HLS `.m3u8` or progressive `.mp4`),
   * played full-screen in a real `<video>` — optionally with sound
   * (`withSound`). Mutually exclusive with `message` / `templateId` / `url`.
   */
  mediaUrl?: string;
  /**
   * Play the `mediaUrl` alert WITH sound (default false / silent). Ignored for
   * non-media alerts; a muted fallback applies if the browser blocks unmuted
   * autoplay.
   */
  withSound?: boolean;
  /** Headline for a raw-message alert (optional; a severity-appropriate default is used). */
  title?: string;
  /** Severity for a raw-message alert (default `WARNING`). */
  severity?: AlertSeverity;
  durationSec: number;
  /** Restore prior content automatically after `durationSec` (default true). */
  autoRestore?: boolean;
}
