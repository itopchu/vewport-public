import { ApiError } from '@/lib/api-client';

/**
 * Machine-readable code the API puts on the 400 it returns when a password-set
 * path refuses a password the account has used recently.
 *
 * Paired with `PASSWORD_REUSED_CODE` in
 * `apps/api/src/modules/users/password-history.service.ts` — the two literals
 * must stay identical. This mirrors how `PLAN_LIMIT_EXCEEDED`, `ORG_SUSPENDED`
 * and `OWNER_HAS_MEMBERS` are already paired across the boundary.
 */
export const PASSWORD_REUSED_CODE = 'PASSWORD_REUSED';

/**
 * True when `error` is the API's password-reuse rejection.
 *
 * Callers use this to swap the API's English sentence for the localised
 * `auth.shared.passwordReused` string. Every other API error keeps its
 * server-supplied message, so this narrows rather than swallows.
 */
export function isPasswordReusedError(error: unknown): boolean {
  return error instanceof ApiError && error.code === PASSWORD_REUSED_CODE;
}
