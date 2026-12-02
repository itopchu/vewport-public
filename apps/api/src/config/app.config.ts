import { z } from 'zod';

const booleanString = z
  .enum(['true', 'false'])
  .transform((v) => v === 'true');

export const envSchema = z.object({
  // Application
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  APP_NAME: z.string().min(1).default('Vewport'),
  APP_URL: z.string().url(),
  API_URL: z.string().url(),
  PLAYER_URL: z.string().url(),
  API_PREFIX: z.string().min(1).default('v1'),
  PORT: z.coerce.number().int().positive().default(4000),

  // Read-only purchase-proof authenticity, separate from legacy subscription enforcement.
  // No issuer private key or provider activation is accepted by this surface.
  SOFTWARE_PURCHASE_STATUS_ENABLED: booleanString.prefault('false'),
  SOFTWARE_PURCHASE_PROOF: z.string().max(65_536).default(''),
  SOFTWARE_PURCHASE_PUBLIC_KEYS: z.string().max(8192).default('{}'),
  SOFTWARE_PURCHASE_PROOF_MAX_BYTES: z.coerce.number().int().min(512).max(65_536).default(8192),
  // Explicit self-deployed profile: purchased exact core version, independent
  // of hosted subscription caps. Local content never enters rent-driven purge.
  SOFTWARE_SELF_DEPLOYED_ENABLED: booleanString.prefault('false'),
  SOFTWARE_SELF_DEPLOYED_STORAGE_MB: z.coerce.number().int().min(1).max(1_048_576).default(100),

  // Database
  DB_HOST: z.string().min(1),
  DB_PORT: z.coerce.number().int().positive().default(5432),
  DB_NAME: z.string().min(1),
  DB_USER: z.string().min(1),
  DB_PASSWORD: z.string().min(1),
  DB_SSL: booleanString.prefault('false'),
  DB_LOGGING: booleanString.prefault('false'),
  // Auto-run pending TypeORM migrations on api boot. Defaults to true in
  // dev (NODE_ENV !== 'production') and false in prod (operator runs
  // `pnpm db:migrate` from the deploy pipeline). Override either way here.
  DB_AUTO_MIGRATE: booleanString.optional(),

  // Redis
  REDIS_HOST: z.string().min(1),
  REDIS_PORT: z.coerce.number().int().positive().default(6379),
  REDIS_PASSWORD: z.string().optional(),
  REDIS_DB: z.coerce.number().int().min(0).default(0),
  REDIS_TLS: booleanString.prefault('false'),
  REDIS_SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(100).max(10_000).default(1500),

  // JWT / Auth
  JWT_SECRET: z.string().min(32),
  JWT_EXPIRES_IN: z.string().min(1).default('15m'),
  JWT_REFRESH_SECRET: z.string().min(32),
  JWT_REFRESH_EXPIRES_IN: z.string().min(1).default('30d'),

  // ── Platform-admin identity (admin.vewport.com — docs/EXTERNAL_PREREQS §8) ──
  // The platform-admin console authenticates against a SEPARATE identity store
  // (admin_users) with tokens signed by a DIFFERENT secret than the tenant JWT
  // and an `aud: vewport-admin` claim, so a tenant token can never act as admin
  // and vice versa. Both secrets are OPTIONAL so dev/CI boot without them; when
  // unset the admin-auth endpoints return 503 (admin login disabled) rather than
  // crashing boot — same dark posture as billing/OAuth. In production they MUST
  // be set, MUST differ from each other and from JWT_SECRET (enforced in
  // validateEnv below). Generate each with `openssl rand -hex 32`. The
  // `.or(literal('').transform(undefined))` idiom treats an empty compose
  // default (`${ADMIN_JWT_SECRET:-}`) as UNSET rather than a too-short string.
  ADMIN_JWT_SECRET: z
    .string()
    .min(32)
    .optional()
    .or(z.literal('').transform(() => undefined)),
  ADMIN_JWT_REFRESH_SECRET: z
    .string()
    .min(32)
    .optional()
    .or(z.literal('').transform(() => undefined)),
  ADMIN_JWT_EXPIRES_IN: z.string().min(1).default('15m'),
  ADMIN_JWT_REFRESH_EXPIRES_IN: z.string().min(1).default('7d'),
  // First-admin bootstrap (apps/api/scripts/seed-admin.ts). When BOTH are set
  // and no admin_users row exists, the seed script creates the initial platform
  // admin. No-op once any admin exists. Never read by the running api.
  ADMIN_BOOTSTRAP_EMAIL: z
    .string()
    .email()
    .optional()
    .or(z.literal('').transform(() => undefined)),
  ADMIN_BOOTSTRAP_PASSWORD: z
    .string()
    .min(12)
    .optional()
    .or(z.literal('').transform(() => undefined)),

  // ── Cloudflare Zero Trust Access — origin verification (Layer 2, DARK) ──
  // When CF_ACCESS_TEAM_DOMAIN + CF_ACCESS_AUD are both set, the api verifies
  // the `Cf-Access-Jwt-Assertion` header Cloudflare injects on requests that
  // passed the edge Access policy (email OTP), against the team's public keys
  // (https://<team>.cloudflareaccess.com/cdn-cgi/access/certs), and rejects any
  // admin request missing/with an invalid assertion. OFF by default (both unset)
  // so the app deploys before the Access app is provisioned; flip on after CF is
  // wired. CF_ACCESS_TEAM_DOMAIN is e.g. `fzsallround` (the team name) or the
  // full `fzsallround.cloudflareaccess.com`; CF_ACCESS_AUD is the Application
  // Audience (AUD) tag of the admin.vewport.com Access app.
  CF_ACCESS_TEAM_DOMAIN: z
    .string()
    .optional()
    .or(z.literal('').transform(() => undefined)),
  CF_ACCESS_AUD: z
    .string()
    .optional()
    .or(z.literal('').transform(() => undefined)),

  // Shared secret proving a `/v1/admin/*` request arrived through the
  // admin.vewport.com reverse proxy (the Next.js gateway behind Cloudflare Zero
  // Trust), not the public api host. The `AdminProxyGuard` 404s any admin
  // request lacking it. Must equal the web gateway's `ADMIN_PROXY_SECRET`. Empty
  // ⇒ guard is dark (direct access allowed) so the app boots before rollout.
  ADMIN_PROXY_SECRET: z
    .string()
    .optional()
    .or(z.literal('').transform(() => undefined)),

  // Storage
  STORAGE_DRIVER: z.enum(['minio', 's3']).default('minio'),
  // Provider addressing is independent of its brand. Empty preserves the
  // legacy MinIO=true / S3=false fallback for existing environments.
  STORAGE_FORCE_PATH_STYLE: booleanString.optional().or(z.literal('').transform(() => undefined)),
  STORAGE_HEALTH_TIMEOUT_MS: z.coerce.number().int().min(100).max(30000).default(3000),
  STORAGE_ENDPOINT: z.string().url().optional().or(z.literal('').transform(() => undefined)),
  // Browser-facing endpoint for presigned URLs and public asset paths.
  // Defaults to STORAGE_ENDPOINT when not set, which is correct for prod
  // (api and browser hit the same hostname). In docker-compose dev the
  // api lives on the internal `minio:9000` while the browser on the host
  // can only reach `localhost:<MINIO_HOST_PORT>`, so this must be set
  // separately.
  STORAGE_PUBLIC_ENDPOINT: z.string().url().optional().or(z.literal('').transform(() => undefined)),
  STORAGE_REGION: z.string().min(1).default('us-east-1'),
  STORAGE_BUCKET: z.string().min(1),
  STORAGE_ACCESS_KEY: z.string().min(1),
  STORAGE_SECRET_KEY: z.string().min(1),
  STORAGE_CDN_URL: z.string().optional(),
  STORAGE_USE_SSL: booleanString.prefault('false'),

  // ── Media delivery (plans/private-media-gateway.md) ──────────────────────
  // How MediaUrlSigner.signKey turns a bucket key into a browser URL:
  //   presign (default): rotating presigned S3 GET. Correct security ONLY if
  //     the bucket is private; the rotating X-Amz signature defeats the CDN
  //     edge cache (every fetch is a fresh URL → MISS → origin pull).
  //   token: stable `<cdn>/m/<token>/<key>` served by the media-gateway
  //     (nginx secure_link). Stable ⇒ edge-cacheable fleet-wide; unguessable
  //     ⇒ the bucket can be de-exposed. Requires MEDIA_URL_SECRET +
  //     STORAGE_CDN_URL (or STORAGE_PUBLIC_ENDPOINT); MediaTokenService throws
  //     at boot if token mode is selected without them. Ships DARK (presign)
  //     — flip to token only after the gateway is on the cdn ingress.
  MEDIA_DELIVERY: z.enum(['presign', 'token']).default('presign'),
  // Secret shared with the media-gateway's `secure_link_md5`. Only consulted
  // in token mode. `.or(literal('').transform(undefined))` so an empty compose
  // default (`${MEDIA_URL_SECRET:-}`) reads as UNSET rather than a value —
  // same idiom as STORAGE_ENDPOINT above. Generate with `openssl rand -hex 32`.
  MEDIA_URL_SECRET: z
    .string()
    .optional()
    .or(z.literal('').transform(() => undefined)),

  // Stripe / Billing
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_PUBLISHABLE_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  STRIPE_PRICE_STARTER: z.string().optional(),
  STRIPE_PRICE_PROFESSIONAL: z.string().optional(),
  STRIPE_PRICE_BUSINESS: z.string().optional(),
  STRIPE_PRICE_ADDON_SCREEN: z.string().optional(),
  STRIPE_PRICE_ADDON_STORAGE: z.string().optional(),
  // Track C (Phase 5) canonical billing env vars.
  BILLING_STUB_MODE: booleanString.prefault('true'),
  // Fail-fast guard: in production, stubbed (no-charge) billing must be an
  // explicit, auditable choice. BILLING_STUB_MODE defaults to 'true', so a
  // prod deploy that simply forgets to configure Stripe would otherwise run
  // fake billing silently. When NODE_ENV=production AND BILLING_STUB_MODE is
  // on AND this is not 'true', StripeService refuses to boot.
  BILLING_ALLOW_STUB_IN_PROD: booleanString.prefault('false'),
  BILLING_PRICE_STARTER: z.string().optional(),
  BILLING_PRICE_PROFESSIONAL: z.string().optional(),
  BILLING_PRICE_ENTERPRISE: z.string().optional(),
  // Annual SKUs for the two named tiers. Optional: when unset, the
  // `interval: 'year'` checkout form returns a clean 400 ("not available")
  // and the plan stays monthly-only — no crash, mirroring the other dark
  // billing config.
  BILLING_PRICE_STARTER_ANNUAL: z.string().optional(),
  BILLING_PRICE_PROFESSIONAL_ANNUAL: z.string().optional(),
  BILLING_PRICE_SCREEN_ADDON: z.string().optional(),
  // Dunning grace: how many days a past-due org keeps its paid plan/limits
  // before the hourly grace sweep downgrades it to FREE. Stripe keeps
  // retrying the charge during this window; a successful payment clears the
  // grace state and nothing changes for the customer.
  BILLING_DUNNING_GRACE_DAYS: z.coerce.number().int().min(1).default(14),
  BILLING_DUNNING_RECONCILIATION_ENABLED: booleanString.prefault('false'),
  BILLING_DUNNING_READ_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(5000),
  BILLING_DUNNING_MAX_PROVIDER_READS: z.coerce.number().int().min(1).max(16).default(4),
  // Opt-in durable failed/SCA notices. SQL intent remains inspectable when off.
  BILLING_NOTICE_INTENTS_ENABLED: booleanString.prefault('false'),
  BILLING_NOTICE_INTERVAL_MS: z.coerce.number().int().min(1000).max(60_000).default(5000),
  BILLING_NOTICE_BATCH_SIZE: z.coerce.number().int().min(1).max(50).default(10),
  BILLING_NOTICE_MAX_RECIPIENTS: z.coerce.number().int().min(1).max(100).default(25),
  BILLING_NOTICE_MAX_ROWS_PER_ORG: z.coerce.number().int().min(1).max(10_000).default(1000),
  BILLING_NOTICE_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  BILLING_NOTICE_IO_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(5000),
  BILLING_NOTICE_RETRY_BASE_MS: z.coerce.number().int().min(250).max(60_000).default(1000),
  BILLING_NOTICE_RETRY_MAX_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
  // Screen-quota grace: how many days an org may run MORE non-sample screens
  // than its plan allows (e.g. right after a downgrade) before the sweep
  // disables the newest excess screens. Sample screens are never touched.
  SCREEN_QUOTA_GRACE_DAYS: z.coerce.number().int().min(1).default(14),
  // Custom tier metered price: one €5/mo screen-unit (1 screen + 5 GB).
  // Checkout charges it by quantity. (BILLING_PRICE_CUSTOM_SEAT was retired
  // by ADR-174 — seats removed; legacy seat line items on old subscriptions
  // are ignored with a WARN by the webhook handler.)
  BILLING_PRICE_CUSTOM_SCREEN: z.string().optional(),

  // Mail.
  // The mail transport is selected at runtime by MailService:
  //   - MAIL_HOST empty/unset → in-process console transport (dev default).
  //   - MAIL_HOST set         → real nodemailer SMTP transport, reused
  //                             across calls. Covers Mailgun / SES SMTP /
  //                             SendGrid SMTP / Postmark / generic SMTP.
  // MAIL_DRIVER is retained for backward compat with old .env files but
  // no longer drives transport selection — MAIL_HOST does.
  MAIL_DRIVER: z.enum(['smtp', 'sendgrid', 'ses', 'resend']).default('smtp'),
  MAIL_HOST: z.string().optional(),
  MAIL_PORT: z.coerce.number().int().positive().default(587),
  MAIL_USER: z.string().optional(),
  // Treated as a secret — never log raw value, never include in error
  // messages. MailService masks it when constructing the transport.
  MAIL_PASSWORD: z.string().optional(),
  MAIL_SECURE: booleanString.prefault('false'),
  MAIL_FROM_NAME: z.string().min(1).default('Vewport'),
  MAIL_FROM_ADDRESS: z.string().email().default('noreply@vewport.com'),
  // Reply-To on every outbound message. MAIL_FROM_ADDRESS is a no-reply
  // sender that deliberately has no mailbox, so without this a user who hits
  // "reply" on a password-reset or invite writes into the void. Point it at a
  // monitored mailbox (support@). Empty ⇒ header omitted entirely (the honest
  // default for a fresh deploy that has not provisioned a support inbox yet).
  MAIL_REPLY_TO: z
    .string()
    .email()
    .optional()
    .or(z.literal('').transform(() => undefined)),

  // Resend (managed ESP). When RESEND_API_KEY is set the MailService selects
  // the Resend transport in preference to SMTP; otherwise the SMTP/console
  // path is unchanged. EU region keeps sending in-region.
  RESEND_API_KEY: z.string().optional(),

  // ── Growth / lifecycle (marketing-growth-expansion) ──────────────────────
  // Product analytics (server-side PostHog). Empty key = server events off.
  POSTHOG_PROJECT_KEY: z.string().optional(),
  POSTHOG_HOST: z.string().url().default('https://eu.i.posthog.com'),
  // Lifecycle email engine master switch. Default OFF so the scheduler can ship
  // dark (no sends) until a real ESP + opt-in copy are reviewed.
  LIFECYCLE_ENABLED: booleanString.prefault('false'),
  // Public marketing origin — used to build unsubscribe / preference links.
  MARKETING_URL: z.string().url().default('https://vewport.com'),
  // HMAC secret for one-click, no-login unsubscribe links (RFC 8058).
  UNSUBSCRIBE_SECRET: z.string().default('dev-unsubscribe-secret-change-me'),
  // Days of dashboard inactivity before a dormant-org re-engagement email.
  DORMANT_DAYS: z.coerce.number().int().positive().default(21),
  // Referral program: reward cap per referrer + the free-period months granted.
  REFERRAL_MAX_REWARDS: z.coerce.number().int().min(0).default(10),
  REFERRAL_REWARD_MONTHS: z.coerce.number().int().positive().default(1),

  // CDN / Edge caching (Sessions 6.3 + 6.8 — Track C).
  // CDN_PROVIDER selects the inner CdnPurgeService implementation.
  // The Cloudflare/Bunny credentials + the public zone hostname
  // (CDN_ZONE_DOMAIN, e.g. cdn.vewport.com) are only consulted when
  // the matching provider is selected; missing values cause a logged
  // skip rather than a hard failure.
  CDN_PROVIDER: z.enum(['none', 'cloudflare', 'bunny']).default('none'),
  // Explicit operator acknowledgement that this deployment has no external cache.
  // Omission must not let durable cleanup acknowledge a skipped purge.
  CDN_CACHE_DISABLED: booleanString.prefault('false'),
  CDN_CLOUDFLARE_ZONE_ID: z.string().optional(),
  CDN_CLOUDFLARE_API_TOKEN: z.string().optional(),
  CDN_BUNNY_ZONE_ID: z.string().optional(),
  CDN_BUNNY_API_KEY: z.string().optional(),
  CDN_ZONE_DOMAIN: z.string().optional(),

  // CRM (Zoho CRM EU — contact-form lead capture).
  // CRM_PROVIDER selects the inner ZohoCrmService implementation. The Zoho
  // OAuth credentials are only consulted when CRM_PROVIDER=zoho; when any of
  // CLIENT_ID + CLIENT_SECRET + REFRESH_TOKEN is missing the provider logs a
  // skip and returns rather than failing, so the public POST /v1/leads stays
  // up. DARK by default (CRM_PROVIDER=none → no-op). The ACCOUNTS_HOST /
  // API_HOST default to the EU data centre (accounts.zoho.eu / zohoapis.eu).
  // See docs/deploy/ZOHO_SETUP.md for the self-client + refresh-token setup.
  CRM_PROVIDER: z.enum(['none', 'zoho']).default('none'),
  ZOHO_CRM_CLIENT_ID: z.string().optional(),
  ZOHO_CRM_CLIENT_SECRET: z.string().optional(),
  ZOHO_CRM_REFRESH_TOKEN: z.string().optional(),
  ZOHO_CRM_ACCOUNTS_HOST: z.string().url().default('https://accounts.zoho.eu'),
  ZOHO_CRM_API_HOST: z.string().url().default('https://www.zohoapis.eu'),

  // CORS
  CORS_ORIGINS: z
    .string()
    .min(1)
    .transform((s) =>
      s
        .split(',')
        .map((o) => o.trim())
        .filter((o) => o.length > 0),
    ),

  // Rate limiting
  THROTTLE_TTL: z.coerce.number().int().positive().default(60_000),
  THROTTLE_LIMIT: z.coerce.number().int().positive().default(100),
  // HTTP rate checks own a bounded Redis connection, independent of job retries.
  THROTTLE_REDIS_TIMEOUT_MS: z.coerce.number().int().min(100).max(10_000).default(1500),

  // ── On-screen pairing code hardening (pairing-redesign P1.4 / P1.5) ───────
  // Lifetime (seconds) of an on-screen pairing/device code. A short, rotating
  // TTL shrinks the window in which a publicly-visible code can be claimed:
  // the player re-requests a fresh code on expiry. Applies to BOTH the legacy
  // operator-shows-code flow (`issue()`) AND the device-initiated flow
  // (`issueDeviceCode()`), and the device CLAIM stash tracks the same TTL so a
  // freshly-bound device never loses its token before it polls for it. Default
  // 120s (was a fixed 600s); min 30 / max 600 keeps it usable on the big
  // screen yet far tighter than the old 10-minute window.
  PAIRING_CODE_TTL_SECONDS: z.coerce.number().int().min(30).max(600).default(120),
  // Global per-CODE attempt budget. A publicly-readable on-screen code can be
  // brute-poll-claimed across many IPs (defeating the per-IP throttle), so we
  // also cap the TOTAL number of failed bind/exchange attempts against a single
  // code (keyed by the submitted code's hash, NOT by IP). On the (cap+1)th
  // failed attempt we invalidate the live code and reject with 429. The counter
  // self-cleans via an EXPIRE equal to the code TTL — no unbounded Redis growth.
  // Default 8; min 1.
  PAIRING_CODE_MAX_ATTEMPTS: z.coerce.number().int().min(1).default(8),
  // PLATFORM-WIDE ceiling on failed pairing exchanges per 60s window, summed
  // across every tenant and every source address. The per-code budget above
  // only accumulates when the SAME code is retried, so an attacker who never
  // repeats a guess never registers on it, and a rate limiter is per source by
  // construction — this is the only counter that bounds DISTRIBUTED guessing.
  // Default 500/min: unreachable by organic failures (which are typos) yet it
  // still puts the 30^6 code space centuries out of reach. Env-tunable because
  // a platform-wide cap is a lever an operator may need to raise mid-incident
  // without a deploy; min 10 keeps a fat-fingered value from bricking pairing.
  PAIRING_GLOBAL_MAX_FAILURES_PER_MINUTE: z.coerce
    .number()
    .int()
    .min(10)
    .default(500),
  // ── Pairing burst-fail owner alert (pairing-redesign P2.2) ───────────────
  // When a per-code attempt budget trips (over-cap → code invalidated, P1.5),
  // we send the org OWNER(s) a best-effort "burst of failed pairing attempts"
  // email so a brute-poll against a publicly-visible code is visible to the
  // people who can act on it. The alert is DEBOUNCED: at most one email per org
  // per this window, so one burst = one alert (not one-per-attempt). The
  // debounce is a Redis key with this TTL; a benign single trip in a quiet org
  // still alerts, but a sustained attack does not spam the inbox. The send
  // itself is fire-and-forget — it reuses the global MailService, so it is
  // dark-safe (the console transport just logs when no SMTP/Resend is set) and
  // can NEVER fail or roll back the pairing flow. Default 900s (15m); min 60.
  PAIRING_BURST_ALERT_DEBOUNCE_SECONDS: z.coerce
    .number()
    .int()
    .min(60)
    .default(900),
  // ── Mutual-confirmation pairing (pairing-redesign P2.1) ──────────────────
  // Master switch for the two-phase mutual-confirm bind flow — the actual fix
  // for "claim-into-the-attacker's-own-org from a publicly-readable code".
  //   false (DEFAULT): the existing single-call immediate bind is used,
  //     byte-for-byte unchanged. `POST /v1/screens/:id/pair-device` consumes the
  //     code AND mints the token in one save; `confirm-binding` is a no-op 409.
  //   true: `pair-device` only RESOLVES the device (consumes the code) and
  //     stashes a human verification phrase (e.g. PURPLE-TIGER-42) which the
  //     device renders on the big screen — NO token is minted yet (no tokenHash,
  //     no createdByUserId — CK_screens_no_token_without_owner is never close to
  //     violated). The operator confirms the phrase shown on the physical screen
  //     matches via `POST /v1/screens/:id/confirm-binding`, which THEN mints the
  //     token + owner in the SAME save. The phrase lives at `devphrase:<deviceId>`
  //     with the same short TTL as the pairing code (PAIRING_CODE_TTL_SECONDS).
  // Default OFF so existing flows + tests are unaffected; turning it on is pure
  // env config. Single-screen scope this cut; video-wall batch-confirm is a
  // documented follow-up.
  PAIRING_REQUIRE_CONFIRMATION: booleanString.prefault('false'),

  // Base URL of the standalone kiosk runtime (`apps/kiosk`) that the PLAYER
  // loads in the interactive-overlay iframe for `source='template'` kiosk
  // apps. The consumer (player-config.builder.ts `kioskRuntimeUrl()`) reads
  // process.env directly and treats '' as unset, falling back to the dev
  // default http://localhost:4404 — validated here anyway so a MALFORMED
  // value (missing scheme, stray whitespace) fails at boot instead of
  // shipping a broken iframe URL to every paired kiosk device.
  // `.or(literal('').transform(undefined))` so the empty compose default
  // (`${KIOSK_RUNTIME_URL:-}`) reads as UNSET — same idiom as
  // STORAGE_ENDPOINT above.
  KIOSK_RUNTIME_URL: z
    .string()
    .url()
    .optional()
    .or(z.literal('').transform(() => undefined)),

  // Master kill-switch for the ENTIRE kiosk layer: management routes
  // (KioskController + the screens kiosk-app binding + sites mutations), the
  // WebSocket `kiosk:event` ingestion path, and the player-config kiosk-app
  // overlay resolution. Kiosk is PARKED for launch (signage-first) per
  // ADR 160 — with the flag off (the default) every kiosk surface reads as
  // absent (404 / null / not-available ack) while all code and data stay in
  // place. Flip to 'true' per-environment to re-light the layer.
  KIOSK_ENABLED: booleanString.prefault('false'),

  // Direct runs trust no forwarding headers by default. A private ingress
  // behind exactly one proxy may explicitly use1; every route to the API must
  // have that same hop depth. Higher values or exposed shorter paths let a
  // caller choose req.ip. Zero behind a proxy conservatively shares its bucket.
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),

  // Logging
  LOG_LEVEL: z.enum(['error', 'warn', 'log', 'debug', 'verbose']).default('log'),
  LOG_FORMAT: z.enum(['pretty', 'json']).default('pretty'),

  // Sentry
  SENTRY_DSN: z.string().optional(),
  SENTRY_ENVIRONMENT: z.string().default('development'),
  SENTRY_TRACES_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(0.1),

  // Production ops — run TypeORM migrations on container boot.
  // Safe because migrations are idempotent (TypeORM records applied
  // names in the `migrations` table) and wrapped in a transaction.
  RUN_MIGRATIONS_ON_BOOT: booleanString.prefault('false'),

  // Screen-capture recordings (SA-16 / ST-11). Master switch for the
  // headless-Chromium + ffmpeg screen-recorder CONSUMER. The producer side
  // (the trigger endpoint + queue enqueue) always runs in the api; this flag
  // only gates whether THIS process attaches the BullMQ @Processor that drains
  // the `screen-recording` queue. The api image has no Chromium, so it leaves
  // this OFF (default); the dedicated `recorder` compose service — built from
  // docker/recorder.Dockerfile with Chromium + ffmpeg — sets it true so it is
  // the only process that picks up capture jobs. When unset everywhere, a
  // capture job simply waits in Redis until a recorder comes online.
  RECORDER_WORKER_ENABLED: booleanString.prefault('false'),
  // Absolute path to the Chromium / chrome-headless-shell executable the
  // recorder launches via puppeteer-core. Defaults to the path the Debian
  // `chromium` apt package installs to (set in docker/recorder.Dockerfile);
  // override for a non-standard install. Only consulted when
  // RECORDER_WORKER_ENABLED=true.
  RECORDER_CHROMIUM_PATH: z.string().min(1).default('/usr/bin/chromium'),
  // Frames-per-second the CDP screencast captures. 10 fps is plenty for
  // signage content (mostly static layouts + the occasional video) and keeps
  // the JPEG → ffmpeg throughput well within a single worker's budget.
  RECORDER_FRAMERATE: z.coerce.number().int().min(1).max(30).default(10),

  // Office/deck conversion (P1b). Master switch for the `.pptx`/`.pdf` →
  // per-page-image CONSUMER. The api image has no LibreOffice/poppler, so it
  // leaves this OFF (default); the dedicated `office-convert` compose service
  // (docker/office-convert.Dockerfile, LibreOffice + poppler) sets it true and
  // is the only process that drains the `office-convert` queue. When unset
  // everywhere, an upload sits in Redis until a converter comes online —
  // exactly the screen-recorder posture.
  OFFICE_CONVERT_WORKER_ENABLED: booleanString.prefault('false'),
  // Absolute paths to the LibreOffice + poppler binaries the worker spawns.
  // Defaults match the Debian apt packages (set in office-convert.Dockerfile).
  OFFICE_SOFFICE_PATH: z.string().min(1).default('/usr/bin/soffice'),
  OFFICE_PDFTOPPM_PATH: z.string().min(1).default('/usr/bin/pdftoppm'),
  // Rasterization DPI for each page. 150 is crisp on a 1080p screen without
  // ballooning the PNG byte size.
  OFFICE_CONVERT_DPI: z.coerce.number().int().min(72).max(600).default(150),
  // Default on-screen duration (seconds) for each generated slide/page item.
  OFFICE_CONVERT_PAGE_SECONDS: z.coerce.number().int().min(1).max(600).default(8),

  // ── Media transcode guardrails (docs/PERFORMANCE_PLAN.md Phase 4.3) ──────
  // Thread cap passed as `-threads` to every SUSTAINED ffmpeg encode in the
  // media worker (the HLS ladder rungs). Bounds one encode to ~2 cores so a
  // transcode can never starve the api/Postgres/WS latency on the single prod
  // VM; wall-time roughly doubles for large videos — acceptable. One-frame
  // grabs (thumbnail screenshots) and ffprobe stay uncapped: they finish in
  // well under a second and never sustain load.
  TRANSCODE_THREADS: z.coerce.number().int().min(1).max(16).default(2),

  // ── Process-role flags (idle-load reduction, 2026-07-21) ──────────────────
  // Every container that boots AppModule (api AND the dedicated recorder)
  // would otherwise run a full duplicate copy of the shared BullMQ consumers
  // and every setInterval scheduler — doubling idle Redis polling and Postgres
  // sweeps. Both default 'true' so the api keeps today's behavior with no env
  // change; secondary containers (recorder) set them 'false' so their only
  // active consumer is the one their job-specific flag enables
  // (RECORDER_WORKER_ENABLED / OFFICE_CONVERT_WORKER_ENABLED — unchanged).
  // QUEUE_WORKERS_ENABLED gates the SHARED @Processor consumers (thumbnail,
  // media, preview-recording x2, webhook-delivery, alert-expiry,
  // livestream-snapshot); BACKGROUND_SCHEDULERS_ENABLED gates the setInterval
  // schedulers/sweeps (schedule ticker, offline grace, retention/GC sweeps,
  // notification/lifecycle/billing/referral schedulers, CAP poller). The WS
  // gateways' own socket sweeps are NOT gated — they manage that instance's
  // own connections.
  QUEUE_WORKERS_ENABLED: booleanString.prefault('true'),
  BACKGROUND_SCHEDULERS_ENABLED: booleanString.prefault('true'),

  // Operational metadata bounds; independent of self-deployed software licensing.
  AGENT_OPERATION_TTL_SECONDS: z.coerce.number().int().min(60).max(86_400).default(86_400),
  AGENT_OPERATION_RETENTION_SECONDS: z.coerce.number().int().min(86_400).max(2_592_000).default(604_800),
  AGENT_OPERATION_MAX_ACTIVE: z.coerce.number().int().min(1).max(1000).default(20),
  AGENT_OPERATION_MAX_RETAINED: z.coerce.number().int().min(1).max(100_000).default(1000),
  AGENT_OPERATION_SWEEP_INTERVAL_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
  AGENT_OPERATION_SWEEP_BATCH_SIZE: z.coerce.number().int().min(1).max(1000).default(100),
  // Controlled-upload reservation bounds, independent of software screen licensing.
  UPLOAD_GRANT_TTL_SECONDS: z.coerce.number().int().min(60).max(86_400).default(3600),
  UPLOAD_GRANT_MAX_ACTIVE: z.coerce.number().int().min(1).max(1000).default(20),
  // Tombstones are retained; reaching this cap requires explicit history maintenance.
  UPLOAD_GRANT_MAX_RETAINED: z.coerce.number().int().min(1).max(100_000).default(10_000),
  UPLOAD_TRANSPORT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30_000).default(5000),
  UPLOAD_TRANSPORT_LOCAL_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
  UPLOAD_TRANSPORT_METADATA_BYTES: z.coerce.number().int().min(8192).max(1_048_576).default(16_384),
  UPLOAD_HTTP_ENABLED: booleanString.prefault('false'),
  UPLOAD_HTTP_VIDEO_ENABLED: booleanString.prefault('false'),
  UPLOAD_HTTP_MAX_FILE_BYTES: z.coerce.number().int().min(5_242_880).max(5_368_709_120).default(52_428_800),
  UPLOAD_HTTP_BODY_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30_000).default(15_000),
  UPLOAD_HTTP_LEASE_MS: z.coerce.number().int().min(90_000).max(300_000).default(120_000),
  UPLOAD_HTTP_LOCAL_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(2),
  UPLOAD_HTTP_ORG_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
  UPLOAD_HTTP_GLOBAL_CONCURRENCY: z.coerce.number().int().min(1).max(128).default(8),
  UPLOAD_HTTP_WINDOW_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
  UPLOAD_HTTP_ORG_REQUESTS: z.coerce.number().int().min(1).max(100_000).default(120),
  UPLOAD_HTTP_GLOBAL_REQUESTS: z.coerce.number().int().min(1).max(1_000_000).default(600),
  UPLOAD_HTTP_ORG_BYTES: z.coerce.number().int().min(5_242_880).max(Number.MAX_SAFE_INTEGER).default(536_870_912),
  UPLOAD_HTTP_GLOBAL_BYTES: z.coerce.number().int().min(5_242_880).max(Number.MAX_SAFE_INTEGER).default(1_073_741_824),
  // Bound a single review/fence request, independently of software screen licensing.
  AGENT_PUBLICATION_MAX_REFERENCES: z.coerce.number().int().min(1).max(512).default(256),
  AGENT_DESIGN_DRAFT_MAX_BYTES: z.coerce.number().int().min(4096).max(1_048_576).default(262_144),
  AGENT_PUBLICATION_MAX_PLAN_BYTES: z.coerce.number().int().min(4096).max(1_048_576).default(131_072),
  AGENT_PUBLICATION_MAX_DECISIONS: z.coerce.number().int().min(2).max(256).default(32),
  AGENT_PUBLICATION_APPROVAL_TTL_SECONDS: z.coerce.number().int().min(60).max(86_400).default(600),
  AGENT_PUBLICATION_EXECUTION_ENABLED: booleanString.prefault('false'),
  AGENT_PUBLICATION_MAX_COMMIT_BYTES: z.coerce.number().int().min(4096).max(1_048_576).default(131_072),
  AGENT_PUBLICATION_DELIVERY_INTERVAL_MS: z.coerce.number().int().min(1000).max(60_000).default(5000),
  AGENT_PUBLICATION_DELIVERY_BATCH_SIZE: z.coerce.number().int().min(1).max(50).default(10),
  AGENT_PUBLICATION_DELIVERY_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(8),
  AGENT_PUBLICATION_DELIVERY_IO_TIMEOUT_MS: z.coerce.number().int().min(250).max(15_000).default(5000),
  AGENT_PUBLICATION_DELIVERY_RETRY_BASE_MS: z.coerce.number().int().min(250).max(60_000).default(1000),
  AGENT_PUBLICATION_DELIVERY_RETRY_MAX_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),

  // Per-import operational resources, independent of software-license/screen limits.
  AGENT_MEDIA_MAX_DOWNLOAD_BYTES: z.coerce.number().int().min(1024).max(25 * 1024 * 1024).default(10 * 1024 * 1024),
  AGENT_MEDIA_MAX_STORED_BYTES: z.coerce.number().int().min(1024).max(100 * 1024 * 1024).default(25 * 1024 * 1024),
  AGENT_MEDIA_MAX_PIXELS: z.coerce.number().int().min(1).max(32 * 1024 * 1024).default(16 * 1024 * 1024),
  AGENT_MEDIA_MAX_DIMENSION: z.coerce.number().int().min(1).max(16_384).default(7680),
  AGENT_MEDIA_DOWNLOAD_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60_000).default(30_000),
  AGENT_MEDIA_PROCESS_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(30).default(10),
  AGENT_MEDIA_PUT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60_000).default(30_000),
  AGENT_MEDIA_ATTEMPT_TTL_SECONDS: z.coerce.number().int().min(10).max(900).default(180),
  AGENT_MEDIA_LOCAL_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
  AGENT_MEDIA_MAX_PENDING_PER_ORG: z.coerce.number().int().min(1).max(4).default(1),

  // Widget ingest leases + durable origin/CDN cleanup; independent of paid screen entitlements.
  WIDGET_BUNDLE_INSTALL_LEASE_MS: z.coerce.number().int().min(60_000).max(86_400_000).default(1_800_000),
  WIDGET_BUNDLE_MAX_PENDING_INSTALLS: z.coerce.number().int().min(1).max(100).default(3),
  WIDGET_BUNDLE_IO_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30_000).default(15_000),
  WIDGET_BUNDLE_PREPARE_TIMEOUT_MS: z.coerce.number().int().min(100).max(15_000).default(5000),
  WIDGET_BUNDLE_PREPARE_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(2),
  WIDGET_BUNDLE_MAX_ENTRY_BYTES: z.coerce.number().int().min(1024).max(2 * 1024 * 1024).default(512 * 1024),
  WIDGET_BUNDLE_MAX_PREPARED_BYTES: z.coerce.number().int().min(1024).max(30 * 1024 * 1024).default(15 * 1024 * 1024),
  WIDGET_BUNDLE_MAX_PREPARE_REFERENCES: z.coerce.number().int().min(1).max(4000).default(1000),
  MEDIA_CLEANUP_INTERVAL_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
  MEDIA_CLEANUP_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(10),
  MEDIA_CLEANUP_KEYS_PER_SWEEP: z.coerce.number().int().min(1).max(1000).default(25),
  MEDIA_CLEANUP_IO_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60_000).default(15_000),
  MEDIA_CLEANUP_RETRY_BASE_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
  MEDIA_CLEANUP_RETRY_MAX_MS: z.coerce.number().int().min(3_600_000).max(86_400_000).default(3_600_000),
  MEDIA_DISPATCH_INTERVAL_MS: z.coerce.number().int().min(1000).max(60000).default(5000),
  MEDIA_DISPATCH_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(10),
  MEDIA_DISPATCH_IO_TIMEOUT_MS: z.coerce.number().int().min(100).max(10000).default(1500),
  MEDIA_DISPATCH_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(5),
  MEDIA_DISPATCH_RETRY_BASE_MS: z.coerce.number().int().min(1000).max(60000).default(5000),
  MEDIA_DISPATCH_RETRY_MAX_MS: z.coerce.number().int().min(60000).max(3600000).default(300000),

  // Feature flags
  FEATURE_BILLING_ENABLED: booleanString.prefault('false'),
  FEATURE_ANALYTICS_ENABLED: booleanString.prefault('true'),
  FEATURE_CUSTOM_ANIMATIONS: booleanString.prefault('true'),
  FEATURE_MARKETPLACE: booleanString.prefault('false'),
  FEATURE_SSO: booleanString.prefault('false'),
  // Phase 6 live binding: when true, edits to a Design / Media /
  // Composition fan out live (via the existing `content:updated` socket
  // path) to every screen that transitively shows them through the
  // composition reverse-dependency index. Default ON — the soak is long
  // past and a design edit silently NOT reaching a paired screen (the
  // edited screen keeps the OLD design) is a core-correctness bug, so
  // live binding is on out of the box. Set to 'false' to disable the
  // extra fan-out emit per-environment if ever needed.
  REALTIME_LIVE_BINDING: booleanString.prefault('true'),

  // Phase 8 video-wall clock sync. When true, the API resolves a
  // deterministic `syncEpochMs` anchor into every ResolvedVideoWall and
  // arms the VideoWallTickerService, which emits a `videowall:tick` on
  // VIDEOWALL_TICK_INTERVAL_MS to every screen in a video wall so adjacent
  // panels advance their zone playlists at the same wall-clock instant.
  // Default OFF — strict no-op when disabled (the ticker never arms, and
  // `syncEpochMs` resolves to null so players free-run).
  VIDEOWALL_CLOCK_SYNC: booleanString.prefault('false'),
  // Cadence of the video-wall tick when VIDEOWALL_CLOCK_SYNC is on (ms).
  VIDEOWALL_TICK_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(1000),

  // Screen presence sweep (Decision #48 + #51). Defaults match the 3-missed-
  // heartbeat production window. Tests override both to get deterministic
  // sub-10s timing (apps/web/tests/screens.spec.ts).
  OFFLINE_GRACE_MS: z.coerce.number().int().positive().default(90_000),
  OFFLINE_GRACE_INTERVAL_MS: z.coerce.number().int().positive().default(30_000),

  // ── Player heartbeat cadence (docs/PERFORMANCE_PLAN.md Phase 3.3) ────────
  // Seconds between player heartbeats. Served to every device via
  // `PlayerConfigDto.heartbeatIntervalSeconds` (player-config.builder.ts); the
  // player re-arms its beat timer when an applied config changes it. HARD CAP
  // 60s: every dependent window is sized for it — the offline grace expects 3
  // missed beats, the dashboard playhead hides after 65s without fresh data,
  // and the keepalive status broadcast must stay ≤2min (ScreensGateway sizes
  // its every-Nth-beat keepalive from this value). Raising the cap requires
  // re-deriving ALL of those in lockstep. `validateEnv` below additionally
  // enforces OFFLINE_GRACE_MS ≥ 3 × cadence so a raised cadence can never
  // silently mis-detect screens as offline. Default 30s — the fleet's
  // historical cadence; this knob only makes it tunable.
  PLAYER_HEARTBEAT_INTERVAL_SECONDS: z.coerce
    .number()
    .int()
    .min(10)
    .max(60)
    .default(30),

  // Screen participation token lifetime (launch-audit replay-protection
  // finding). The /screens WebSocket gateway rejects player connections
  // whose `token_issued_at` is older than this many days, with a
  // policy-violation close (WS code 1008) and a log line carrying the
  // screen id + age. Operators rotate via POST /v1/screens/:id/rotate-token.
  MAX_TOKEN_AGE_DAYS: z.coerce.number().int().min(1).default(90),

  // Live preview / WebRTC (Phase 7).
  // ICE config is a JSON-encoded array of RTCIceServer descriptors. The
  // default is Google's public STUN, which works for ~70% of NATs;
  // production should add a TURN entry — see DEPLOYMENT.md
  // → "Live preview / WebRTC". Browser-side mirrors:
  // NEXT_PUBLIC_WEBRTC_ICE_SERVERS (web) and VITE_WEBRTC_ICE_SERVERS
  // (player) MUST carry the same JSON value.
  WEBRTC_ICE_SERVERS: z
    .string()
    .optional()
    .default('[{"urls":"stun:stun.l.google.com:19302"}]')
    .refine((s) => {
      try {
        const parsed = JSON.parse(s) as unknown;
        return Array.isArray(parsed);
      } catch {
        return false;
      }
    }, 'WEBRTC_ICE_SERVERS must be a JSON-encoded array of RTCIceServer objects'),
  // Auto-end stale preview sessions after this many seconds. The
  // PreviewSessionService walks its in-memory map every 60s and drops
  // any session older than this window. Default 30 minutes.
  WEBRTC_PREVIEW_MAX_DURATION_SEC: z.coerce.number().int().min(60).default(1800),

  // Per-plan retention windows for live-preview recordings (Session 7.4
  // Track C). The api's PreviewRecordingsRetentionService runs every
  // 24h and calls PreviewRecordingsService.evictExpired(orgId, days)
  // for every org with the matching value below. STARTER + PROFESSIONAL
  // share the PRO window. ENTERPRISE shares the BUSINESS default.
  PREVIEW_RECORDING_RETENTION_FREE_DAYS: z.coerce.number().int().min(1).default(7),
  PREVIEW_RECORDING_RETENTION_PRO_DAYS: z.coerce.number().int().min(1).default(30),
  PREVIEW_RECORDING_RETENTION_BUSINESS_DAYS: z.coerce.number().int().min(1).default(365),
  PREVIEW_RECORDING_RETENTION_ENTERPRISE_DAYS: z.coerce.number().int().min(1).default(365),

  // TURN time-limited credentials (Session 7.2 Track B).
  // When TURN_AUTH_SECRET is set, the api issues fresh per-user TURN
  // credentials via `GET /v1/preview/ice-servers`. This matches Coturn's
  // `--static-auth-secret` recipe: the api computes
  //   username   = `${expiry-unix-ts}:${userId}`
  //   credential = base64(HMAC-SHA1(username, secret))
  // and Coturn validates by reproducing the HMAC. When unset the
  // endpoint falls back to STUN-only (the static WEBRTC_ICE_SERVERS).
  // See DEPLOYMENT.md → "Live preview / WebRTC".
  TURN_AUTH_SECRET: z.string().optional(),
  // TTL applied to issued TURN credentials (seconds). Default 1 hour.
  TURN_TTL_SECONDS: z.coerce.number().int().min(60).default(3600),
  // Comma-separated TURN URLs the browser should attempt, e.g.
  // `turn:turn.example.com:3478?transport=udp,turn:turn.example.com:3478?transport=tcp`.
  TURN_URLS: z.string().optional(),

  // External-stream auth secret encryption key (AES-256-GCM at-rest
  // encryption for `stream_connections.secret_ciphertext`). OPTIONAL so dev
  // boots without it; when unset, SecretCipher refuses to encrypt/decrypt
  // (it never persists plaintext) and creating an authenticated stream
  // connection fails fast with a clear error. Must be ≥ 32 chars; it is
  // sha256-derived into the 32-byte AES key. NEVER logged. Generate with
  // `openssl rand -hex 32`.
  // `.or(literal('').transform(undefined))` so an empty env value (e.g. the
  // `${STREAM_SECRET_ENC_KEY:-}` default in prod compose when the operator
  // hasn't set it) is treated as UNSET rather than a too-short string — same
  // idiom as STORAGE_ENDPOINT above. Without this an empty string fails
  // `.min(32)` and blocks api boot.
  STREAM_SECRET_ENC_KEY: z
    .string()
    .min(32)
    .optional()
    .or(z.literal('').transform(() => undefined)),

  // Widget API keys
  WEATHER_API_KEY: z.string().optional(),
  GOOGLE_MAPS_API_KEY: z.string().optional(),

  // Canva Connect API (P1a — import Canva designs as media). Env-gated like
  // the OAuth providers: the bridge is enabled ONLY when both CLIENT_ID +
  // CLIENT_SECRET are set (CanvaService.isEnabled()); otherwise every endpoint
  // returns a clean "not configured" 400/disabled state — no crash. The OAuth
  // flow is authorization-code + PKCE. CALLBACK_URL is optional; when unset the
  // api derives it from API_URL ("/v1/canva/callback"). Customer setup: Canva
  // Developer portal → create an integration → add the redirect URL → copy the
  // Client ID + Client Secret here. Ships DARK by default.
  CANVA_CLIENT_ID: z.string().optional(),
  CANVA_CLIENT_SECRET: z.string().optional(),
  // `.or(literal('').transform(undefined))` so an empty compose default
  // (`${CANVA_CALLBACK_URL:-}`) is treated as UNSET rather than failing
  // `.url()` — same idiom as STORAGE_ENDPOINT.
  CANVA_CALLBACK_URL: z
    .string()
    .url()
    .optional()
    .or(z.literal('').transform(() => undefined)),

  // CAP / IPAWS emergency-alert ingestion (P2c — DARK by default).
  // A poller that watches a configured CAP (Common Alerting Protocol) feed and
  // auto-fires an org-level Emergency Alert broadcast on a matching alert.
  // Enabled ONLY when CAP_FEED_URL **and** CAP_TARGET_ORG_ID are both set
  // (CapPollerService gates on them); otherwise the poller never arms — a clean
  // no-op, mirroring the Stripe / Zoho / Canva / OAuth dark posture. The
  // `.or(literal('').transform(undefined))` idiom makes an empty compose default
  // (`${CAP_FEED_URL:-}`) read as UNSET rather than failing `.url()` / `.uuid()`
  // and crash-looping boot. CAP_FEED_URL is the public ATOM/CAP feed; the
  // optional alerts are SSRF-guarded (public host) and parsed leniently.
  // CAP_TARGET_ORG_ID is the single org auto-fired alerts belong to (single
  // tenant binding for v1). CAP_POLL_INTERVAL_MS is the poll cadence (min 15s);
  // CAP_DEFAULT_DURATION_SEC is the auto-restore window for an auto-fired alert.
  CAP_FEED_URL: z
    .string()
    .url()
    .optional()
    .or(z.literal('').transform(() => undefined)),
  CAP_TARGET_ORG_ID: z
    .string()
    .uuid()
    .optional()
    .or(z.literal('').transform(() => undefined)),
  CAP_POLL_INTERVAL_MS: z.coerce.number().int().min(15000).default(60000),
  CAP_DEFAULT_DURATION_SEC: z.coerce.number().int().min(10).max(86400).default(600),

  // Odoo OAuth2 (Phase 9 — federated SSO).
  // The customer's Odoo instance acts as the OAuth provider via its
  // built-in `auth_oauth` module. Strategy registers conditionally —
  // all three of HOST + CLIENT_ID + CLIENT_SECRET must be set for the
  // `/auth/odoo` route to come online. CALLBACK_URL is optional; when
  // unset the api derives it from API_URL ("/v1/auth/odoo/callback").
  // ODOO_OAUTH_HOST is the public origin of the Odoo instance (no
  // trailing slash), e.g. https://odoo.example.com. Single-tenant for
  // v1 — multi-tenant per-org Odoo hosts are a follow-up.
  ODOO_OAUTH_HOST: z.string().url().optional(),
  ODOO_OAUTH_CLIENT_ID: z.string().optional(),
  ODOO_OAUTH_CLIENT_SECRET: z.string().optional(),
  ODOO_OAUTH_CALLBACK_URL: z.string().url().optional(),

  // Google OAuth2 (Phase 11.1 — federated SSO).
  // Standard Google sign-in via OAuth2 / OpenID Connect. Strategy
  // registers conditionally — both CLIENT_ID + CLIENT_SECRET must be
  // set for the `/auth/google` route to come online. CALLBACK_URL is
  // optional; when unset the api derives it from API_URL
  // ("/v1/auth/google/callback"). Customer setup: Google Cloud
  // Console → APIs & Services → Credentials → Create OAuth client ID
  // (Web application), add the callback URL to "Authorized redirect
  // URIs", copy the Client ID + Client Secret here. The OAuth consent
  // screen must be published (or the user added as a test user).
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GOOGLE_CALLBACK_URL: z.string().url().optional().or(z.literal('').transform(() => undefined)),

  // GitHub OAuth2 (Phase 11.1 — federated SSO).
  // Standard "Continue with GitHub" sign-in. Strategy registers
  // conditionally — both CLIENT_ID + CLIENT_SECRET must be set for
  // the `/auth/github` route to come online. CALLBACK_URL is optional;
  // when unset the api derives it from API_URL
  // ("/v1/auth/github/callback"). Customer setup: GitHub →
  // Settings → Developer settings → OAuth Apps → New OAuth App,
  // set "Authorization callback URL" to the callback URL above,
  // copy the Client ID + (generated) Client Secret here.
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  GITHUB_CALLBACK_URL: z.string().url().optional().or(z.literal('').transform(() => undefined)),

  // Microsoft / Azure AD OAuth2 (Phase 11.1 — federated SSO).
  // Sign-in with Microsoft via the v2.0 endpoints (Azure AD + personal
  // MSA). Strategy registers conditionally — both CLIENT_ID +
  // CLIENT_SECRET must be set for the `/auth/microsoft` route to come
  // online. CALLBACK_URL is optional; when unset the api derives it
  // from API_URL ("/v1/auth/microsoft/callback"). MICROSOFT_TENANT
  // controls which directory(ies) the strategy accepts:
  //   - "common"        — any AAD tenant + personal MSA accounts (default)
  //   - "organizations" — any AAD tenant, no personal accounts
  //   - "consumers"     — personal MSA accounts only
  //   - <tenant-guid>   — a single AAD tenant (single-org SSO)
  // Customer setup: Azure Portal → App Registrations → New registration
  // → set the redirect URI to the value of MICROSOFT_CALLBACK_URL,
  // then under "Certificates & secrets" mint a client secret and copy
  // both the Application (client) ID and the secret value here.
  MICROSOFT_CLIENT_ID: z.string().optional(),
  MICROSOFT_CLIENT_SECRET: z.string().optional(),
  MICROSOFT_CALLBACK_URL: z.string().url().optional().or(z.literal('').transform(() => undefined)),
  MICROSOFT_TENANT: z.string().optional(),

  // Sign in with Apple (federated SSO). Strategy registers conditionally —
  // APPLE_CLIENT_ID + APPLE_TEAM_ID + APPLE_KEY_ID + APPLE_PRIVATE_KEY must
  // ALL be set for the `/auth/apple` route to come online. CALLBACK_URL is
  // optional; when unset the api derives it from API_URL
  // ("/v1/auth/apple/callback") — Apple POSTs the result there (form_post).
  // Customer setup (requires a paid Apple Developer Program membership):
  //   1. Certificates, IDs & Profiles → Identifiers → register an App ID,
  //      then a Services ID (this is APPLE_CLIENT_ID, e.g. "com.vewport.web").
  //   2. Configure the Services ID's "Sign in with Apple": add the web domain
  //      and the exact Return URL (= APPLE_CALLBACK_URL). Apple requires HTTPS
  //      and a verified domain (apple-developer-domain-association.txt).
  //   3. Keys → create a "Sign in with Apple" key; note the Key ID
  //      (APPLE_KEY_ID) and download the .p8 — its contents are
  //      APPLE_PRIVATE_KEY (newlines may be written as literal "\n").
  //   4. APPLE_TEAM_ID is the 10-char Team ID (top-right of the dev portal).
  // The client secret is a short-lived ES256 JWT minted from the .p8 by
  // passport-apple on each request — never stored.
  APPLE_CLIENT_ID: z.string().optional(),
  APPLE_TEAM_ID: z.string().optional(),
  APPLE_KEY_ID: z.string().optional(),
  APPLE_PRIVATE_KEY: z.string().optional(),
  APPLE_CALLBACK_URL: z.string().url().optional().or(z.literal('').transform(() => undefined)),
}).superRefine((value, context) => {
  if (value.BILLING_DUNNING_RECONCILIATION_ENABLED && !value.BILLING_NOTICE_INTENTS_ENABLED) {
    context.addIssue({ code: 'custom', path: ['BILLING_DUNNING_RECONCILIATION_ENABLED'],
      message: 'Current billing reconciliation requires durable billing notice intents' });
  }
  if (value.AGENT_MEDIA_ATTEMPT_TTL_SECONDS * 1000 <= value.AGENT_MEDIA_DOWNLOAD_TIMEOUT_MS + value.AGENT_MEDIA_PROCESS_TIMEOUT_SECONDS * 1000 + value.AGENT_MEDIA_PUT_TIMEOUT_MS) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['AGENT_MEDIA_ATTEMPT_TTL_SECONDS'],
      message: 'Media attempt validity must exceed the configured download, processing and PUT budgets' });
  }
  if (value.WIDGET_BUNDLE_INSTALL_LEASE_MS <= value.WIDGET_BUNDLE_IO_TIMEOUT_MS * 2) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['WIDGET_BUNDLE_INSTALL_LEASE_MS'],
      message: 'Widget install lease must exceed twice the bounded I/O timeout' });
  }
});

export type EnvConfig = z.infer<typeof envSchema>;

/**
 * Heartbeat-trail decimation factor (docs/PERFORMANCE_PLAN.md Phase 3.3).
 * The ScreensGateway INSERTs a `screen_heartbeats` row only every Nth beat
 * (plus on every status transition), and AnalyticsService sizes its
 * expected-beats uptime divisor as `window / (cadence × N)`. The two sides
 * MUST share this value or uptime math silently drifts — which is why it
 * lives here, next to `PLAYER_HEARTBEAT_INTERVAL_SECONDS`, rather than being
 * re-declared per consumer. Deliberately a code constant, not an env var:
 * changing it mid-flight would corrupt in-window uptime for every screen
 * (rows already written at the old spacing), so it must only move together
 * with a deploy that understands that.
 */
export const HEARTBEAT_TRAIL_SAMPLING_FACTOR = 4;

/**
 * Case-insensitive substrings that brand a JWT secret as a placeholder
 * copied verbatim from `.env.example`. The example placeholder is 60
 * chars long, so the schema's `min(32)` length check alone lets it slip
 * through — these markers catch a known signing key before it ships.
 */
const PLACEHOLDER_SECRET_MARKERS: readonly string[] = [
  'change-in-production',
  'your-super-secret',
  // Catches the committed dev defaults of the shape `dev-<name>-change-me`
  // (e.g. UNSUBSCRIBE_SECRET's schema default) — those exist so local + CI
  // run without a .env, and must never survive into a production boot.
  'change-me',
];

/**
 * Rejects a JWT secret that is obviously a copied-from-example
 * placeholder. Returns an error message when the value is unsafe, or
 * `null` when it passes. Only invoked in production.
 */
function placeholderSecretError(
  name: string,
  value: string,
): string | null {
  const normalized = value.toLowerCase();
  const hit = PLACEHOLDER_SECRET_MARKERS.find((marker) =>
    normalized.includes(marker),
  );
  if (hit) {
    return (
      name +
      ' is set to a known placeholder value (contains "' +
      hit +
      '"). Generate a unique secret before deploying to production.'
    );
  }
  return null;
}

export function validateEnv(config: Record<string, unknown>): EnvConfig {
  const result = envSchema.safeParse(config);
  if (!result.success) {
    const formatted = JSON.stringify(result.error.format(), null, 2);
    // eslint-disable-next-line no-console
    console.error('Invalid environment variables:\n' + formatted);
    throw new Error('Environment validation failed');
  }

  // Offline detection must tolerate ≥3 missed beats (Decision #48's window),
  // so a heartbeat cadence the grace window can't cover would silently
  // mis-detect every healthy screen as offline between beats. Fail fast
  // instead. Enforced whenever the cadence knob is EXPLICITLY set (the only
  // way the two can drift apart), and always in production — but NOT for a
  // dev/CI run that only lowers OFFLINE_GRACE_MS while leaving the cadence
  // at its default, which is the documented Playwright e2e recipe
  // (`OFFLINE_GRACE_MS=5000 OFFLINE_GRACE_INTERVAL_MS=2000`, .env.example).
  const rawCadence = config['PLAYER_HEARTBEAT_INTERVAL_SECONDS'];
  const cadenceExplicitlySet = rawCadence !== undefined && rawCadence !== '';
  if (cadenceExplicitlySet || result.data.NODE_ENV === 'production') {
    const minGraceMs = 3 * result.data.PLAYER_HEARTBEAT_INTERVAL_SECONDS * 1000;
    if (result.data.OFFLINE_GRACE_MS < minGraceMs) {
      // eslint-disable-next-line no-console
      console.error(
        'Insecure presence configuration:\n  - OFFLINE_GRACE_MS (' +
          String(result.data.OFFLINE_GRACE_MS) +
          'ms) must be at least 3 × PLAYER_HEARTBEAT_INTERVAL_SECONDS (3 × ' +
          String(result.data.PLAYER_HEARTBEAT_INTERVAL_SECONDS) +
          's = ' +
          String(minGraceMs) +
          'ms), or healthy screens will be mis-detected as offline between beats.',
      );
      throw new Error(
        'Environment validation failed: OFFLINE_GRACE_MS must be ≥ 3 × PLAYER_HEARTBEAT_INTERVAL_SECONDS',
      );
    }
  }

  // In production, refuse to boot with a placeholder signing key. The
  // length-only schema check passes the 60-char `.env.example` value,
  // which would ship a publicly-known secret. Non-production is
  // unaffected so local + CI runs keep working with example values.
  if (result.data.NODE_ENV === 'production') {
    const secretErrors = [
      placeholderSecretError('JWT_SECRET', result.data.JWT_SECRET),
      placeholderSecretError(
        'JWT_REFRESH_SECRET',
        result.data.JWT_REFRESH_SECRET,
      ),
    ].filter((message): message is string => message !== null);

    if (secretErrors.length > 0) {
      const detail = secretErrors.join('\n  - ');
      // eslint-disable-next-line no-console
      console.error('Insecure environment configuration:\n  - ' + detail);
      throw new Error(
        'Environment validation failed: insecure JWT secret(s) in production',
      );
    }

    // The platform-admin identity MUST be cryptographically isolated from the
    // tenant identity. If the admin secrets are configured in production, they
    // must be distinct from each other AND from the tenant JWT secrets —
    // otherwise an admin token could be forged with the tenant secret (or vice
    // versa), collapsing the very separation the admin console depends on.
    const adminSecretErrors: string[] = [];
    const adminSecret = result.data.ADMIN_JWT_SECRET;
    const adminRefreshSecret = result.data.ADMIN_JWT_REFRESH_SECRET;
    if (adminSecret) {
      // Refuse a copied-from-example / committed dev-default admin signing key
      // in production: a guessable ADMIN_JWT_SECRET lets anyone forge an
      // `aud: vewport-admin` token and clear the admin guard. The dev compose
      // defaults contain "change-in-production", so the existing markers match.
      const adminPlaceholder = placeholderSecretError(
        'ADMIN_JWT_SECRET',
        adminSecret,
      );
      if (adminPlaceholder) adminSecretErrors.push(adminPlaceholder);
      if (adminRefreshSecret) {
        const refreshPlaceholder = placeholderSecretError(
          'ADMIN_JWT_REFRESH_SECRET',
          adminRefreshSecret,
        );
        if (refreshPlaceholder) adminSecretErrors.push(refreshPlaceholder);
      }
      // The admin identity MUST be cryptographically isolated from the tenant:
      // the admin secrets must differ from the tenant JWT secrets (else an admin
      // token could be forged with the tenant secret, or vice versa).
      if (
        adminSecret === result.data.JWT_SECRET ||
        adminSecret === result.data.JWT_REFRESH_SECRET ||
        (adminRefreshSecret !== undefined &&
          (adminRefreshSecret === result.data.JWT_SECRET ||
            adminRefreshSecret === result.data.JWT_REFRESH_SECRET))
      ) {
        adminSecretErrors.push(
          'ADMIN_JWT_SECRET / ADMIN_JWT_REFRESH_SECRET must differ from JWT_SECRET and JWT_REFRESH_SECRET',
        );
      }
      if (adminRefreshSecret && adminSecret === adminRefreshSecret) {
        adminSecretErrors.push(
          'ADMIN_JWT_SECRET must differ from ADMIN_JWT_REFRESH_SECRET',
        );
      }
    }
    if (adminSecretErrors.length > 0) {
      const detail = adminSecretErrors.join('\n  - ');
      // eslint-disable-next-line no-console
      console.error('Insecure admin identity configuration:\n  - ' + detail);
      throw new Error(
        'Environment validation failed: insecure admin JWT secret(s) in production',
      );
    }

    // The unsubscribe HMAC key ships a committed dev default (the schema
    // default keeps local + CI running with no .env). In production that
    // default makes every unsubscribe link forgeable for any user id —
    // `sig = HMAC(userId:category)` under a publicly-known key — which is
    // how it reached the live box once (rotated 2026-07-19). The schema
    // deliberately has no length floor (the dev default must keep parsing),
    // so both the placeholder check and the floor live here, production-only.
    const unsubscribeSecret = result.data.UNSUBSCRIBE_SECRET;
    const unsubscribeErrors = [
      placeholderSecretError('UNSUBSCRIBE_SECRET', unsubscribeSecret),
      unsubscribeSecret.length < 32
        ? 'UNSUBSCRIBE_SECRET must be at least 32 characters in production'
        : null,
    ].filter((message): message is string => message !== null);
    if (unsubscribeErrors.length > 0) {
      const detail = unsubscribeErrors.join('\n  - ');
      // eslint-disable-next-line no-console
      console.error('Insecure environment configuration:\n  - ' + detail);
      throw new Error(
        'Environment validation failed: insecure UNSUBSCRIBE_SECRET in production',
      );
    }
  }

  return result.data;
}

export default (): EnvConfig => validateEnv(process.env);
