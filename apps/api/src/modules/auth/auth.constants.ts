/**
 * Shared throttle configuration for auth-adjacent endpoints.
 * 5 requests per 60 seconds per IP, matching Spec §14.1.
 *
 * Consumed by:
 *   - AuthController (register, login, refresh, forgot-password, reset-password,
 *     accept-invite, verify-email)
 *   - UsersController.resendVerification
 *   - UsersController.changePassword
 */
export const AUTH_THROTTLE = {
  default: { limit: 5, ttl: 60_000 },
} as const;
