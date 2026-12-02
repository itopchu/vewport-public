import type {
  ScreenCommand,
  ScreenDeviceKind,
  ScreenOrientation,
  ScreenStatus,
} from './enums';
import type { PlayerKioskApp, ScreenCapabilities } from './kiosk';
import type { OrgFont } from './fonts';
import type { PlayerWidgetPlugin } from './widget-plugins';
import type { ResolvedVideoWall } from './video-wall';
import type { PlaylistDefaults, ResolvedPlaylistItem } from './playlist';
import type { ActiveSchedule } from './schedule';
import type { ScreenContentPayload } from './player-content';
import type { DesignData } from './design';

/** Public sort keys accepted by the screens collection endpoint. */
export const SCREEN_SORT_FIELDS = [
  'name',
  'status',
  'createdAt',
  'updatedAt',
  'lastSeenAt',
] as const;

export type ScreenSortField = (typeof SCREEN_SORT_FIELDS)[number];

export interface ScreenMetadata {
  deviceModel?: string;
  osVersion?: string;
  appVersion?: string;
  [key: string]: unknown;
}

/**
 * Playhead telemetry sample (Sprint 4.1), shipped inside the heartbeat's
 * free-form `deviceInfo` bag under the `playhead` key. `ScreenMetadata`
 * carries an open index signature and the gateway merges `deviceInfo`
 * verbatim into the screen's jsonb `metadata` column, so no API or schema
 * change is involved — the dashboard (and support) can see where playback
 * is and when it last advanced, even when the render loop is wedged but the
 * heartbeat keeps reporting ONLINE.
 *
 * Cross-boundary wire shape (Rule 3): written by the player's
 * `SocketManager.emitHeartbeat` and read back by the API's now-playing
 * resolver (`ScreensService.getNowPlaying`), which correlates `itemId`
 * against the resolved playlist and derives freshness from the
 * server-stamped `screen.lastSeenAt` — NEVER from `lastAdvanceAtMs`,
 * which is player wall-clock and must not be compared to server time.
 */
export interface PlayerPlayheadSample extends Record<string, unknown> {
  /** Id of the playlist item currently on screen. */
  itemId: string | null;
  /** Index of that item within the live playlist. */
  index: number;
  /** Ms since the item committed. */
  elapsedMs: number;
  /** Wall-clock ms of the last advance (= the current item's commit). */
  lastAdvanceAtMs: number;
}

/**
 * Low-resolution snapshot of what the screen is currently playing,
 * produced by the snapshot-capture pipeline. Mirrors the API's
 * `ScreenResponseDto.snapshot` block 1:1.
 *
 * `state` decodes as:
 *  - `none`               — no snapshot has ever been committed for this screen.
 *  - `available`          — a fresh frame is present (`signedUrl` set).
 *  - `stale`              — the last committed frame is older than ~5 min.
 *  - `unavailable_iframe` — the rendered content is a cross-origin iframe the
 *                           player physically cannot rasterize.
 *  - `unavailable_cors`   — a tainted-canvas / CORS condition blocked capture.
 *
 * `signedUrl` is a short-TTL presigned GET URL, only non-null when a real frame
 * exists (`available` / `stale`). The screens LIST endpoint only hydrates a real
 * URL for `available` / `stale` rows; every other row stays `none`. The detail
 * endpoint hydrates a single screen fully.
 */
export interface ScreenSnapshot {
  signedUrl: string | null;
  updatedAt: string | null;
  state: 'available' | 'stale' | 'unavailable_iframe' | 'unavailable_cors' | 'none';
}

/**
 * HTTP header the player attaches to every authenticated player-api call
 * (`/player/config`, `/player/heartbeat`), and the socket `auth` field used
 * on the realtime handshake, carrying the **screen slug** taken from the
 * kiosk URL the device is rendering.
 *
 * The server binds the opaque screen token to this slug: a token minted for
 * screen A is refused (401 / socket reject) when the device claims to be a
 * different screen URL. Screen slugs are globally unique, so the slug alone
 * pins the screen. This closes the pairing-licensing hole where one paired
 * token, reused across `/<org>/<otherScreen>` URLs in the same browser, lit
 * up every screen without re-pairing. Lowercase because Node lowercases
 * incoming header names; the socket `auth` key uses the camelCase form.
 */
export const SCREEN_SLUG_HEADER = 'x-screen-slug';
export const SCREEN_SLUG_AUTH_FIELD = 'screenSlug';

export interface Screen {
  id: string;
  organizationId: string;
  /**
   * The site (location) this screen physically belongs to. Every screen is
   * assigned to a site — defaulting to the org's primary site — so its kiosk
   * orders and (in later phases) signage roll up under the right location.
   * Nullable only for back-compat with payloads minted before the multi-site
   * layer; the server always populates it now.
   */
  siteId?: string | null;
  name: string;
  slug: string;
  orientation: ScreenOrientation;
  resolutionW: number;
  resolutionH: number;
  /**
   * What role this screen plays — a passive signage `display` (the default) or
   * an interactive `kiosk` (touch-driven, runs a Kiosk App / ordering flow,
   * reports interaction events). Optional only for back-compat with payloads /
   * fixtures minted before the kiosk layer; the server always populates it now,
   * and an absent value reads as `display`.
   */
  deviceKind?: ScreenDeviceKind;
  /**
   * Operator-declared hardware capabilities (touch / printer / paymentTerminal
   * / scanner / nfc / cashDrawer). Absent keys read as `false`; `{}` for a plain
   * display. Optional for the same back-compat reason as {@link deviceKind};
   * the server always populates it now.
   */
  capabilities?: ScreenCapabilities;
  status: ScreenStatus;
  /** Operator on/off switch. A disabled screen is kept (history,
   *  pairing, group) but treated as intentionally inactive — excluded
   *  from "needs attention" and visually de-emphasized. Default true. */
  enabled: boolean;
  /**
   * Force fullscreen (auto): when true the paired player enters fullscreen on
   * the next user gesture (tap / click / keypress) and re-enters whenever
   * fullscreen is lost. Browsers require a real user gesture for
   * `requestFullscreen`, so a gestureless device cannot be forced — those keep
   * using OS/browser kiosk mode. Optional for back-compat with payloads minted
   * before the column existed; an absent value reads as `false`.
   */
  forceFullscreen?: boolean;
  /**
   * Per-screen pairing lock override (ADR 175). Tri-state: `true` refuses
   * self-service pairing (regenerate code / bind / confirm) for THIS screen
   * regardless of the org default; `false` explicitly allows pairing even
   * when the org-wide lock (`disableSelfServicePairing`) is on; `null`
   * inherits the org default. OWNER-only to change
   * (`PATCH /v1/screens/:id`). Optional for back-compat with payloads minted
   * before the column existed; an absent value reads as `null` (inherit).
   */
  pairingLocked?: boolean | null;
  /**
   * True when a per-screen disconnect-PIN override is set — the on-device
   * disconnect button then requires THAT PIN (the org PIN is ignored for this
   * screen). Presence flag only: the PIN and its bcrypt hash are never
   * exposed. False/absent = no override, the org-level PIN (if any) applies.
   * Set/cleared OWNER-only via `PATCH /v1/screens/:id` (`disconnectPin`,
   * ADR 175).
   */
  disconnectPinSet?: boolean;
  /**
   * Platform-moderation blackout stamp (Workstream E), or null. When set
   * the screen renders nothing (same blackout as `enabled: false`) until
   * platform staff re-enable it; the dashboard badges it "Disabled by
   * Vewport" with {@link moderationDisabledReason}. Optional for
   * back-compat with payloads minted before the column existed.
   */
  moderationDisabledAt?: string | null;
  /** Operator-facing reason recorded with the blackout, or null. */
  moderationDisabledReason?: string | null;
  /** True when this is a placeholder screen seeded by first-run onboarding
   *  (badged "Sample", excluded from the `screens` plan-limit count,
   *  removable via "Clear samples"). Default false on real screens. */
  isSample: boolean;
  /**
   * `true` when the screen is currently bound to a device — a device
   * token has been issued and not yet revoked. While locked, the
   * server rejects new pairing-code regeneration and refuses additional
   * `pair()` attempts; the operator must explicitly unlock first.
   *
   * Optional only for legacy compatibility with API responses minted
   * before this field existed; the server always populates it now.
   */
  locked?: boolean;
  lastSeenAt: string | null;
  lastIp: string | null;
  userAgent: string | null;
  currentGroupId: string | null;
  /**
   * The single content source for the screen: the Playlist it plays. A screen
   * that should "just show one design / livestream" is backed by an auto-wrapped
   * one-item Playlist (slug `_auto_%`, hidden from the library). The legacy
   * direct `currentDesignId` / `currentLivestreamUrl` slots were dropped in
   * Phase 7 of the composition redesign — all normal content resolves through a
   * Playlist (or the emergency override below).
   */
  currentPlaylistId: string | null;
  /**
   * Display name of the currently-assigned Playlist, or null when none.
   * Resolved server-side (LEFT JOIN) on every screen read/write so the
   * dashboard never needs a second playlist fetch to label "Now playing".
   * This is the single source of truth for the playlist name across the
   * screen list, detail card, and "By playlist" filter. Optional for back-compat
   * with older fixtures/payloads minted before the field existed; the server
   * always populates it now.
   */
  currentPlaylistName?: string | null;
  /**
   * Interactive-kiosk layer — the Kiosk App this screen runs as its interactive
   * overlay, or null for plain signage. Optional for back-compat with payloads
   * minted before the kiosk layer; the server always populates it now.
   */
  currentKioskAppId?: string | null;
  /**
   * Power-user emergency takeover URL, or null. When set it OVERRIDES all
   * normal content (playlist / video wall) and the screen shows this URL
   * full-screen — for emergency broadcasts, alarms, evacuation messages.
   * Highest priority in the player resolver. Rendered as a livestream URL
   * (HLS → video/HLS path; other URLs → a sandboxed iframe). Set/cleared only
   * via the dedicated emergency-override endpoint (audit-logged). */
  emergencyOverrideUrl: string | null;
  metadata: ScreenMetadata;
  /**
   * Low-resolution snapshot of what the screen is currently playing, when the
   * read path hydrated it. Optional/nullable because the LIST endpoint only
   * fills a real frame for `available`/`stale` rows (others stay `none`) and
   * older payloads minted before the snapshot pipeline omit it entirely. The
   * detail endpoint always populates this. Consumers must treat an absent /
   * null value, or `state === 'none'`, as "no preview yet".
   */
  snapshot?: ScreenSnapshot | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScreenGroup {
  id: string;
  organizationId: string;
  name: string;
  description: string | null;
  screenIds: string[];
  createdAt: string;
  updatedAt: string;
}

/**
 * Fleet-wide screen status tally for the active organization, returned by
 * `GET /v1/screens/stats`. Tenant- and per-client-ownership-scoped exactly like
 * the screens list, but computed with a single grouped `COUNT(*)` so the
 * dashboard's "X online / Y offline" counters and the "needs attention" badge
 * stay accurate across the WHOLE fleet without paging every row into the client
 * (the list endpoint itself is paginated, so the client never holds all rows).
 *
 * `total` is every screen in scope; `online` / `offline` / `pairing` / `error`
 * are the per-status counts and sum to `total`. `attention` is the subset the
 * dashboard nags about — *enabled* screens currently in `error` — and is
 * therefore always <= `error`.
 *
 * `paired` is the plan-quota basis: PAIRED displays consuming a slot — paired
 * non-sample screens + paired video-wall tiles. Reported ORG-WIDE (the quota is
 * org-wide), so it is NOT one of the per-status buckets summing to `total`.
 */
export interface ScreenStatsResult {
  total: number;
  online: number;
  offline: number;
  pairing: number;
  error: number;
  attention: number;
  paired: number;
}

export interface PairingChallenge {
  code: string;
  expiresAt: string;
}

export interface PairingResult {
  screen: Screen;
  token: string;
}

/**
 * Mutual-confirmation handshake (pairing-redesign P2.1). Returned by
 * `POST /v1/screens/:id/pair-device` when `PAIRING_REQUIRE_CONFIRMATION` is on:
 * the device code has been consumed (resolving the {@link deviceId}) and a
 * human {@link phrase} stashed, but NO token has been minted yet. The dashboard
 * shows the phrase, the device renders it on the big screen, and the operator
 * confirms they match before the token is minted at `confirm-binding`.
 */
export interface PairingVerification {
  /** The opaque device handle the operator must confirm. */
  deviceId: string;
  /** Glanceable phrase shown on the physical screen, e.g. `PURPLE-TIGER-42`. */
  phrase: string;
}

/**
 * Discriminated response of `POST /v1/screens/:id/pair-device`. With
 * mutual-confirmation OFF (default) the bind is immediate (`bound:true`); with
 * it ON the bind is deferred (`bound:false`) and carries the {@link verification}
 * the operator must confirm. `bound` is the discriminant.
 */
export type PairDeviceResponse =
  | { screenId: string; bound: true }
  | { screenId: string; bound: false; verification: PairingVerification };

/**
 * Body of `POST /v1/screens/:id/confirm-binding` (P2.1 phase 2). The operator
 * confirms the on-screen phrase matches; the server mints the token + owner in
 * one save against the (still-live) `devphrase:<deviceId>` stash.
 */
export interface ConfirmBindingRequest {
  deviceId: string;
}

/** Result of a successful `confirm-binding`: the token bundle is now waiting at
 *  the device's claim for its next pairing-status poll. */
export interface ConfirmBindingResponse {
  screenId: string;
  bound: true;
}

/**
 * Maximum number of (screenId, deviceId) pairs accepted in a single
 * `POST /v1/screens/confirm-bindings` request. Sized for the largest
 * realistic video-wall grid an operator confirms in one pass; mirrored by
 * the API DTO's `@ArrayMaxSize` so the cap is enforced server-side and the
 * dashboard can pre-validate before sending.
 */
export const MAX_BATCH_CONFIRM_BINDINGS = 64;

/**
 * One (screenId, deviceId) pair in a batch confirm-binding request — the same
 * two inputs the single `POST /v1/screens/:id/confirm-binding` endpoint takes,
 * with the screen id moved into the body so several can be confirmed at once
 * (e.g. every tile of a video wall).
 */
export interface BatchConfirmBindingItem {
  /** Screen whose deferred binding is being finalized. Must be in the caller's org. */
  screenId: string;
  /** Opaque device handle from that screen's pair-device verification response. */
  deviceId: string;
}

/**
 * Body of `POST /v1/screens/confirm-bindings` — batch finalize several pending
 * mutual-confirmation bindings (e.g. all tiles of a video wall) in one request.
 * Each item runs the existing single-item confirm in isolation; one failing
 * item never aborts the others.
 */
export interface BatchConfirmBindingRequest {
  confirmations: BatchConfirmBindingItem[];
}

/**
 * Per-item outcome of a batch confirm-binding, in request order. `bound` is
 * true when that screen's token was minted exactly as the single endpoint would
 * have; on failure `bound` is false and `error` carries a client-safe reason
 * (bad/expired phrase, already paired, not found, or forbidden). A not-found /
 * cross-org screen surfaces as that item's `error` — never cross-tenant data.
 */
export interface BatchConfirmBindingItemResult {
  screenId: string;
  bound: boolean;
  error?: string;
}

/** Result of `POST /v1/screens/confirm-bindings`: one entry per requested item. */
export interface BatchConfirmBindingResult {
  results: BatchConfirmBindingItemResult[];
}

/**
 * Token bundle a device collects once its claim is ready — the single source of
 * truth for the `{ screen, token, config }` the player persists after pairing.
 * Mirrors the API's `PairResponseDto` 1:1.
 */
export interface PlayerPairBundle {
  screen: Screen;
  token: string;
  config: PlayerConfig;
}

/**
 * Discriminated union returned by `POST /v1/player/pairing-status` — the single
 * source of truth shared by the API controller and the player.
 *
 *  - `{ paired:false }` — nothing yet (no claim, no phrase).
 *  - `{ paired:false, verifying:true, phrase }` — mutual-confirmation phase 1 is
 *    done; the device renders {@link DevicePairingVerifying.phrase} on the big
 *    screen while it waits for the operator to confirm. The phrase is a PEEK
 *    (returned on every poll until the operator confirms or it expires), NOT a
 *    one-shot — so a poll that races the render still sees it.
 *  - `{ paired:true } & PlayerPairBundle` — phase 2 done; the token bundle is
 *    delivered exactly once (the claim is single-use). The device must persist
 *    the token immediately.
 *
 * `paired` (plus `verifying` on the unpaired branch) is the discriminant.
 */
export interface DevicePairingPending {
  paired: false;
}
export interface DevicePairingVerifying {
  paired: false;
  verifying: true;
  phrase: string;
}
/**
 * Device-auth choose-on-TV hand-off (SECURITY.md I-38): a signed-in operator
 * entered THIS device's pairing code at `/activate`. The poll delivers the
 * short-lived, NARROW device-claim session token EXACTLY ONCE — it can only
 * list unpaired screens and complete one bind, and is revoked at bind. The
 * user's own session/JWT never reaches the display. The device switches to
 * its on-screen picker on receipt.
 */
export interface DevicePairingChooseOnDevice {
  paired: false;
  chooseOnDevice: true;
  sessionToken: string;
  organizationName: string;
}
export type DevicePairingStatus =
  | DevicePairingPending
  | DevicePairingVerifying
  | DevicePairingChooseOnDevice
  | ({ paired: true } & PlayerPairBundle);

/**
 * Device-auth choose-on-TV — the on-TV alternative to the phone-claim QR.
 * There is no separate sign-in code: the operator approves the SAME pairing
 * code the waiting display shows (`POST /v1/screens/device-auth/approve`),
 * and the TV's pairing-status poll delivers the device-claim session
 * ({@link DevicePairingChooseOnDevice}).
 */
export interface DeviceAuthApproveRequest {
  userCode: string;
}

export interface DeviceAuthApproveResponse {
  approved: true;
}

/** Row of the on-TV picker: the org's screens with no connected display. */
export interface DeviceAuthClaimableScreen {
  id: string;
  name: string;
  resolutionW: number;
  resolutionH: number;
  isSample: boolean;
}

export interface DeviceAuthScreensResponse {
  screens: DeviceAuthClaimableScreen[];
  organizationName: string;
}

/**
 * Bind request from the approved TV session: claim an existing unpaired screen
 * (`screenId`) or provision a fresh one (`name` optional — the server names it
 * when absent, so a remote-only TV never needs text input). Exactly one path
 * per call; the response is the standard {@link PlayerPairBundle}.
 */
export interface DeviceAuthBindRequest {
  screenId?: string;
  name?: string;
}

export interface ScreenHeartbeat {
  screenId: string;
  status: ScreenStatus;
  deviceInfo?: ScreenMetadata;
}

export interface ScreenCommandPayload {
  command: ScreenCommand;
  issuedAt: string;
  issuedByUserId: string;
}

export interface PlayerConfig {
  /**
   * Full resolved payload when legacy config slots cannot represent it (baked
   * alerts, sleep, livestream sound), also used as the player's live checkpoint.
   * A fresh server config replaces the checkpoint with its current resolved
   * payload or complete legacy slots.
   */
  lastContent?: ScreenContentPayload;
  screen: Screen;
  organization: {
    id: string;
    name: string;
    branding: {
      logoUrl?: string;
      primaryColor?: string;
      secondaryColor?: string;
    } | null;
  };
  heartbeatIntervalSeconds: number;
  wsNamespace: string;
  activeDesign: PlayerActiveDesign | null;
  activePlaylist: PlayerActivePlaylist | null;
  /** Full-screen livestream/embed URL the screen is showing, or null.
   *  Mutex with activeDesign/activePlaylist. */
  activeLivestreamUrl: string | null;
  /** Resolved video wall this display renders, or null. Set only when this
   *  config was minted for a video-wall TILE device; mutex with the other
   *  three active* slots. */
  activeVideoWall: ResolvedVideoWall | null;
  activeSchedule: ActiveSchedule | null;
  /**
   * FREE-tier branding: when true the player renders the holographic Vewport
   * mark in the bottom-left corner over all content. Set only for screens
   * owned by a FREE-plan org; false on every paid plan.
   */
  showWatermark: boolean;
  /**
   * Pairing-redesign P2.4 (per-screen override per ADR 175) — when true an
   * EFFECTIVE disconnect PIN exists (the screen's own override, or the org
   * PIN when the screen has none), so the on-device disconnect button must
   * collect the PIN and verify it via `POST /v1/player/verify-disconnect-pin`
   * before unpairing. False (the default, and dark by default) ⇒ the
   * disconnect button unpairs immediately. Carries only the boolean gate flag
   * — never the PIN or its hash.
   */
  disconnectPinRequired: boolean;
  /**
   * Non-null when playback is locked but content is preserved — currently
   * only when a FREE org's 1-month period has lapsed. The player stops
   * advancing content and shows a branded holding screen; the moment the
   * org upgrades this clears and playback resumes on the next config poll.
   */
  playbackLock: PlayerPlaybackLock | null;
  /**
   * Interactive-kiosk layer — the Kiosk App bound to this screen, or null. When
   * non-null (a `kiosk` device with an app assigned) the player runs the
   * interactive overlay over its normal signage (which becomes the idle /
   * attract "screen protector" layer). Optional for back-compat with player
   * configs cached before the kiosk layer; absent/null = no overlay.
   */
  activeKioskApp?: PlayerKioskApp | null;
  /**
   * Organization brand fonts (ADR 179) — each `{ id, family, url, format }`.
   * The player registers every entry with `new FontFace(family, url,
   * { display: 'swap' })` → `document.fonts.add(face)` BEFORE the design
   * first-paint gate so operator text elements that reference a brand family
   * render with the real face rather than a system fallback. Empty array when
   * the org uploaded none. Optional for back-compat with configs cached before
   * org fonts shipped (absent ⇒ treat as `[]`). In TOKEN delivery mode each
   * `url` is a stable `/m/<token>/<key>` path (no presign staleness across
   * config refreshes).
   */
  orgFonts?: OrgFont[];

  /**
   * Org-private third-party widget plugins (ADR 183) available to this
   * screen's designs. Each `entryUrl` is a stable `/m/<token>/<key>` gateway
   * path (no presign staleness) for a trusted outer runtime containing the
   * opaque customer child. Unmarked legacy entries do not execute.
   * Only `active` plugins ship. Optional/back-compat (absent ⇒ treat as `[]`).
   */
  orgWidgetPlugins?: PlayerWidgetPlugin[];
}

export interface PlayerPlaybackLock {
  reason: 'free_expired';
  /** Short, already-resolved headline the player shows on the holding card. */
  title: string;
  /** Supporting line under the headline. */
  message: string;
}

export interface PlayerActiveDesign {
  id: string;
  name: string;
  canvasData: DesignData;
}

export interface PlayerActivePlaylist {
  id: string;
  name: string;
  defaults: PlaylistDefaults;
  items: ResolvedPlaylistItem[];
}

export type ScreenEvent =
  | { type: 'content:updated'; screenId: string; payload: ScreenContentPayload }
  | { type: 'command'; screenId: string; command: ScreenCommand; issuedByUserId: string }
  | { type: 'config:updated'; screenId: string };
