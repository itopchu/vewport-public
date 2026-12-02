import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => ({
  init: vi.fn(), capture: vi.fn(), identify: vi.fn(), group: vi.fn(),
  reset: vi.fn(), resetGroups: vi.fn(), opt_in_capturing: vi.fn(),
  opt_out_capturing: vi.fn(), has_opted_in_capturing: vi.fn(),
}));
vi.mock('posthog-js', () => ({ default: sdk }));
vi.mock('../env', () => ({ env: { posthogKey: 'owned_synthetic_project', posthogHost: 'https://collector.invalid' } }));

import {
  groupOrg, identifyUser, initAnalytics, resetAnalytics, setAnalyticsConsent, track,
} from '../analytics';

function consent(granted: boolean): void {
  document.cookie = 'vewport.consent=' + encodeURIComponent(JSON.stringify({ analytics: granted, marketing: false })) + '; Path=/';
}

describe('optional product telemetry source quarantine', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    document.cookie = 'vewport.consent=; Max-Age=0; Path=/';
  });

  it.each([false, true])('does not initialize or dispatch with configured key and consent=%s', (granted) => {
    consent(granted);
    initAnalytics();
    setAnalyticsConsent(granted);
    identifyUser('11111111-1111-4111-8111-111111111111');
    groupOrg('22222222-2222-4222-8222-222222222222');
    track('signup_completed', { referred: true });
    track('onboarding_completed', { seededSamples: true });
    resetAnalytics();
    groupOrg(null);
    for (const fn of Object.values(sdk)) expect(fn).not.toHaveBeenCalled();
  });

  it('cannot reopen via repeated consent changes or malformed identity inputs', () => {
    for (const granted of [true, false, true]) {
      consent(granted);
      setAnalyticsConsent(granted);
      initAnalytics();
      identifyUser('private@example.invalid');
      groupOrg('PRIVATE_ORGANIZATION');
      track('design_created');
      resetAnalytics();
    }
    for (const fn of Object.values(sdk)) expect(fn).not.toHaveBeenCalled();
  });
});
