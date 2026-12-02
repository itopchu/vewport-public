import type { OrgPlan, OrgRole, SystemRole } from './enums';

export interface JWTPayload {
  sub: string;
  email: string;
  systemRole: SystemRole;
  /**
   * Narrower-than-session token marker. A session access token NEVER carries
   * this claim; tokens minted for one specific step do (e.g. the pre-2FA
   * challenge, `purpose: 'totp'`). `JwtStrategy` rejects any token where it is
   * present, so a step token can never authenticate a request — see the
   * P0 2FA-bypass note in `AuthService.totpChallengeSecret`.
   */
  purpose?: string;
  /**
   * Session generation the token was minted under. Compared against the user's
   * current `tokenVersion` on every request; a mismatch (because the version was
   * bumped by a password reset / 2FA disable) rejects the token. Optional so
   * tokens minted before this field existed validate as generation 0.
   */
  tokenVersion?: number;
  /**
   * Id of the `refresh_tokens` row this access token was minted alongside —
   * the caller's *session* identifier. Used by `GET /auth/sessions` to mark
   * which listed session is the one making the request, and by
   * `POST /auth/sessions/revoke-others` to know which session to spare.
   *
   * It is a row id (UUID), NEVER the refresh token or its hash, so exposing
   * it to the client leaks no credential.
   *
   * Optional: access tokens minted before this claim existed carry no `sid`.
   * Those tokens keep working — the session list degrades to
   * "current session unknown" rather than mislabelling a row or erroring,
   * so the rollout never forces a fleet-wide logout. The claim reappears on
   * the holder's next refresh rotation.
   */
  sid?: string;
  iat: number;
  exp: number;
}

/**
 * Wire view of one active login session (one live `refresh_tokens` chain).
 *
 * Contains NO credential material: `id` is the refresh-token ROW id, never
 * the token or its SHA-256 hash. Safe to render in the dashboard.
 */
export interface UserSession {
  /**
   * Session id — the `refresh_tokens` row id (UUID). This is the value to
   * pass to `DELETE /auth/sessions/:id`.
   */
  id: string;
  /**
   * ISO-8601 instant the user actually signed in, i.e. the creation time of
   * the OLDEST surviving link in this session's rotation chain. Refresh
   * rotation mints a new row each time, so the current row's own timestamp
   * would read as "just now" on every poll; we walk `replacedById` backwards
   * to recover the true sign-in moment. If earlier links have already been
   * pruned (expired rows are deleted), this is the oldest one still on disk.
   */
  createdAt: string;
  /**
   * ISO-8601 instant this session was last used. Derived, not stored: the
   * current refresh row is created at the moment of the login or rotation
   * that produced it, so its creation time IS the session's most recent
   * authentication event. Equals `createdAt` for a session that has not
   * rotated yet.
   */
  lastUsedAt: string;
  /** ISO-8601 instant the session's refresh credential expires. */
  expiresAt: string;
  /** IP recorded at the most recent authentication, or null if not captured. */
  ipAddress: string | null;
  /** User-agent recorded at the most recent authentication, or null. */
  userAgent: string | null;
  /**
   * True for the session making this request. Always false for every row when
   * `currentSessionKnown` is false on the envelope — see {@link UserSessionList}.
   */
  current: boolean;
}

/** Response body of `GET /auth/sessions`. */
export interface UserSessionList {
  /** Active sessions, most recently used first. */
  sessions: UserSession[];
  /**
   * False when the caller's access token predates the `sid` claim, so the
   * current session could not be identified. Every `current` flag is then
   * false — the UI must say "we can't tell which of these is this device"
   * rather than implying none of them is. Resolves itself on the caller's
   * next token refresh.
   */
  currentSessionKnown: boolean;
}

/** Response body of `POST /auth/sessions/revoke-others`. */
export interface RevokeOtherSessionsResult {
  /** Number of sessions revoked (0 when the caller had no other session). */
  revokedCount: number;
}

export interface AuthUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  avatarUrl: string | null;
  emailVerified: boolean;
  systemRole: SystemRole;
  /** Whether the account has TOTP two-factor authentication active. */
  totpEnabled: boolean;
  /**
   * True when the account was created via a federated provider (Google /
   * Apple) and has not yet set a local password. Vewport never keeps
   * "OAuth-only" accounts: such a user is redirected to /set-password and
   * gated out of the app until they choose one. False for every account that
   * registered with email + password (the vast majority).
   */
  mustSetPassword: boolean;
  /**
   * ADR 182 — the org the user last acted in (`users.last_active_org_id`), or
   * null if never set / the org is gone. The web workspace chooser defaults to
   * it when the user belongs to more than one org. Purely a UI hint: it confers
   * no access and every tenant-scoped request is still membership-checked.
   */
  lastActiveOrgId: string | null;
}

export interface AuthOrganization {
  id: string;
  name: string;
  slug: string;
  plan: OrgPlan;
  role: OrgRole;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: string;
  refreshTokenExpiresAt: string;
}

export interface AuthSession extends AuthTokens {
  user: AuthUser;
  organizations: AuthOrganization[];
}

/**
 * Returned by `POST /auth/login` when the account has 2FA active: no
 * tokens are issued yet. The client exchanges `challengeToken` + the
 * authenticator code (or a recovery code) at `POST /auth/2fa/verify`
 * for a real `AuthSession`. The challenge is a short-lived signed token
 * (no DB state) so it can't be replayed past its expiry.
 */
export interface TotpChallenge {
  totpRequired: true;
  challengeToken: string;
  challengeExpiresAt: string;
}

export type LoginResult = AuthSession | TotpChallenge;

export function isTotpChallenge(r: LoginResult): r is TotpChallenge {
  return (r as TotpChallenge).totpRequired === true;
}

/** Result of starting TOTP enrollment (secret shown once, pre-activation). */
export interface TotpEnrollment {
  secret: string;
  otpauthUri: string;
  recoveryCodes: string[];
}
