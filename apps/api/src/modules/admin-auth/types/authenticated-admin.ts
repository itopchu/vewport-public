/**
 * The trimmed platform-admin identity attached to `req.user` by
 * {@link AdminJwtStrategy} after a valid admin access token. Deliberately
 * shaped like the tenant `AuthenticatedUser` ({ id, email, … }) so the admin
 * controllers can read `actor.id` / `actor.email` for the platform audit log
 * without change.
 */
export interface AuthenticatedAdmin {
  id: string;
  email: string;
  displayName: string;
  /** False until the admin has armed TOTP — the console gates them to setup. */
  totpEnabled: boolean;
  /**
   * True when this request's token is a RESTRICTED pre-TOTP `enroll` token
   * (the admin has not completed TOTP). {@link RequireActivatedTotpGuard}
   * rejects such a token on every privileged route — so mandatory TOTP is
   * enforced server-side, not merely by the console UI.
   */
  pendingTotp: boolean;
}
