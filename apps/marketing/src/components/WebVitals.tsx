'use client';

import { useReportWebVitals } from 'next/web-vitals';

/**
 * Field Core Web Vitals reporter. `useReportWebVitals` fires once per metric
 * (LCP, INP, CLS, FCP, TTFB) with the real user's measurement. We forward each
 * to Google Analytics as a `web_vitals` event — but ONLY through the `gtag`
 * that the consent layer loaded, so nothing is sent unless the visitor granted
 * analytics consent (no gtag = no-op). Renders nothing.
 *
 * This gives field CWV (real visitors) to complement lab Lighthouse, and is the
 * signal Search Console's Core Web Vitals report ultimately reflects.
 */
export function WebVitals(): null {
  useReportWebVitals((metric) => {
    const gtag = (window as unknown as { gtag?: (...args: unknown[]) => void }).gtag;
    if (typeof gtag !== 'function') return;
    gtag('event', metric.name, {
      event_category: 'web_vitals',
      // CLS is sub-unit; GA wants integers, so scale it ×1000 like Google's
      // own example. Everything else is milliseconds.
      value: Math.round(metric.name === 'CLS' ? metric.value * 1000 : metric.value),
      metric_id: metric.id,
      metric_value: metric.value,
      metric_rating: metric.rating,
      non_interaction: true,
    });
  });
  return null;
}
