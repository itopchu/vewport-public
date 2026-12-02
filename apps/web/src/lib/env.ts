const apiBaseFromEnv = process.env.NEXT_PUBLIC_API_URL;

export const env = {
  controlledUploadsEnabled: process.env.NEXT_PUBLIC_CONTROLLED_UPLOADS_ENABLED === 'true',
  apiBaseUrl: (apiBaseFromEnv ?? 'http://localhost:4000/v1').replace(/\/$/, ''),
  appUrl: (process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000').replace(/\/$/, ''),
  playerUrl: (process.env.NEXT_PUBLIC_PLAYER_URL ?? 'http://localhost:3001').replace(/\/$/, ''),
  // The public marketing site (vewport.com). The auth pages link back to it
  // so a visitor who landed on the dashboard/admin login can get home.
  marketingUrl: (process.env.NEXT_PUBLIC_MARKETING_URL ?? 'http://localhost:4403').replace(/\/$/, ''),
  // Product analytics (PostHog). Empty key = analytics disabled entirely.
  // Trackers only ever run after the visitor grants analytics consent.
  posthogKey: process.env.NEXT_PUBLIC_POSTHOG_KEY ?? '',
  posthogHost: (process.env.NEXT_PUBLIC_POSTHOG_HOST ?? 'https://eu.i.posthog.com').replace(/\/$/, ''),
  // Referrals program — DARK by default (there is no live referral program
  // yet). When false, the sidebar nav item, the /referrals dashboard, and the
  // referral email-preference category are all hidden. Flip
  // NEXT_PUBLIC_REFERRALS_ENABLED=true to surface them once the program is live.
  referralsEnabled: process.env.NEXT_PUBLIC_REFERRALS_ENABLED === 'true',
  // Kiosk (+ sites, which exist only to scope kiosks) — DARK by default: the
  // platform ships signage-first, so every kiosk surface (sidebar section,
  // /kiosk pages, the screen-detail KioskSection, site pickers/switcher, the
  // sites settings page, and the kiosk/sites help cards) is hidden. Flip
  // NEXT_PUBLIC_KIOSK_ENABLED=true to light the kiosk system back up.
  kioskEnabled: process.env.NEXT_PUBLIC_KIOSK_ENABLED === 'true',
  // SAML SSO — DARK by default: the feature is fully implemented (API +
  // settings card + login slug panel) but not offered yet, so every SAML
  // surface (the settings/security SamlSettingsCard and the login page's
  // "Sign in with SSO" panel) is hidden while the flag is absent/false. Flip
  // NEXT_PUBLIC_SAML_ENABLED=true to surface it. Code stays shipped either
  // way — this gates visibility only; the API endpoints are untouched.
  samlEnabled: process.env.NEXT_PUBLIC_SAML_ENABLED === 'true',
} as const;
