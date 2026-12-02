/**
 * Public site configuration. Server- and client-safe.
 *
 * Production: vewport.com → app.vewport.com.
 * Development: defaults to localhost mappings used in docker-compose.yml.
 *
 * The values flow from `NEXT_PUBLIC_*` env so a single env file can
 * point local builds at the dev API while CI builds point at prod.
 */
export const siteConfig = {
  name: 'Vewport',
  tagline: 'Digital signage that runs itself.',
  url: process.env.NEXT_PUBLIC_MARKETING_URL ?? 'http://localhost:4403',
  appUrl: process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:4401',
  /**
   * Analytics config. Every value is optional — an unset id disables that
   * tracker entirely (the consent layer renders nothing), so a build with no
   * ids ships zero tracking. Trackers only ever load behind explicit consent.
   */
  analytics: {
    gaId: process.env.NEXT_PUBLIC_GA_ID,
    /** PostHog (EU) product analytics — both required, consent-gated. */
    posthogKey: process.env.NEXT_PUBLIC_POSTHOG_KEY,
    posthogHost: process.env.NEXT_PUBLIC_POSTHOG_HOST ?? 'https://eu.i.posthog.com',
  },
  links: {
    register: () => `${siteConfig.appUrl}/register`,
    login: () => `${siteConfig.appUrl}/login`,
  },
} as const;
