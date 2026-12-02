import type { ScreenOrientation } from './enums';
import type { PlayerPairBundle } from './screens';

/**
 * Enrollment tokens — no-code screen provisioning (pairing-redesign P3.1/P3.2).
 *
 * The single cross-boundary source of truth for the enrollment-token contract.
 * Mirrored by:
 *  - apps/api · EnrollmentToken entity (`enrollment_tokens` table),
 *    EnrollmentTokenService, the org-management endpoints under
 *    `/v1/organizations/me/enrollment-tokens`, and the player self-enroll
 *    endpoint `POST /v1/player/enroll`.
 *  - apps/web · the (later) "Enrollment tokens / Provisioning" panel.
 *  - docs/FEATURE_MAP.md · Screens & pairing row (Rule 11).
 *
 * An OWNER/ADMIN mints a one-time, expiring, org-scoped enrollment token; a
 * fresh player opens a deep link carrying the PLAINTEXT token and self-binds
 * with NO on-screen code. Only the SHA-256 hash is ever persisted (mirrors the
 * screen-token scheme); the plaintext is returned exactly ONCE at mint time.
 */

/**
 * Result of minting an enrollment token (`POST /v1/organizations/me/enrollment-tokens`).
 * The {@link token} is the PLAINTEXT value — it is shown exactly ONCE and never
 * recoverable afterwards (only its hash is stored). Build the player deep link as
 * `play.vewport.com?enroll=<token>`.
 */
export interface EnrollmentTokenResult {
  /** The plaintext enrollment token. Shown ONCE; not recoverable after this response. */
  token: string;
  /** The token row id (used to revoke it later). */
  id: string;
  /** ISO-8601 instant the token stops validating. */
  expiresAt: string;
  /** Operator-supplied label, or null. */
  label: string | null;
  /** How many times this token may be consumed before it is exhausted. */
  maxUses: number;
}

/**
 * Non-secret summary of an enrollment token (`GET /v1/organizations/me/enrollment-tokens`).
 * NEVER carries the plaintext token or its hash — only metadata for the
 * management list (label, expiry, usage). `usedAt` is the instant the token was
 * first consumed (null while never used).
 */
export interface EnrollmentTokenSummary {
  id: string;
  label: string | null;
  expiresAt: string;
  usedAt: string | null;
  useCount: number;
  maxUses: number;
  createdAt: string;
}

/**
 * Body of `POST /v1/player/enroll` (UNAUTHENTICATED, P3.2). A fresh player that
 * opened an enrollment deep link posts the {@link enrollmentToken} to self-bind.
 * Optional {@link name} / orientation / resolution mirror the create-screen
 * inputs; when {@link name} is omitted the server auto-names the screen.
 */
export interface PlayerEnrollRequest {
  /** The plaintext enrollment token from the deep link (`?enroll=<token>`). */
  enrollmentToken: string;
  /** Optional screen name. When omitted the server auto-names the screen. */
  name?: string;
  /** Optional orientation; defaults to landscape. */
  orientation?: ScreenOrientation;
  /** Optional native pixel width; defaults to 1920. */
  resolutionW?: number;
  /** Optional native pixel height; defaults to 1080. */
  resolutionH?: number;
}

/**
 * Response of a successful `POST /v1/player/enroll`: the same `{ screen, token,
 * config }` bundle a paired device collects from a pairing-status claim — the
 * player persists the token immediately and boots straight to playback.
 */
export type PlayerEnrollResponse = PlayerPairBundle;
