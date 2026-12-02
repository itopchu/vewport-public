/**
 * External video STREAM support — the operator can stream an external
 * live/VOD source (HLS `.m3u8` or progressive `file` mp4/webm) directly
 * into a composition placement, optionally behind an authenticated
 * connection. This complements the already-shipped iframe EMBED path:
 * a STREAM plays in a real `<video>` element (so hls.js / native HLS
 * recovery + adaptive bitrate apply), whereas an EMBED frames a
 * third-party page.
 *
 * SECURITY CONTRACT — the single most important invariant in this module:
 * the auth **secret** (password / bearer token / header value / signing
 * key) is WRITE-ONLY. It is encrypted at rest (AES-256-GCM) in
 * `stream_connections.secret_ciphertext`, decrypted ONLY server-side
 * inside the player-payload resolver, and is NEVER present in any response
 * DTO, media-list JSON, or log line. The dashboard view ({@link
 * StreamConnection}) carries only a boolean `hasSecret` + a masked
 * `secretHint`. The player view ({@link ResolvedStreamAuth}) carries only
 * the minimal, already-applied auth material (a short-lived signed URL, or
 * the exact request headers to set) — never the raw secret.
 *
 * Framework-free, zero dependencies — safe to import from the renderer
 * (browser), the API (Node), and the web app alike.
 */

import { StreamAuthType, StreamProtocol } from './enums';

/**
 * Dashboard-facing view of a stream's authenticated connection. This is
 * what `GET`/list/write endpoints serialize — it deliberately has NO
 * `secret` / `secretCiphertext` field of any kind (a compile-time
 * guarantee enforced by `StreamConnectionResponseDto`). A consumer can
 * tell whether a secret is configured (`hasSecret`) and show a masked
 * preview (`secretHint`, e.g. the last 4 chars) without ever receiving
 * the value.
 */
export interface StreamConnection {
  id: string;
  organizationId: string;
  mediaAssetId: string;
  authType: StreamAuthType;
  /** Basic-auth username (or null when not BASIC / unset). Not a secret. */
  username: string | null;
  /** Custom header name for HEADER auth (or null when not HEADER / unset). */
  headerName: string | null;
  /**
   * For SIGNED_URL auth: an operator-supplied endpoint the API calls
   * server-side to mint/refresh a short-lived URL. Null ⇒ the API signs
   * the stored URL itself (pass-through signing). Not a secret.
   */
  refreshEndpoint: string | null;
  /** True when an encrypted secret is stored for this connection. */
  hasSecret: boolean;
  /**
   * A short, non-reversible preview of the secret (last 4 chars, or
   * `'••••'` for very short secrets). Null when no secret is stored. NEVER
   * the full secret.
   */
  secretHint: string | null;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Player-facing resolved auth for a stream. Produced server-side by the
 * `StreamAuthResolver` AFTER decrypting the secret. The device receives
 * ONLY the discriminated result below — never the raw secret:
 *
 *   - `none`      — no credentials; play the URL as-is.
 *   - `signedUrl` — the resolved `content.url` has already been replaced
 *                   with a short-lived signed URL; `expiresAt` is when it
 *                   stops working (informational — the player refetches
 *                   its config well before then).
 *   - `headers`   — the player must set these exact request headers on the
 *                   stream fetch (via hls.js `xhrSetup` for HLS, or — for a
 *                   `file` source — they are pre-applied where possible).
 *                   `withCredentials` toggles XHR credential mode (true for
 *                   Basic so the browser keeps the session, false for token
 *                   schemes that ride entirely in the header).
 */
export type ResolvedStreamAuth =
  | { mode: 'none' }
  | { mode: 'signedUrl'; expiresAt: string }
  | { mode: 'headers'; headers: Record<string, string>; withCredentials: boolean };

/**
 * Re-exported for ergonomic single-import consumers; the canonical
 * definitions live in `enums.ts`.
 */
export { StreamProtocol, StreamAuthType };
