import type { ScreenDiagnosticKind } from './enums';

/**
 * Player → server crash-diagnostics report. Sent to
 * `POST /v1/screens/:id/diagnostics` whenever the player runtime
 * transitions into an error state OR recovers from one. The endpoint
 * authenticates the caller by its opaque screen token (not a user JWT);
 * `orgId` is read from the token-bound screen, never from the body.
 *
 * Keep this in sync with `CreateScreenDiagnosticDto` on the API and the
 * `DiagnosticsReporter` in the player.
 */
export interface ScreenDiagnosticReport {
  /** Failure classification — see {@link ScreenDiagnosticKind}. */
  kind: ScreenDiagnosticKind;
  /** Human-readable summary of the failure (max 2000 chars on the API). */
  message: string;
  /** Optional captured stack trace (max 8000 chars on the API). */
  stack?: string;
  /**
   * Optional short fingerprint of the content payload that was rendering
   * when the failure occurred — lets an operator correlate repeated
   * failures with a specific design/playlist without storing the payload.
   */
  payloadHash?: string;
  /** Reporting device's user-agent string. */
  userAgent?: string;
  /** Client-side wall-clock timestamp of the event, ISO-8601. */
  ts: string;
  /**
   * `true` when this row records a recovery back to a healthy state
   * rather than an error. Defaults to `false` (an error event).
   */
  recovered?: boolean;
}

/**
 * One persisted diagnostics row as returned by
 * `GET /v1/screens/:id/diagnostics` to the dashboard.
 */
export interface ScreenDiagnostic {
  id: string;
  screenId: string;
  kind: ScreenDiagnosticKind;
  message: string;
  stack: string | null;
  payloadHash: string | null;
  userAgent: string | null;
  /** `true` if this row is a recovery event rather than an error. */
  recovered: boolean;
  /** Server-side insert timestamp, ISO-8601. */
  createdAt: string;
}
