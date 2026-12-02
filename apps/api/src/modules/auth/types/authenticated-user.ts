import type { SystemRole } from '@vewport/shared-types';

export interface AuthenticatedUser {
  id: string;
  email: string;
  systemRole: SystemRole;
  /**
   * True for a federated account that still owes a local password. The web app
   * gates such a user to /set-password; TenantGuard additionally refuses every
   * tenant-scoped mutation server-side so the gate can't be bypassed by calling
   * the API directly.
   */
  mustSetPassword: boolean;
  /**
   * Mailbox proof (ADR 196). False until the user consumes an emailed
   * verification (or password-reset) token. The web app gates an unverified
   * user to /verify-email/pending; TenantGuard additionally refuses every
   * tenant-scoped mutation server-side — the same enforcement pair as
   * `mustSetPassword` — so registration alone no longer yields a usable
   * account on an unproven mailbox.
   */
  emailVerified: boolean;
  /**
   * The `refresh_tokens` row id this request's access token was minted
   * alongside — i.e. which login session is talking to us. Read from the
   * token's `sid` claim.
   *
   * Undefined for an access token minted before the claim existed. Consumers
   * MUST treat undefined as "current session unknown" and degrade, never
   * guess: `revokeOtherSessions` refuses outright rather than risk revoking
   * the caller's own session.
   */
  sessionId?: string;
}
