export const REDIS_CLIENT = Symbol('REDIS_CLIENT');

/**
 * Pub/sub channel for media-pipeline status flips (PROCESSING → READY/FAILED).
 * The media worker PUBLISHES here; the dashboard gateway SUBSCRIBES and
 * forwards to the org's `/dashboard` room as a `media:status` event. A Redis
 * hop (not direct injection) because WorkersModule ↔ ScreensModule would
 * otherwise form a module cycle.
 */
export const MEDIA_STATUS_CHANNEL = 'vewport:media-status';

/** Payload published on {@link MEDIA_STATUS_CHANNEL}. */
export interface MediaStatusMessage {
  orgId: string;
  mediaId: string;
  status: 'ready' | 'failed';
}

/**
 * Pub/sub channel for accepted-heartbeat now-playing pushes (Performance Plan
 * 4.1, API side). The HTTP heartbeat endpoint (PlayerApiController) PUBLISHES
 * here; the dashboard gateway SUBSCRIBES and forwards to the org's
 * `/dashboard` room as a `screen:now-playing` event — the same Redis hop as
 * {@link MEDIA_STATUS_CHANNEL}, because PlayerApiModule must not inject the
 * (unexported) DashboardGateway. The WS heartbeat path skips the hop: the
 * screens gateway already holds the dashboard gateway and emits directly.
 */
export const SCREEN_NOW_PLAYING_CHANNEL = 'vewport:screen-now-playing';

/**
 * Wire shape of the `screen:now-playing` /dashboard event, emitted to
 * `orgStatusRoom(orgId)` on EVERY accepted heartbeat (WS and HTTP paths).
 * Contract-frozen — the web listener is built against exactly this shape
 * (mirrors the local contract-frozen event interfaces in screens.gateway.ts).
 * Built purely from what the beat + presence already hold: no content
 * resolution, no extra DB reads — which is why `durationSeconds` is null
 * today (the heartbeat sample carries no duration).
 */
export interface ScreenNowPlayingEvent {
  screenId: string;
  playhead: {
    itemId: string;
    positionSeconds: number;
    durationSeconds: number | null;
  } | null;
  /**
   * True when the playhead itemId differs from the previous presence beat's
   * itemId (a first beat counts as changed when an itemId is present) — the
   * web's cue to refetch the resolved now-playing snapshot.
   */
  itemChanged: boolean;
  /** ISO server receipt time of the beat. */
  at: string;
}

/** Payload published on {@link SCREEN_NOW_PLAYING_CHANNEL}. */
export interface ScreenNowPlayingMessage {
  orgId: string;
  event: ScreenNowPlayingEvent;
}

/**
 * Pub/sub channel for emergency-alert lifecycle flips (broadcast / clear /
 * expire). AlertsService PUBLISHES after each mutation; the dashboard gateway
 * SUBSCRIBES and forwards to the org's `/dashboard` room as an
 * `alerts:changed` event so the web can refetch instead of polling. A Redis
 * hop for the same reason as {@link MEDIA_STATUS_CHANNEL}: AlertsModule's
 * dependency on ScreensModule is deliberately one-way through ScreensService,
 * and the DashboardGateway is not exported.
 */
export const ALERTS_CHANGED_CHANNEL = 'vewport:alerts-changed';

/**
 * Payload published on {@link ALERTS_CHANGED_CHANNEL} — also the exact
 * `alerts:changed` wire payload (contract-frozen, web listener parity).
 */
export interface AlertsChangedMessage {
  orgId: string;
}

/**
 * Pub/sub channel that carries "this session is dead, drop its socket" from the
 * auth layer to every replica's dashboard gateway.
 *
 * A Redis hop rather than a direct `DashboardGateway` injection, for the same
 * reason as {@link MEDIA_STATUS_CHANNEL}: the gateway lives in ScreensModule,
 * which already `forwardRef`-imports AuthModule, so AuthModule → ScreensModule
 * would close a cycle and drag the whole screens graph (Bull queues, media,
 * playlists, kiosk) into every module that imports auth.
 *
 * It is also what makes eviction correct under `replicas > 1`: a revoke handled
 * by node A must drop a socket held by node B, and only the node owning the
 * socket handle can close it. Every node subscribes and kicks its OWN sockets —
 * the same "broadcast reaches all nodes, each closes what it holds" shape as
 * `ScreensGateway.kickPlayerSocket`.
 */
export const SESSION_REVOCATION_CHANNEL = 'vewport:session-revoked';

/**
 * Payload published on {@link SESSION_REVOCATION_CHANNEL}. Carries only row
 * ids — never a token, a token hash, or the revocation's user-facing reason.
 *
 * The two optional fields are mutually exclusive selectors over the user's
 * live sockets; setting neither means "every session this user has":
 *
 *   - `sessionId`       → drop ONLY the socket whose `sid` claim matches
 *                         (revoke one device).
 *   - `exceptSessionId` → drop every socket EXCEPT the one whose `sid` matches
 *                         (revoke my other devices). A socket that cannot prove
 *                         which session it belongs to is dropped, not spared.
 */
export interface SessionRevocationMessage {
  userId: string;
  sessionId?: string;
  exceptSessionId?: string;
  /** Server-side audit label ('revoke-session', 'password-reset', …). Never sent to a client. */
  reason: string;
}
