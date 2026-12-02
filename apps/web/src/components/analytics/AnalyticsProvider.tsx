'use client';

import { useEffect } from 'react';
import { useAuthStore } from '@/stores/authStore';
import { analyticsConsented, CONSENT_CHANGE_EVENT } from '@/lib/consent';
import {
  groupOrg,
  identifyUser,
  initAnalytics,
  resetAnalytics,
  setAnalyticsConsent,
} from '@/lib/analytics';

/**
 * Optional telemetry honors its release quarantine and current consent.
 * Consent/auth changes resynchronize linkable UUIDs; names and arbitrary traits
 * are excluded. This provider renders no UI and does not gate product actions.
 */
export function AnalyticsProvider(): null {
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const activeOrgId = useAuthStore((s) => s.activeOrgId);

  useEffect(() => {
    const apply = (): void => {
      const granted = analyticsConsented();
      setAnalyticsConsent(granted);
      if (!granted) return;
      initAnalytics();
      if (userId) identifyUser(userId);
      else resetAnalytics();
      groupOrg(userId ? activeOrgId : null);
    };
    apply();
    window.addEventListener(CONSENT_CHANGE_EVENT, apply);
    return () => window.removeEventListener(CONSENT_CHANGE_EVENT, apply);
  }, [userId, activeOrgId]);

  return null;
}
