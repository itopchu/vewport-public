const isDev = process.env.NODE_ENV !== 'production';

// Marketing loads exactly two consent-gated external scripts (gtag.js and the
// PostHog array.js loader — see components/consent/ConsentScripts.tsx), so the
// CSP can stay tight: only those origins plus their beacon endpoints.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''} https://www.googletagmanager.com https://*.posthog.com`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "font-src 'self' data:",
  `connect-src 'self' https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com https://*.posthog.com${isDev ? ' ws: http://localhost:* http://127.0.0.1:*' : ''}`,
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const SECURITY_HEADERS = [
  { key: 'Content-Security-Policy', value: CONTENT_SECURITY_POLICY },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  ...(isDev
    ? []
    : [
        {
          key: 'Strict-Transport-Security',
          value: 'max-age=31536000; includeSubDomains',
        },
      ]),
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  async headers() {
    return [{ source: '/:path*', headers: SECURITY_HEADERS }];
  },
  // Local Windows + pnpm builds set NEXT_OUTPUT=default to skip the
  // standalone trace-copy step (NTFS symlinks issue, see apps/web/next.config.js).
  // Default is `standalone` so Docker prod images can copy a slim build out.
  output: process.env.NEXT_OUTPUT === 'default' ? undefined : 'standalone',
  typedRoutes: false,
  eslint: {
    // NEXT_LINT=off skips ESLint during `next build` — used by the
    // production Docker build, whose filtered install does not fetch
    // the @typescript-eslint/* plugins hoisted to the workspace root.
    // Type-checking still runs (typescript.ignoreBuildErrors stays
    // false); linting remains a CI/local gate.
    ignoreDuringBuilds: process.env.NEXT_LINT === 'off',
  },
  typescript: {
    ignoreBuildErrors: false,
  },
};

module.exports = nextConfig;
