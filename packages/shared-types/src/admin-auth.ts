/**
 * Platform-admin identity — a SEPARATE auth surface from the tenant
 * (`users`) login. Admin accounts live in their own `admin_users` table,
 * authenticate against their own endpoints (`/v1/admin/auth/*`), and are
 * issued tokens signed with a DIFFERENT secret (`ADMIN_JWT_SECRET`) carrying
 * `aud: 'vewport-admin'`, so a tenant access token can never authenticate as
 * a platform admin and an admin token can never act as a tenant user.
 *
 * Defense in depth: at the edge, `admin.vewport.com` is gated by Cloudflare
 * Zero Trust (email One-Time PIN). Behind that, this identity adds an admin
 * email+password login and mandatory TOTP. See docs/EXTERNAL_PREREQS.md §8.
 */

/** Audience claim that brands a token as belonging to the admin identity. */
export const ADMIN_JWT_AUDIENCE = 'vewport-admin' as const;

export interface AdminJWTPayload {
  /** admin_users.id */
  sub: string;
  email: string;
  /** Always {@link ADMIN_JWT_AUDIENCE}; verified on every request. */
  aud: typeof ADMIN_JWT_AUDIENCE;
  /**
   * Privilege scope of the token. `enroll` is a RESTRICTED token minted when
   * an admin has not yet armed TOTP — the API accepts it ONLY on the TOTP
   * enroll/activate + profile endpoints and rejects it everywhere else, so
   * mandatory TOTP is enforced server-side (not just by the UI). `full` is a
   * normal token, minted once TOTP is active. A token missing this claim is
   * treated as `enroll` (fail-safe — least privilege).
   */
  scope?: 'enroll' | 'full';
  /**
   * Session generation. Bumped on password change / TOTP reset / forced
   * sign-out, which instantly invalidates every previously-minted admin
   * access token. Optional so a token predating the field reads as 0.
   */
  tokenVersion?: number;
  iat: number;
  exp: number;
}

/** The admin profile returned to the admin console (never includes secrets). */
export interface AdminAuthUser {
  id: string;
  email: string;
  displayName: string;
  /** Whether app-level TOTP two-factor is armed for this admin. */
  totpEnabled: boolean;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface AdminAuthTokens {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: string;
  refreshTokenExpiresAt: string;
}

export interface AdminSession extends AdminAuthTokens {
  admin: AdminAuthUser;
  /**
   * True when this admin has not yet enrolled TOTP. TOTP is mandatory for the
   * platform console, so the web gates a `mustEnrollTotp` admin to the TOTP
   * setup screen and refuses every other admin surface until enrollment
   * completes — mirroring the tenant `mustSetPassword` gate.
   */
  mustEnrollTotp: boolean;
}

/**
 * Returned by `POST /v1/admin/auth/login` when the admin already has TOTP
 * armed: no tokens are issued until the authenticator code (or a recovery
 * code) is verified at `POST /v1/admin/auth/2fa/verify`. The challenge is a
 * short-lived signed token (no DB state) so it cannot be replayed past expiry.
 */
export interface AdminTotpChallenge {
  totpRequired: true;
  challengeToken: string;
  challengeExpiresAt: string;
}

export type AdminLoginResult = AdminSession | AdminTotpChallenge;

export function isAdminTotpChallenge(
  r: AdminLoginResult,
): r is AdminTotpChallenge {
  return (r as AdminTotpChallenge).totpRequired === true;
}

/** Result of starting admin TOTP enrollment (secret shown once, pre-activation). */
export interface AdminTotpEnrollment {
  secret: string;
  otpauthUri: string;
  recoveryCodes: string[];
}

/** A row in the admin-account management list (platform staff directory). */
export interface AdminAccountSummary {
  id: string;
  email: string;
  displayName: string;
  isActive: boolean;
  totpEnabled: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}
