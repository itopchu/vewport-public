'use client';

import { useEffect, useState } from 'react';
import { siteConfig } from '@/lib/site-config';
import { onConsentChange, readConsent, syncConsentMode, type ConsentState } from '@/lib/consent';

/**
 * The ONLY place analytics tags are injected. Renders nothing, and loads
 * nothing until the visitor has granted at least `analytics` or `marketing`
 * consent. Google Consent Mode (set default-denied by the root-layout
 * bootstrap) means even after the tag loads it stores nothing for a category
 * the visitor declined.
 *
 * GA4's gtag.js is injected programmatically inside a post-mount effect — so it
 * is off the critical render path (Core Web Vitals unaffected) and needs no
 * extra dependency. It is disabled entirely when `NEXT_PUBLIC_GA_ID` is unset
 * (mirrors how the OAuth sign-in buttons hide when their provider env is absent), so a
 * build with no GA id ships zero tracking.
 */
export function ConsentScripts(): null {
  const gaId = siteConfig.analytics.gaId;
  const posthogKey = siteConfig.analytics.posthogKey;
  const posthogHost = siteConfig.analytics.posthogHost;
  const [consent, setConsent] = useState<ConsentState | null>(null);

  useEffect(() => {
    setConsent(readConsent());
    return onConsentChange(setConsent);
  }, []);

  // Re-assert the choice to the (possibly already loaded) gtag instance.
  useEffect(() => {
    if (consent) syncConsentMode(consent);
  }, [consent]);

  // Load gtag.js once, only after consent is granted.
  useEffect(() => {
    if (!gaId) return;
    const allowed = !!consent && (consent.analytics || consent.marketing);
    if (!allowed) return;
    if (document.getElementById('ga-src')) return;

    const script = document.createElement('script');
    script.id = 'ga-src';
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${gaId}`;
    document.head.appendChild(script);

    const gtag = (window as unknown as { gtag?: (...args: unknown[]) => void }).gtag;
    gtag?.('js', new Date());
    gtag?.('config', gaId, { anonymize_ip: true });
  }, [gaId, consent]);

  // Load PostHog (EU) once, only after consent is granted; opt out on
  // withdrawal. Dependency-free — the array.js loader defines window.posthog,
  // mirroring the gtag.js injection above. Disabled when the key is unset, so a
  // build with no PostHog key ships zero PostHog.
  useEffect(() => {
    if (!posthogKey) return;
    const w = window as unknown as {
      posthog?: {
        init?: (key: string, opts: Record<string, unknown>) => void;
        opt_in_capturing?: () => void;
        opt_out_capturing?: () => void;
      };
    };
    const allowed = !!consent && (consent.analytics || consent.marketing);
    if (!allowed) {
      w.posthog?.opt_out_capturing?.();
      return;
    }
    if (document.getElementById('posthog-src')) {
      w.posthog?.opt_in_capturing?.();
      return;
    }
    // EU api host -> EU assets host for the loader script.
    const assetHost = posthogHost
      .replace('//eu.i.posthog.com', '//eu-assets.i.posthog.com')
      .replace('//us.i.posthog.com', '//us-assets.i.posthog.com');
    const script = document.createElement('script');
    script.id = 'posthog-src';
    script.async = true;
    script.src = `${assetHost}/static/array.js`;
    script.onload = () => {
      w.posthog?.init?.(posthogKey, {
        api_host: posthogHost,
        person_profiles: 'identified_only',
        capture_pageview: true,
        capture_pageleave: true,
        persistence: 'localStorage+cookie',
      });
    };
    document.head.appendChild(script);
  }, [posthogKey, posthogHost, consent]);

  return null;
}
