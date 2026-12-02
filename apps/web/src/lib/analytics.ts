'use client';

import posthog from 'posthog-js';
import { env } from './env';
import { analyticsConsented } from './consent';
import { sanitizeAnalyticsEvent } from './analytics-privacy';

/**
 * Optional dashboard telemetry is quarantined in this source candidate.
 * SDK1.380.0 queues/retries can send after opt-out, without a supported public
 * cancellation API. Neither a key nor consent can lift this source gate.
 *
 * The dormant candidate defers initialization until consent and rebuilds full
 * events. It permits closed events/route buckets/control tags/funnel booleans
 * and linkable UUIDs, excluding raw URLs, labels, traits, heatmaps and replay.
 * Re-enablement requires dispatch/retry/unload/in-flight revocation proof.
 * Screen analytics/proof-of-play uses a separate first-party implementation.
 */

export type AnalyticsEvent =
  | 'signup_completed'
  | 'onboarding_completed'
  | 'media_uploaded'
  | 'design_created'
  | 'design_published'
  | 'screen_paired'
  | 'content_published';

type AnalyticsProps = Partial<Record<'referred' | 'seededSamples', boolean>>;

const ANALYTICS_TRANSPORT_ACCEPTED = false;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
let initialized = false;
let activeOrgId: string | null = null;
let identifiedUserId: string | null = null;

function enabled(): boolean {
  return ANALYTICS_TRANSPORT_ACCEPTED && typeof window !== 'undefined' && env.posthogKey.length > 0;
}

/** The release gate, configured key and current consent must all pass. */
export function initAnalytics(): void {
  if (initialized || !enabled() || !analyticsConsented()) return;
  posthog.init(env.posthogKey, {
    api_host: env.posthogHost,
    autocapture: true,
    capture_pageview: 'history_change',
    capture_pageleave: true,
    rageclick: true,
    enable_heatmaps: false,
    mask_all_element_attributes: true,
    mask_all_text: true,
    disable_session_recording: true,
    disable_surveys: true,
    disable_product_tours: true,
    disable_conversations: true,
    disable_web_experiments: true,
    disable_external_dependency_loading: true,
    advanced_disable_flags: true,
    capture_performance: false,
    capture_exceptions: false,
    save_campaign_params: false,
    save_referrer: false,
    before_send: (event) => analyticsConsented()
      ? sanitizeAnalyticsEvent(event, {
          projectKey: env.posthogKey,
          pathname: window.location.pathname,
          orgId: activeOrgId,
        })
      : null,
    person_profiles: 'identified_only',
    persistence: 'localStorage+cookie',
    opt_out_capturing_by_default: true,
  });
  initialized = true;
  posthog.opt_in_capturing({ captureEventName: false });
}

/** Synchronize consent; queue cancellation is still a blocked enablement gate. */
export function setAnalyticsConsent(granted: boolean): void {
  if (!enabled()) return;
  if (!granted || !analyticsConsented()) {
    activeOrgId = null;
    identifiedUserId = null;
    if (initialized) {
      posthog.reset(true);
      posthog.opt_out_capturing();
    }
    return;
  }
  if (!initialized) initAnalytics();
  else if (!posthog.has_opted_in_capturing()) {
    posthog.opt_in_capturing({ captureEventName: false });
  }
}

/** Linkable user UUID only; callers cannot attach name/email traits. */
export function identifyUser(userId: string): void {
  if (!initialized || !analyticsConsented() || !UUID.test(userId)) return;
  if (identifiedUserId === userId) return;
  if (identifiedUserId) resetAnalytics();
  identifiedUserId = userId;
  posthog.identify(userId);
}

/** Set or clear the current linkable workspace UUID, without profile traits. */
export function groupOrg(orgId: string | null): void {
  if (!initialized || !analyticsConsented()) return;
  const next = orgId !== null && UUID.test(orgId) ? orgId : null;
  if (next === activeOrgId) return;
  activeOrgId = next;
  posthog.resetGroups();
  if (next) posthog.group('organization', next);
}

/** Closed funnel events, with event-specific boolean filtering at before_send. */
export function track(event: AnalyticsEvent, props?: AnalyticsProps): void {
  if (!initialized || !analyticsConsented()) return;
  posthog.capture(event, props);
}

/** Clear account and workspace attribution, with no traits carried forward. */
export function resetAnalytics(): void {
  activeOrgId = null;
  identifiedUserId = null;
  if (initialized) {
    posthog.reset(true);
    if (analyticsConsented()) posthog.opt_in_capturing({ captureEventName: false });
    else posthog.opt_out_capturing();
  }
}
