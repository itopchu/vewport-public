import type { AuthUser } from '@vewport/shared-types';
import { ApiError, apiPatch, apiPost, apiPostVoid, apiRequest } from './api-client';

export interface UpdateProfilePayload {
  firstName?: string;
  lastName?: string;
  avatarUrl?: string | null;
}

export interface ChangePasswordPayload {
  currentPassword: string;
  newPassword: string;
}

export interface DeleteAccountPayload {
  password: string;
  confirmEmail: string;
  /** Authenticator/recovery code — required when the account has 2FA enabled. */
  totpCode?: string;
}

export interface DeleteAccountResult {
  deletedOrganizations: number;
  leftOrganizations: number;
}

export function updateProfile(payload: UpdateProfilePayload): Promise<AuthUser> {
  return apiPatch<AuthUser>('/users/me', payload);
}

export function changePassword(payload: ChangePasswordPayload): Promise<void> {
  return apiPostVoid('/users/me/change-password', payload);
}

/**
 * Set the FIRST local password for a federated (Google/Apple) account that has
 * none yet (clears the `mustSetPassword` gate). Returns the refreshed user so
 * the caller can update the auth store and let the user into the app.
 */
export function setInitialPassword(password: string): Promise<AuthUser> {
  return apiPost<AuthUser>('/users/me/set-password', { password });
}

export function resendVerificationEmail(): Promise<void> {
  return apiPostVoid('/users/me/resend-verification', {});
}

/**
 * Permanently delete the current account. Re-authenticates with the password
 * and a retyped email. On success the caller MUST clear the local session —
 * every server-side token is already revoked and the account is locked out.
 * A 409 with `code === 'OWNER_HAS_MEMBERS'` means an owned workspace still has
 * other members (its `details.organizations` lists them).
 */
export async function deleteAccount(
  payload: DeleteAccountPayload,
): Promise<DeleteAccountResult> {
  const result = await apiRequest<DeleteAccountResult>('/users/me', {
    method: 'DELETE',
    body: payload,
  });
  if (result === null) {
    throw new ApiError(
      500,
      'EMPTY_RESPONSE',
      'Expected response body but got none.',
      null,
    );
  }
  return result;
}
