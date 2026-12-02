import 'reflect-metadata';
import {
  EmailPreferenceCategory,
  SystemRole,
  type EmailPreferenceState,
} from '@vewport/shared-types';
import { EmailPreferencesController } from '../email-preferences.controller';
import type { EmailPreferencesService } from '../email-preferences.service';
import type { UnsubscribeService } from '../unsubscribe.service';
import type { UpdateEmailPreferencesDto } from '../dto/update-email-preferences.dto';
import type { AuthenticatedUser } from '../../auth/types/authenticated-user';

/**
 * Regression coverage for the email-preference center failing in the web app
 * with "Couldn't load your preferences." Vewport has NO global response
 * interceptor — every controller hand-wraps its return in
 * `{ success: true, data: ... }`, and the web client's `parseResponse()` keys
 * off `payload.success`. The GET/PATCH handlers used to return the BARE
 * `EmailPreferenceState`, so the client took the error branch on a 200.
 *
 * These tests pin the envelope: both handlers MUST return
 * `{ success: true, data: <state> }`.
 */

const STATE: EmailPreferenceState = {
  marketingConsent: true,
  marketingConsentAt: '2026-06-01T00:00:00.000Z',
  marketingConsentSource: 'preference_center',
  unsubscribedAt: null,
  pausedUntil: null,
  categories: {
    [EmailPreferenceCategory.PRODUCT]: true,
    [EmailPreferenceCategory.LIFECYCLE]: true,
    [EmailPreferenceCategory.REFERRAL]: false,
  },
};

const USER: AuthenticatedUser = {
  id: 'user-1',
  email: 'fixture-account-3@example.invalid',
  systemRole: SystemRole.USER,
  mustSetPassword: false,
  emailVerified: true,
};

function buildController(): {
  controller: EmailPreferencesController;
  prefs: { getState: jest.Mock; update: jest.Mock };
} {
  const prefs = {
    getState: jest.fn(async (): Promise<EmailPreferenceState> => STATE),
    update: jest.fn(async (): Promise<EmailPreferenceState> => STATE),
  };
  // The unsubscribe service is unused by the GET/PATCH handlers under test.
  const unsub = {} as unknown as UnsubscribeService;
  const controller = new EmailPreferencesController(
    prefs as unknown as EmailPreferencesService,
    unsub,
  );
  return { controller, prefs };
}

describe('EmailPreferencesController — API envelope', () => {
  it('GET wraps the state in { success: true, data: ... }', async () => {
    const { controller, prefs } = buildController();

    const res = await controller.get(USER);

    expect(prefs.getState).toHaveBeenCalledWith('user-1');
    expect(res).toEqual({ success: true, data: STATE });
    expect(res.success).toBe(true);
    expect(res.data).toBe(STATE);
  });

  it('PATCH wraps the updated state in { success: true, data: ... }', async () => {
    const { controller, prefs } = buildController();
    const dto: UpdateEmailPreferencesDto = { unsubscribeAll: true };

    const res = await controller.patch(USER, dto);

    expect(prefs.update).toHaveBeenCalledWith('user-1', dto);
    expect(res).toEqual({ success: true, data: STATE });
    expect(res.success).toBe(true);
    expect(res.data).toBe(STATE);
  });
});
