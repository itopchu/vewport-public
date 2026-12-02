const isDev = process.env.NODE_ENV !== 'production';
const buildWorkers = process.env.NEXT_BUILD_WORKERS?.trim();
if (buildWorkers && !/^[1-8]$/.test(buildWorkers)) {
  throw new Error('NEXT_BUILD_WORKERS must be an integer from 1 to 8');
}

// The dashboard previews customer content (livestream HLS, presigned media,
// arbitrary embed URLs in the designer), so connect/img/media/frame stay
// https-wide; the enforcement value lives in script-src, frame-ancestors,
// object-src and base-uri. Dev additionally needs unsafe-eval + ws: for HMR.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
  // The designer's multi-script font set loads from the Google Fonts CDN
  // (layout.tsx <link> — NOT next/font), so both font origins are required.
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  `img-src 'self' data: blob: https:${isDev ? ' http://localhost:* http://127.0.0.1:*' : ''}`,
  `media-src 'self' blob: https:${isDev ? ' http://localhost:* http://127.0.0.1:*' : ''}`,
  // Fonts: the curated multi-script set loads from the Google Fonts CDN
  // (fonts.gstatic.com), and ORG-uploaded brand fonts (ADR 179) load via the
  // media gateway / cdn (prod token `/m/<token>/…` URLs, dev presign) — an
  // un-enumerable, env-driven origin set, so `https:` matches the same
  // customer-content rationale as img/media above. FontFace fetches are
  // CORS-enforced, so the gateway/bucket must also send ACAO (see nginx conf).
  `font-src 'self' data: https:${isDev ? ' http://localhost:* http://127.0.0.1:*' : ''}`,
  // `data:`/`blob:` in connect-src: the design engine FETCHES data-URI image
  // payloads when serializing canvases (SerializationManager) — inert local
  // data, not an exfiltration channel.
  `connect-src 'self' https: wss: data: blob:${isDev ? ' ws: http://localhost:* http://127.0.0.1:*' : ''}`,
  "frame-src 'self' https:",
  "worker-src 'self' blob:",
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
  // App Router keeps the initial document's policy across client navigation.
  // Pairing may be opened after login or from any dashboard entry document.
  { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=()' },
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
  // Production / docker images set NEXT_OUTPUT=standalone (or omit the env
  // var entirely on CI, which still flips to standalone via the default
  // below). Local Windows + pnpm builds set NEXT_OUTPUT=default to skip the
  // standalone trace-copy step, which fails with EPERM on Windows because
  // pnpm's CAS layout uses NTFS junctions/symlinks the trace-copy can't
  // recreate without elevated privileges.
  output: process.env.NEXT_OUTPUT === 'default' ? undefined : 'standalone',
  // The in-app `/help/[slug]` viewer reads its markdown from
  // `src/content/user-guide/*.md` at request time (`guides.ts` → `readFile`).
  // Those `.md` files are never statically imported, so @vercel/nft can't
  // trace them into the standalone bundle — without this the page 404s in
  // production (the read throws → the route `notFound()`s). Force the tracer
  // to copy the guides into `.next/standalone`. Keyed on the route AND scoped
  // globally so a refactor of the page path can't silently drop the include.
  outputFileTracingIncludes: {
    '/help/[slug]': ['./src/content/user-guide/**/*.md'],
    '*': ['./src/content/user-guide/**/*.md'],
  },
  transpilePackages: [
    '@vewport/shared-types',
    '@vewport/design-engine',
    '@vewport/animation-engine',
    '@vewport/ui',
  ],
  // Next 15 promoted `typedRoutes` from `experimental` to a top-level
  // option. We keep it disabled to match the pre-upgrade behaviour.
  typedRoutes: false,
  experimental: {
    ...(buildWorkers ? { cpus: Number(buildWorkers) } : {}),
    // Trims peak webpack memory during `next dev` compilation — the
    // dashboard's dev server is the heaviest container in the stack
    // (designer + Fabric + GSAP + 5 transpiled workspace packages).
    // Reduces RAM at a small cost to incremental-rebuild speed.
    webpackMemoryOptimizations: true,
    // Next 15 dropped the client router cache for dynamic page
    // segments (default `dynamic: 0`), so every sidebar/tab click
    // re-tore the page tree, re-fired `loading.tsx`, and re-fetched —
    // the dashboard felt like it "forgot" itself on every navigation.
    // Restore Next-14-like behaviour: keep visited dynamic routes
    // warm for a minute, static layouts for five. Mutations still
    // trigger `router.refresh()` paths, so freshness isn't compromised.
    staleTimes: {
      dynamic: 60,
      static: 300,
    },
  },
  eslint: {
    // NEXT_LINT=off skips ESLint during `next build` — used by the
    // production Docker build, whose filtered install
    // (`--filter @vewport/web...`) does not fetch the
    // @typescript-eslint/* plugins hoisted to the workspace root.
    // Type-checking still runs (typescript.ignoreBuildErrors stays
    // false); linting remains a CI/local gate.
    ignoreDuringBuilds: process.env.NEXT_LINT === 'off',
  },
  typescript: {
    ignoreBuildErrors: false,
  },
  // Legacy Layout → VideoWall rename (Phase 5): the feature moved from
  // `/layouts` to `/video-walls`. Permanently redirect any lingering
  // bookmarks / muscle-memory links (list, detail `/:id`, editor
  // `/:id/edit`) to the new path so nothing 404s.
  async redirects() {
    return [
      { source: '/layouts', destination: '/video-walls', permanent: true },
      {
        source: '/layouts/:path*',
        destination: '/video-walls/:path*',
        permanent: true,
      },
    ];
  },
};

// Wrap the config with @sentry/nextjs only when:
//   1. The package is actually installed (the require-resolve check),
//   2. A DSN is configured (so local dev doesn't upload source maps).
// This lets typecheck + dev continue to work before the main agent
// runs `pnpm add @sentry/nextjs`.
/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires, global-require */
function wrapWithSentry(baseConfig) {
  const dsn = process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN;
  if (!dsn || dsn.length === 0) {
    return baseConfig;
  }

  try {
    require.resolve('@sentry/nextjs');
  } catch {
    // Package not installed — skip wrap silently.
    return baseConfig;
  }

  const { withSentryConfig } = require('@sentry/nextjs');
  return withSentryConfig(
    baseConfig,
    {
      // Build-time source-map upload. Silent unless credentials are set
      // (SENTRY_AUTH_TOKEN / SENTRY_ORG / SENTRY_PROJECT); if absent,
      // the plugin no-ops without failing the build.
      silent: true,
      org: process.env.SENTRY_ORG,
      project: process.env.SENTRY_PROJECT,
    },
    {
      // Runtime: inject Sentry instrumentation into the client bundle.
      hideSourceMaps: true,
      disableLogger: true,
      automaticVercelMonitors: false,
    },
  );
}
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires, global-require */

// Wrap the config with @next/bundle-analyzer when ANALYZE=true.
// Lazy-required so a missing dev-dep does not break dev/typecheck.
/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires, global-require */
function wrapWithBundleAnalyzer(baseConfig) {
  if (process.env.ANALYZE !== 'true') {
    return baseConfig;
  }
  try {
    require.resolve('@next/bundle-analyzer');
  } catch {
    // Package not installed — emit a one-line note and return base.
    // eslint-disable-next-line no-console
    console.warn(
      '[next.config] ANALYZE=true but @next/bundle-analyzer is not installed; skipping wrap.',
    );
    return baseConfig;
  }
  const withBundleAnalyzer = require('@next/bundle-analyzer')({
    enabled: true,
  });
  return withBundleAnalyzer(baseConfig);
}
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires, global-require */

// next-intl plugin — provides per-request locale + messages to the
// server runtime via `./src/i18n/request.ts`. Cookie-based locale, no
// URL `[locale]` segment (dashboard is auth-gated; no SEO hreflang
// need). Wrap order is important: next-intl wraps the BASE config so
// the Sentry + bundle-analyzer wrappers still see (and can themselves
// wrap) the next-intl-augmented config.
/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires, global-require */
const createNextIntlPlugin = require('next-intl/plugin');
const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires, global-require */

module.exports = wrapWithBundleAnalyzer(wrapWithSentry(withNextIntl(nextConfig)));
