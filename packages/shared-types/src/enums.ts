export enum SystemRole {
  SUPER_ADMIN = 'super_admin',
  USER = 'user',
}

export enum OrgRole {
  OWNER = 'owner',
  ADMIN = 'admin',
  EDITOR = 'editor',
  VIEWER = 'viewer',
}

export enum OrgPlan {
  FREE = 'free',
  STARTER = 'starter',
  PROFESSIONAL = 'professional',
  /**
   * Build-your-own tier. Limits are NOT fixed by the plan — they are derived
   * from the purchased quantities on the Stripe subscription: each €5
   * screen-unit grants 1 screen + 5 GB (bound together, never sold apart).
   * Resolved by `effectiveLimitsFor` from `Organization.screenAddonQuantity`.
   * Team membership is unlimited on every tier (ADR-174 — seats removed).
   */
  CUSTOM = 'custom',
  /**
   * @deprecated Legacy tiers retained only so historical `organizations.plan`
   * rows keep deserializing. No longer sold or shown in the pricing catalog
   * (Free / Starter / Professional / Custom are the four live packages).
   */
  BUSINESS = 'business',
  /** @deprecated See {@link OrgPlan.BUSINESS}. */
  ENTERPRISE = 'enterprise',
}

export enum ScreenStatus {
  ONLINE = 'online',
  OFFLINE = 'offline',
  ERROR = 'error',
  PAIRING = 'pairing',
}

export enum ScreenOrientation {
  LANDSCAPE = 'landscape',
  PORTRAIT = 'portrait',
}

export enum DesignStatus {
  DRAFT = 'draft',
  PUBLISHED = 'published',
  ARCHIVED = 'archived',
}

export enum MediaType {
  IMAGE = 'image',
  VIDEO = 'video',
  FONT = 'font',
  AUDIO = 'audio',
  DOCUMENT = 'document',
  /**
   * External embed (YouTube / Vimeo / generic webpage URL) rendered as a
   * sandboxed iframe. Embed assets carry `externalUrl` + `embedProvider`
   * and have NO bucket object — `storageKey` and `checksumSha256` are NULL,
   * `fileSize` is 0, and no media-worker job is enqueued for them.
   */
  EMBED = 'embed',
  /**
   * External live/VOD stream played in a real `<video>` element (HLS via
   * hls.js, or a progressive `file` mp4/webm) — distinct from EMBED, which
   * frames a third-party page in an iframe. STREAM assets carry an
   * `externalUrl` + `streamProtocol` and (optionally) an associated
   * `stream_connections` row holding an ENCRYPTED auth secret. Like EMBED
   * they have NO bucket object — `storageKey`/`checksumSha256` are NULL,
   * `fileSize` is 0, and no media-worker job is enqueued.
   */
  STREAM = 'stream',
  /**
   * ADR 183 — a third-party widget-plugin `.zip` bundle (manifest.json + entry
   * `index.html` + assets). Unpacked at ingest into content-addressed media
   * objects served over the token gateway; the entry HTML is the plugin
   * iframe's src. Ingested ONLY through the widget-plugins service, never the
   * generic media upload UI.
   */
  WIDGET_BUNDLE = 'widget_bundle',
}

/**
 * Transport protocol of an external video STREAM asset. Only the
 * {@link BROWSER_NATIVE_STREAM_PROTOCOLS} subset is playable in the
 * browser-based player in v1; the rest are reserved in the enum (so the
 * data model + UI can name them) but REJECTED at DTO validation with a
 * "needs a customer restream gateway" message until a gateway lands.
 */
export enum StreamProtocol {
  /** HLS (`.m3u8`) — adaptive bitrate, played via hls.js (or Safari-native). */
  HLS = 'hls',
  /** MPEG-DASH (`.mpd`) — RESERVED (no dependency-free browser path in v1). */
  DASH = 'dash',
  /** Progressive mp4 / webm served over http(s) — set as `<video>.src`. */
  FILE = 'file',
  /** WebRTC (WHEP/WHIP) — RESERVED (needs a signalling gateway). */
  WEBRTC = 'webrtc',
  /** RTSP — RESERVED, never browser-native (camera/NVR transport). */
  RTSP = 'rtsp',
  /** RTMP — RESERVED, never browser-native (legacy ingest transport). */
  RTMP = 'rtmp',
  /** SRT — RESERVED, never browser-native (contribution transport). */
  SRT = 'srt',
  /** MPEG-TS — RESERVED, never browser-native without a remux gateway. */
  MPEGTS = 'mpegts',
}

/**
 * The stream protocols the browser player can actually mount in v1 with
 * NO new dependency (reuses the existing hls.js + native `<video>`):
 *   - HLS  → hls.js / native HLS
 *   - FILE → `<video>.src` (progressive mp4/webm)
 * Everything else is reserved and rejected at the DTO layer. The service
 * gate references this constant so adding a browser-native protocol later
 * is a one-line change.
 */
export const BROWSER_NATIVE_STREAM_PROTOCOLS: readonly StreamProtocol[] = [
  StreamProtocol.HLS,
  StreamProtocol.FILE,
] as const;

/**
 * How an external stream is authenticated. The secret itself (if any) is
 * NEVER serialized to a client — it lives encrypted at rest in
 * `stream_connections.secret_ciphertext` and is only ever decrypted
 * server-side inside the player-payload resolver.
 *
 *   - NONE       — public stream, no credentials.
 *   - BASIC      — HTTP Basic; `username` + secret(password) → Authorization header.
 *   - BEARER     — secret is a bearer token → `Authorization: Bearer <token>`.
 *   - HEADER     — secret is sent as a custom header named `headerName`.
 *   - SIGNED_URL — the API mints/refreshes a short-lived signed URL
 *                  server-side (optionally by calling `refreshEndpoint`);
 *                  no secret ever reaches the device.
 *   - COOKIE     — RESERVED (rejected in v1; cross-origin cookie auth on a
 *                  kiosk needs same-site + CORS work not yet done).
 */
export enum StreamAuthType {
  NONE = 'none',
  BASIC = 'basic',
  BEARER = 'bearer',
  HEADER = 'header',
  SIGNED_URL = 'signedUrl',
  COOKIE = 'cookie',
}

export enum TransitionType {
  NONE = 'none',
  FADE = 'fade',
  SLIDE_LEFT = 'slide_left',
  SLIDE_RIGHT = 'slide_right',
  SLIDE_UP = 'slide_up',
  SLIDE_DOWN = 'slide_down',
  ZOOM_IN = 'zoom_in',
  ZOOM_OUT = 'zoom_out',
  WIPE_LEFT = 'wipe_left',
  WIPE_RIGHT = 'wipe_right',
  FLIP = 'flip',
  DISSOLVE = 'dissolve',
}

export enum ScheduleTargetType {
  SCREEN = 'screen',
  SCREEN_GROUP = 'screen_group',
}

export enum ScheduleContentType {
  PLAYLIST = 'playlist',
  LIVESTREAM = 'livestream',
  /**
   * Schedule-driven screen sleep: during an active window the screen blanks
   * (solid black, playback paused) and resumes its normal content the instant
   * the window ends. Has no content target.
   */
  SLEEP = 'sleep',
}

export enum ScheduleRecurrence {
  ONCE = 'once',
  DAILY = 'daily',
  WEEKLY = 'weekly',
  MONTHLY = 'monthly',
  ALWAYS = 'always',
}

export enum AnimationCategory {
  ENTRANCE = 'entrance',
  EXIT = 'exit',
  EMPHASIS = 'emphasis',
  TRANSITION = 'transition',
  CUSTOM = 'custom',
}

export enum SubscriptionStatus {
  ACTIVE = 'active',
  TRIALING = 'trialing',
  PAST_DUE = 'past_due',
  CANCELED = 'canceled',
  INCOMPLETE = 'incomplete',
}

export enum AnalyticsEventType {
  PLAY_START = 'play_start',
  PLAY_END = 'play_end',
  SCREEN_ONLINE = 'screen_online',
  SCREEN_OFFLINE = 'screen_offline',
  SCREEN_ERROR = 'screen_error',
  CONTENT_DOWNLOAD = 'content_download',
}

export enum InvitationStatus {
  PENDING = 'pending',
  ACCEPTED = 'accepted',
  REVOKED = 'revoked',
  EXPIRED = 'expired',
  // ADR 182 — invitee explicitly declined via the authenticated inbox. Unused
  // by Sub-wave 1 (the DB enum value + decline endpoint arrive in Sub-wave 2);
  // declared here so the type is stable across the wave.
  DECLINED = 'declined',
}

/**
 * ADR 182 (GitHub-model membership) — lifecycle of a domain request-to-join
 * (`organization_join_requests.status`). A user whose VERIFIED email domain
 * matches an org's VERIFIED domain can request to join; an OWNER/ADMIN approves
 * (→ active membership) or denies. No membership exists until approval.
 */
export enum JoinRequestStatus {
  PENDING = 'pending',
  APPROVED = 'approved',
  DENIED = 'denied',
}

export enum ScreenCommand {
  RESTART = 'restart',
  REFRESH = 'refresh',
  IDENTIFY = 'identify',
  SCREENSHOT = 'screenshot',
}

export enum PairingCodeStatus {
  PENDING = 'pending',
  CONSUMED = 'consumed',
  EXPIRED = 'expired',
}

/**
 * Classification of a player runtime failure, reported by the player's
 * diagnostics pipeline and persisted to `screen_diagnostics`.
 *
 *   - ASSET_DECODE — a media asset (image/video) failed to load or decode.
 *   - NETWORK      — a fetch/WebSocket call failed (config refresh,
 *                    socket drop, asset request network error).
 *   - RENDERER     — the design/canvas renderer threw or a render pass
 *                    dropped (DesignRenderer.apply rejection, React
 *                    error-boundary catch).
 *   - OOM          — an out-of-memory condition was detected.
 *   - UNKNOWN      — a failure that could not be classified.
 */
export enum ScreenDiagnosticKind {
  ASSET_DECODE = 'asset_decode',
  NETWORK = 'network',
  RENDERER = 'renderer',
  OOM = 'oom',
  UNKNOWN = 'unknown',
}

export enum ElementType {
  TEXT = 'text',
  IMAGE = 'image',
  VIDEO = 'video',
  SHAPE = 'shape',
  GROUP = 'group',
  WIDGET_CLOCK = 'widget_clock',
  WIDGET_WEATHER = 'widget_weather',
  WIDGET_RSS = 'widget_rss',
  WIDGET_SOCIAL = 'widget_social',
  WIDGET_TABLE = 'widget_table',
  WIDGET_HTML = 'widget_html',
  WIDGET_QR = 'widget_qr',
  WIDGET_COUNTDOWN = 'widget_countdown',
  WIDGET_CALENDAR = 'widget_calendar',
  WIDGET_FX = 'widget_fx',
  /** Now-serving / queue board (ticket → destination) from a live data source. */
  WIDGET_QUEUE = 'widget_queue',
  /**
   * P1c — live bar/line/pie chart driven by a public data source (Google
   * Sheets published CSV / public JSON-CSV) via the SSRF-guarded widget
   * data proxy, or an inline CSV fallback. Rendered as dependency-free
   * inline SVG so the designer and the player draw it identically.
   */
  WIDGET_CHART = 'widget_chart',
  /**
   * Menu board — sections, items, prices, descriptions and sold-out ("86")
   * styling from a live data source or inline CSV. A restaurant/café signage
   * staple rendered as a styled board (not a plain grid).
   */
  WIDGET_MENU = 'widget_menu',
  /**
   * Room-status door panel — shows whether a room is free or in use right now
   * (and until when) from a live calendar feed, or an inline list of today's
   * bookings. A meeting-room / office signage staple.
   */
  WIDGET_ROOM = 'widget_room',
  /**
   * Bell countdown — a period-aware countdown to the next bell on an inline
   * daily schedule (e.g. school periods, gym class blocks). Shows the current
   * period and a live count-down to the next boundary, rolling to tomorrow's
   * first bell once the day is done.
   */
  WIDGET_BELL = 'widget_bell',
  /**
   * ADR 183 — a placed third-party widget plugin. ONE generic element type for
   * every installed plugin (the built-in `widget_*` kinds are untouched); the
   * concrete plugin + its config live in `fabricObject.data.config`
   * ({@link WidgetPluginElementData}).
   */
  WIDGET_PLUGIN = 'widget_plugin',
}

/**
 * P1 — provenance of an imported media asset. Set on `media_assets.import_source`
 * so a re-import can find and overwrite the same asset (the
 * `(organizationId, importSource, importRef)` unique index keys the upsert).
 *
 *   - `canva`  — exported from a Canva design via the Canva Connect bridge;
 *                `importRef` is the Canva design id.
 *   - `office` — a per-page IMAGE rasterized from an uploaded `.pptx`/`.pdf`
 *                by the office-convert worker; `importRef` is
 *                `<sourceMediaId>:<pageIndex>`.
 */
export enum ImportSource {
  CANVA = 'canva',
  OFFICE = 'office',
  /**
   * P3 — a media asset imported from a public URL via the agent API
   * (`POST /v1/media/from-url`). `importRef` is a SHA-1 of the source URL so
   * re-importing the same URL upserts in place rather than duplicating.
   */
  EXTERNAL = 'external',
}

/**
 * P1c — how a SAVED data source (the `data_sources` registry) authenticates to
 * its (still public-host) endpoint. The secret is stored ENCRYPTED at rest and
 * injected server-side by the widget proxy — it NEVER rides on a widget config
 * serialized to a player.
 *
 *   - NONE   — public source, no credential (the default; same as an inline URL).
 *   - BEARER — secret is a bearer token → `Authorization: Bearer <token>`.
 *   - HEADER — secret is sent as a custom header named `authHeaderName`.
 */
export enum DataSourceAuthType {
  NONE = 'none',
  BEARER = 'bearer',
  HEADER = 'header',
}

/**
 * P2 — Emergency Alert broadcast targeting scope. An org-level broadcast sets
 * the per-screen emergency override (resolver priority 0) on every screen the
 * scope resolves to, reusing the same primitive + REALTIME fan-out the
 * single-screen override uses.
 *
 *   - ALL    — every active, non-video-wall-member screen in the org.
 *   - GROUPS — the union of the members of the targeted screen groups.
 *   - SCREENS — an explicit list of screen ids.
 */
export enum AlertScope {
  ALL = 'all',
  GROUPS = 'groups',
  SCREENS = 'screens',
}

/**
 * Lifecycle of an {@link AlertScope} broadcast.
 *
 *   - ACTIVE  — currently overriding its targeted screens.
 *   - CLEARED — an operator cleared it before its duration elapsed.
 *   - EXPIRED — the auto-restore delayed job fired at `durationSec`.
 */
export enum AlertStatus {
  ACTIVE = 'active',
  CLEARED = 'cleared',
  EXPIRED = 'expired',
}

/**
 * What the baked alert content IS — fixed at broadcast time so a later edit /
 * delete of the source template never mutates a live alert.
 *
 *   - DESIGN — a full `DesignData` (a chosen alert TEMPLATE's canvas, or a
 *              full-bleed layout synthesized from a raw message). Resolves to a
 *              `design` ScreenContentPayload → rendered by the shared renderer,
 *              identical in designer and player.
 *   - URL    — a public http(s) takeover URL. Resolves to a `livestream`
 *              ScreenContentPayload → framed full-screen (the exact path the
 *              legacy single-screen override already uses).
 *   - MEDIA  — an emergency video takeover (a public HLS `.m3u8` or progressive
 *              `.mp4` URL) that MAY play with sound (`contentWithSound`).
 *              Resolves to a `livestream` ScreenContentPayload carrying
 *              `withSound` → played in a real `<video>` (the HLS/direct path),
 *              unmuted when requested (a muted fallback applies if the browser
 *              still blocks unmuted autoplay). Distinct from URL only in that it
 *              can carry audio.
 */
export enum AlertContentKind {
  DESIGN = 'design',
  URL = 'url',
  MEDIA = 'media',
}

/**
 * Severity of a raw-message alert. Drives the synthesized full-bleed layout's
 * band colour + eyebrow label (the procurement-relevant CAP-style levels for
 * education / healthcare / government).
 */
export enum AlertSeverity {
  INFO = 'info',
  WARNING = 'warning',
  CRITICAL = 'critical',
}

/**
 * Provenance of an alert broadcast.
 *
 *   - MANUAL — an operator fired it from the dashboard composer.
 *   - CAP    — the env-gated CAP/IPAWS poller auto-fired it off a matching
 *              feed alert (dark unless `CAP_FEED_URL` is configured).
 */
export enum AlertSource {
  MANUAL = 'manual',
  CAP = 'cap',
}

// ============================================================================
// Order-kiosk / interactive layer
// ----------------------------------------------------------------------------
// Turns a passive signage display into an interactive, touch-driven station
// (self-order, queue/number terminal, presentation kiosk) while keeping its
// normal signage content as the idle / attract ("screen protector") state.
// Payment is intentionally NOT implemented — the order flow stops at the
// store's existing till; the enums below name the future drop-in targets so
// the schema, seams, and UI can refer to them before any is wired.
// ============================================================================

/**
 * What ROLE a paired screen plays.
 *
 *   - DISPLAY — a passive signage display (the historical default; every
 *     existing screen is a DISPLAY after the additive migration).
 *   - KIOSK   — an interactive, touch-driven station: it passes user input
 *     through to an interactive Kiosk App, can run an ordering flow, and
 *     reports interaction events back to the server. A KIOSK still shows its
 *     normal signage content as its idle / attract ("screen protector") state.
 */
export enum ScreenDeviceKind {
  DISPLAY = 'display',
  KIOSK = 'kiosk',
}

/**
 * How an interactive Kiosk App's UI is delivered to the player.
 *
 *   - HOSTED — an uploaded HTML bundle stored in the media bucket and served
 *     full-screen through the CDN token gateway (the "put HTML files and
 *     manage on distance" path).
 *   - URL    — a self-hosted external URL the operator points at, framed
 *     full-screen as an interactive sandboxed iframe.
 *   - DESIGN — a built-in Vewport design used as the interactive surface
 *     (reuses the existing designer/renderer).
 *   - TEMPLATE — a first-party Vewport kiosk template ({@link KioskTemplate})
 *     rendered by the standalone kiosk runtime and customized via a
 *     {@link KioskTheme}. The player loads the runtime URL; the bridge `init`
 *     carries the template id + theme + resolved catalog so the runtime renders
 *     a branded, interactive order view with NO signage-designer involvement.
 */
export enum KioskAppSource {
  HOSTED = 'hosted',
  URL = 'url',
  DESIGN = 'design',
  TEMPLATE = 'template',
}

/** Lifecycle of a self-order placed at a kiosk. */
export enum KioskOrderStatus {
  /** Being assembled on the screen; not yet sent anywhere. */
  CART = 'cart',
  /** Customer confirmed; handed to the counter/KDS and given a queue number. */
  SUBMITTED = 'submitted',
  PREPARING = 'preparing',
  READY = 'ready',
  COMPLETED = 'completed',
  CANCELLED = 'cancelled',
}

/**
 * Payment state of an order. NONE is the only state reachable today — Vewport
 * ships display + ordering only and hands payment off to the store's existing
 * till. The remaining states exist so a future payment provider (Stripe
 * Terminal / Adyen / Tap-to-Pay) drops into the payment seam with no schema
 * change.
 */
export enum KioskPaymentStatus {
  NONE = 'none',
  PENDING = 'pending',
  AUTHORIZED = 'authorized',
  PAID = 'paid',
  FAILED = 'failed',
  REFUNDED = 'refunded',
}

/** Lifecycle of a now-serving queue ticket (the "number terminal"). */
export enum QueueTicketStatus {
  WAITING = 'waiting',
  CALLED = 'called',
  SERVED = 'served',
  NO_SHOW = 'no_show',
}

/** Lifecycle of a customer's interaction session on a kiosk screen. */
export enum KioskSessionStatus {
  ACTIVE = 'active',
  IDLE = 'idle',
  ENDED = 'ended',
}

/**
 * Identifies a payment-collection backend behind the payment seam. Only NONE
 * is wired today (no live payment). The rest name the drop-in targets so the
 * seam, order schema, and UI can refer to them before any is implemented.
 */
export enum PaymentProviderKind {
  NONE = 'none',
  STRIPE_TERMINAL = 'stripe_terminal',
  ADYEN = 'adyen',
  TAP_TO_PAY = 'tap_to_pay',
  EXTERNAL = 'external',
}

/**
 * Identifies a point-of-sale / catalog backend behind the POS connector seam.
 * MANUAL (operator-entered catalog) is the only one wired today; the rest name
 * the integration targets (menu/catalog sync, order push to a KDS) so the seam
 * and catalog schema can refer to them before any connector is implemented.
 */
export enum PosConnectorKind {
  MANUAL = 'manual',
  SQUARE = 'square',
  TOAST = 'toast',
  LIGHTSPEED = 'lightspeed',
  ODOO = 'odoo',
}
