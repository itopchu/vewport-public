import type {
  EmailPreferenceState,
  UpdateEmailPreferencesInput,
} from '@vewport/shared-types';
import { apiGet, apiPatch } from './api-client';

/** Current user's marketing-email preferences (preference center). */
export function getEmailPreferences(): Promise<EmailPreferenceState> {
  return apiGet<EmailPreferenceState>('/me/email-preferences');
}

export function updateEmailPreferences(
  input: UpdateEmailPreferencesInput,
): Promise<EmailPreferenceState> {
  return apiPatch<EmailPreferenceState>('/me/email-preferences', input);
}
