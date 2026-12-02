import {
  forwardRef,
  Inject,
  Logger,
  OnModuleDestroy,
  Optional,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, type QueryDeepPartialEntity } from 'typeorm';
import type { Namespace, Server, Socket } from 'socket.io';
import { isUUID } from 'class-validator';
import * as jwt from 'jsonwebtoken';
import type { Redis } from 'ioredis';
import {
  OrgRole,
  ScreenStatus,
  WebhookEventType,
} from '@vewport/shared-types';
import { EDITOR_ENTITY_UPDATED_EVENT } from '@vewport/shared-types';
import { VIDEOWALL_TICK_EVENT } from '@vewport/shared-types';
import { SCREEN_SLUG_AUTH_FIELD, SCREEN_SLUG_HEADER } from '@vewport/shared-types';
import { KIOSK_ACTIVITY_EVENT, KIOSK_EVENT } from '@vewport/shared-types';
import { TILE_STATUS_EVENT } from '@vewport/shared-types';
import type {
  EditorEntityActor,
  EditorEntityUpdate,
  JWTPayload,
  KioskActivityEvent,
  KioskEventAck,
  ScreenCommandPayload,
  ScreenContentPayload,
  ScreenInputAction,
  ScreenInputEnvelope,
  ScreenInputEvent,
  ScreenMetadata,
  TileStatusEvent,
  VideoWallTick,
} from '@vewport/shared-types';
import { buildCorsOriginValidator } from '../../../common/cors.helper';
import { VideoWallWakeSignalService } from '../../../common/signals/video-wall-wake-signal.service';
import { WidgetPluginsChangedSignalService } from '../../../common/signals/widget-plugins-changed-signal.service';
import { PlayerConfigEtagCacheService } from '../services/player-config-etag-cache.service';
import { hashToken } from '../../../common/tokens/screen-token.util';
import {
  HEARTBEAT_TRAIL_SAMPLING_FACTOR,
  type EnvConfig,
} from '../../../config/app.config';
import { OrganizationsService } from '../../organizations/organizations.service';
import { UsersService, type UserAuthState } from '../../users/users.service';
import {
  REDIS_CLIENT,
  SESSION_REVOCATION_CHANNEL,
  type SessionRevocationMessage,
} from '../../../redis/redis.constants';
import { WebhookDeliveryService } from '../../webhooks/webhook-delivery.service';
import { PlayerPayloadSigner } from '../../media/services/player-payload-signer.service';
import { Screen } from '../entities/screen.entity';
import { Playlist } from '../../playlists/entities/playlist.entity';
import { ScreenHeartbeat } from '../entities/screen-heartbeat.entity';
import { VideoWallTile } from '../../video-walls/entities/video-wall-tile.entity';
import {
  PreviewSessionService,
  SessionAlreadyActiveError,
} from '../services/preview-session.service';
import { DashboardGateway } from './dashboard.gateway';
import {
  HEARTBEAT_DB_WRITE_EVERY_N_BEATS,
  ScreenPresenceService,
  toNowPlayingEventPlayhead,
} from './screen-presence.service';
import {
  designerRoom,
  orgStatusRoom,
  screenRoom,
  videoWallRoom,
} from './screen-room.util';
import { ScreenTokenWsGuard } from './screen-token-ws.guard';
import { KioskService } from '../../kiosk/kiosk.service';

interface HeartbeatEvent {
  status?: ScreenStatus;
  deviceInfo?: ScreenMetadata;
}

/**
 * Phase 3.3 (docs/PERFORMANCE_PLAN.md) — heartbeat fan-out decimation. Ceiling
 * on how long the dashboard may go without a keepalive `screen:status` /
 * `tile:status` broadcast for a healthy, unchanged device. 2 minutes sits
 * inside every dashboard staleness gate (live-snapshot stale at 5min; the
 * "last seen" labels tolerate coarse updates); status TRANSITIONS always
 * broadcast immediately and are never subject to this. The per-beat keepalive
 * modulus is derived from this bound and the configured cadence in the
 * constructor, so a raised cadence (≤60s hard cap) still keeps keepalives
 * within the 2-minute ceiling.
 */
const STATUS_KEEPALIVE_MAX_MS = 120_000;

/**
 * Per-SOCKET heartbeat fan-out state (Phase 3.3). Stored on
 * `client.data['heartbeatFanout']` — per-instance is CORRECT here: a socket
 * lives on exactly one replica, and both the broadcast dedupe and the trail
 * sampling are per-connection concerns. A reconnect resets the state, which
 * safely over-emits/over-inserts one beat rather than ever suppressing a
 * transition. Statuses are compared as strings so the same shape serves the
 * screen path (ScreenStatus) and the tile path ('online').
 */
interface HeartbeatFanoutState {
  /** Beats received on this socket (first beat = 1). */
  beats: number;
  /** Status carried by the last dual-namespace status broadcast, or null. */
  lastBroadcastStatus: string | null;
  /** Status recorded by the last `screen_heartbeats` INSERT (screens only). */
  lastTrailStatus: string | null;
  /**
   * Status carried by the last targeted `screens` UPDATE (Phase 3.3
   * remainder — K-decimated DB writes, screens only). A transition against
   * this always writes immediately; unchanged-status beats write on the
   * K-cadence only. Seeded ONLINE by the connect handler (which just
   * persisted that status); null (unseeded socket) safely reads as a
   * transition, over-writing once rather than ever delaying a write.
   */
  lastDbStatus: string | null;
}

interface StatusUpdateEvent {
  screenId: string;
  status: ScreenStatus;
  lastSeenAt: string | null;
}

/**
 * Dashboard-namespace event (`screen:content`) telling the web app that a
 * screen's playlist binding changed — assigned, renamed, or unassigned —
 * so the screens list / detail / By-playlist filter stay live without a
 * refetch. Distinct from the player-facing `content:updated` (which carries
 * the resolved playback payload): the dashboard only needs the new binding
 * identity (id + display name). The web store patches the matching screen by
 * `screenId`. Shape is contract-frozen so the web listener matches exactly.
 */
interface ScreenContentUpdate {
  screenId: string;
  currentPlaylistId: string | null;
  currentPlaylistName: string | null;
}

/**
 * Connection role on the `/screens` namespace.
 *  - 'player' — authenticated by an opaque screen token (the device).
 *  - 'tile' — authenticated by an opaque video-wall TILE token (a wall-native
 *    panel device). Reuses the EXACT player handshake (`auth.token` +
 *    `auth.screenSlug`); the token resolves to a `video_wall_tiles` row instead
 *    of a `screens` row.
 *  - 'designer' — authenticated by a JWT + X-Org-Id header (the human
 *    operator initiating a live preview from the designer).
 */
type SocketRole = 'player' | 'tile' | 'designer';

interface DesignerSocketData {
  role: 'designer';
  userId: string;
  orgId: string;
  orgRole: OrgRole;
  /**
   * The `tokenVersion` claim this designer socket handshook with, normalised to
   * 0 when absent (same treatment as `JwtStrategy.validate` and the dashboard
   * gate). Retained so the periodic revocation sweep can re-compare it against
   * the live user row WITHOUT re-parsing (or retaining) the raw token — the
   * token itself is never stored on the socket.
   */
  tokenVersion: number;
  /**
   * The `sid` (refresh-token row id) claim, when present. Lets a PER-SESSION
   * revoke over {@link SESSION_REVOCATION_CHANNEL} target exactly this designer
   * socket ("sign out this / other devices") — those revokes do NOT bump
   * `tokenVersion`, so the sweep cannot see them and `sid` is the only handle
   * that can. Absent for a token minted before the claim existed: such a socket
   * cannot prove its session, so an `exceptSessionId` (spare-one) eviction drops
   * it rather than sparing it.
   */
  sessionId?: string;
}

interface PlayerSocketData {
  role: 'player';
  screen: Screen;
}

/**
 * Socket data for an authenticated video-wall tile. Structurally parallel to
 * {@link PlayerSocketData} but carries a `VideoWallTile` row (its own identity,
 * slug, and pairing columns) rather than a `Screen`. A tile joins ONLY its
 * wall's room for clock-sync + wall-wide content; there is no per-tile preview,
 * kiosk, or presence-service state.
 */
interface TilePlayerSocketData {
  role: 'tile';
  tile: VideoWallTile;
}

interface PreviewOfferPayload {
  screenId: string;
  sdp: string;
}

interface PreviewAnswerPayload {
  screenId: string;
  sdp: string;
}

/**
 * Server-side mirror of the browser `RTCIceCandidateInit` shape. The api
 * never constructs an `RTCIceCandidate` — it only validates and forwards
 * the JSON, so we describe just the fields the WebRTC peers exchange.
 * Marking every member optional matches the lib.dom.d.ts definition.
 */
interface RtcIceCandidateInit {
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

interface PreviewIcePayload {
  screenId: string;
  candidate: RtcIceCandidateInit;
}

interface PreviewEndPayload {
  screenId: string;
}

type PreviewErrorCode =
  | 'PREVIEW_FORBIDDEN'
  | 'SCREEN_NOT_FOUND'
  | 'SCREEN_OFFLINE'
  | 'PREVIEW_BUSY'
  | 'PREVIEW_NO_SESSION'
  | 'PREVIEW_INVALID_PAYLOAD';

interface PreviewBusyDesigner {
  userId: string;
  name: string;
}

interface PreviewErrorPayload {
  code: PreviewErrorCode;
  message: string;
  /**
   * Session 7.2 Track C — only set when `code === 'PREVIEW_BUSY'`. Carries
   * the identity of the designer currently holding the screen so the
   * rejecting designer can render "Already live by: <name>" rather than
   * the generic "screen busy" hint.
   */
  busyDesigner?: PreviewBusyDesigner;
}

// Decorator-time evaluation: `@WebSocketGateway` runs at class-definition
// time, before NestJS bootstraps `ConfigService`. Read `CORS_ORIGINS`
// directly from `process.env` so the allowlist is identical across REST
// and the WS gateways. (See cors.helper.ts for the input shapes accepted.)
const screensCorsOriginValidator = buildCorsOriginValidator(
  process.env['CORS_ORIGINS'],
);

@WebSocketGateway({
  namespace: '/screens',
  cors: {
    origin: screensCorsOriginValidator,
    credentials: true,
  },
})
export class ScreensGateway
  implements
    OnGatewayInit,
    OnGatewayConnection,
    OnGatewayDisconnect,
    OnModuleDestroy
{
  private readonly logger = new Logger(ScreensGateway.name);
  private readonly jwtSecret: string;
  private readonly maxTokenAgeMs: number;
  /**
   * Master kiosk kill-switch (`KIOSK_ENABLED`, default off — kiosk is PARKED
   * for launch per ADR 160). Snapshotted at construction like `jwtSecret`;
   * when off, `kiosk:event` is acked exactly like an unbound KioskService.
   */
  private readonly kioskEnabled: boolean;

  /**
   * Phase 3.3 — every Nth beat of an UNCHANGED status still broadcasts, as a
   * keepalive for the dashboard "last seen" labels. Derived in the
   * constructor from `PLAYER_HEARTBEAT_INTERVAL_SECONDS` so N × cadence ≤
   * {@link STATUS_KEEPALIVE_MAX_MS} (N = 4 at the 30s default, 2 at the 60s
   * cap). Transitions bypass it and broadcast immediately.
   */
  private readonly statusKeepaliveEveryNBeats: number;

  /**
   * In-process replay-suspect tracker (launch-audit finding). Keyed by the
   * SHA-256 token hash (NOT the raw token — never hold raw tokens in
   * memory). Each entry is a sliding 1h window of (ip, ts) tuples; once
   * the distinct-IP count crosses `REPLAY_DISTINCT_IP_THRESHOLD`, we log
   * once and pin a quiet flag so the warn doesn't fan out per-reconnect.
   *
   * Memory bound: per-screen entries are pruned every check, and the
   * outer map evicts entries whose window is empty. The structure is
   * intentionally NOT Redis-backed for v1 — false-positive surface on
   * mobile NATs is high and we don't want a single replay-suspect signal
   * propagating across api replicas (operator review only).
   */
  private readonly replayTracker = new Map<
    string,
    { hits: Array<{ ip: string; ts: number }>; warned: boolean }
  >();
  private static readonly REPLAY_WINDOW_MS = 60 * 60 * 1000;
  private static readonly REPLAY_DISTINCT_IP_THRESHOLD = 5;
  /**
   * How often the background sweep walks {@link replayTracker} to evict
   * entries whose sliding window has fully drained. Without it the map only
   * shrinks lazily on reconnect (per the entry-level prune in
   * {@link recordTokenUseAndCheckReplay}), so a screen that connects once and
   * never reconnects would leave a stale entry pinned for the life of the
   * 24/7 process. 15min is well under the 1h window, so entries can never
   * outlive their relevance by more than one sweep interval.
   */
  private static readonly REPLAY_SWEEP_INTERVAL_MS = 15 * 60 * 1000;

  /**
   * Handle for the periodic {@link replayTracker} eviction sweep. Started in
   * {@link afterInit}, cleared in {@link onModuleDestroy}. `.unref()`'d so it
   * never holds the event loop open on shutdown.
   */
  private replaySweepTimer: NodeJS.Timeout | null = null;

  /**
   * How often live DESIGNER sockets on `/screens` are re-checked against the
   * user table, and how many CONSECUTIVE failed sweeps are tolerated before the
   * gateway fails closed. Mirrors {@link DashboardGateway} exactly — a designer
   * socket authenticates ONCE at handshake and then lives for hours, so without
   * this sweep a ban / deletion / password-reset bump only takes effect on the
   * socket's next reconnect. 60s bounds the post-revocation exposure; a check
   * that stays unavailable for 3 ticks is no longer "momentary" and we fail
   * closed. Device (player / tile) sockets are excluded structurally — the
   * sweep iterates {@link designerSockets} only, which never holds a device.
   */
  private static readonly REVOCATION_SWEEP_INTERVAL_MS = 60 * 1000;
  private static readonly MAX_CONSECUTIVE_REVOCATION_SWEEP_FAILURES = 3;

  /** Handle for the designer revocation sweep; cleared in onModuleDestroy. */
  private revocationSweepTimer: NodeJS.Timeout | null = null;

  /** Consecutive {@link sweepRevokedDesigners} failures; reset on any success. */
  private consecutiveRevocationSweepFailures = 0;

  /**
   * Dedicated subscriber connection for {@link SESSION_REVOCATION_CHANNEL}
   * (ioredis cannot mix SUBSCRIBE with regular commands). Installed in
   * {@link afterInit} only when a Redis client is present; a per-session revoke
   * handled on ANY replica evicts the matching designer sockets held here.
   */
  private revocationSubscriber: Redis | null = null;

  /**
   * Map<userId, Set<Socket>> — designer sockets connected to THIS replica's
   * `/screens` namespace. Used only for local bookkeeping: disconnect cleanup
   * (`handleDesignerDisconnect`) and counting a user's remaining tabs on this
   * node. Outbound `preview:*-from-server` delivery does NOT iterate this map
   * — it broadcasts to `designerRoom(userId)` so the socket.io Redis adapter
   * fans the event out across ALL replicas (multi-replica safe). A single
   * user may have multiple tabs open; they all join the same room.
   */
  private readonly designerSockets = new Map<string, Set<Socket>>();

  /**
   * Map<screenId, Socket> — player sockets connected to THIS replica, indexed
   * for O(1) local disconnect bookkeeping. A screen can only have one active
   * websocket at a time (the previous one is disconnected on conflict), so
   * this is a simple map rather than a set. Outbound delivery (preview
   * signaling, pairing-revoke) does NOT read this map for emitting — it
   * broadcasts to `screenRoom(screenId)` so the Redis adapter reaches the
   * player even when it is connected to a DIFFERENT replica. The map is still
   * consulted for the local `disconnect(true)` side-effect in
   * `kickPlayerSocket` (only the owning node holds the live socket handle).
   */
  private readonly playerSockets = new Map<string, Socket>();

  @WebSocketServer()
  server!: Server;

  private rootServer!: Server;
  private unsubscribeFromSessions: (() => void) | null = null;
  private unsubscribeFromWidgetPlugins: (() => void) | null = null;
  private widgetPluginRefreshGeneration = 0;

  constructor(
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
    @InjectRepository(ScreenHeartbeat)
    private readonly heartbeatRepo: Repository<ScreenHeartbeat>,
    private readonly presence: ScreenPresenceService,
    private readonly previewSessions: PreviewSessionService,
    @Inject(forwardRef(() => OrganizationsService))
    private readonly organizations: OrganizationsService,
    @Inject(forwardRef(() => UsersService))
    private readonly users: UsersService,
    private readonly dashboardGateway: DashboardGateway,
    config: ConfigService<EnvConfig, true>,
    /**
     * Outbound-webhook fan-out. `@Optional()` so the gateway still
     * constructs where `WebhooksModule` is absent (tests / cut-down
     * deployments); when unbound, the online transition is broadcast
     * on the WebSocket as usual but not delivered as a webhook.
     */
    @Optional()
    private readonly webhooks: WebhookDeliveryService | undefined = undefined,
    /**
     * Signs persisted bucket URLs inside content payloads pushed over
     * the socket. `@Optional()` for the same reason as `webhooks`:
     * test rigs construct the gateway without MediaModule wired up,
     * and a missing signer must not break unrelated paths. When
     * absent, payloads are emitted with their persisted URLs (which
     * works against the legacy public-bucket setup; once the bucket
     * is private and the signer is absent, the player will 403 on
     * image loads — that's a config error, not a code bug).
     */
    @Optional()
    private readonly payloadSigner: PlayerPayloadSigner | undefined = undefined,
    /**
     * Interactive-kiosk layer — routes the inbound `kiosk:event` message into
     * the order/queue domain. `@Optional()` + forwardRef so the gateway still
     * constructs where KioskModule is absent (test rigs / cut-down deployments);
     * when unbound, `kiosk:event` is acked as "kiosk layer not available".
     */
    @Optional()
    @Inject(forwardRef(() => KioskService))
    private readonly kiosk: KioskService | undefined = undefined,
    /**
     * Video-wall TILE row repository. Used by the tile branch of
     * {@link authenticatePlayer} (and the tile connect / heartbeat /
     * disconnect handlers) to resolve a tile token, mark it online/offline, and
     * touch `last_seen_at`. A first-class required injection since the P7
     * cutover — tile auth is a first-class path; wired via
     * `TypeOrmModule.forFeature([VideoWallTile])` in ScreensModule.
     */
    @InjectRepository(VideoWallTile)
    private readonly tileRepo: Repository<VideoWallTile>,
    /**
     * Redis client backing the per-session revocation subscription
     * ({@link SESSION_REVOCATION_CHANNEL}). `@Optional()` ONLY for unit-test
     * ergonomics — RedisModule is `@Global`, so this ALWAYS resolves in a real
     * app and the subscription is always installed. When absent (a cut-down
     * test rig), the per-session eviction subscription is simply not wired and
     * the periodic revocation sweep (which needs only {@link UsersService})
     * still runs.
     */
    @Optional()
    @Inject(REDIS_CLIENT)
    private readonly redis: Redis | undefined = undefined,
    /**
     * In-process wake signal for the dormant video-wall ticker: fired once
     * per tile-connect so the ticker resumes its 1s probing immediately
     * instead of waiting for its ~60s reconciliation. `@Optional()` ONLY for
     * unit-test rigs that construct the gateway positionally — in the real
     * app `SignalsModule` is imported by `ScreensModule`, so this always
     * resolves.
     */
    @Optional()
    private readonly videoWallWake: VideoWallWakeSignalService | undefined = undefined,
    /**
     * Perf 3.6 — per-screen config-ETag fast-path invalidation. The two
     * player-facing funnels (`emitContentUpdated`, `emitConfigUpdated`) drop
     * the screen's cached ETag entry BEFORE emitting, so a conditional
     * refetch triggered by the event can never be answered from a stale
     * fast-path entry. `@Optional()` ONLY for unit-test rigs that construct
     * the gateway positionally — always bound in a real app (provided by
     * ScreensModule). When absent, the emits behave exactly as before.
     */
    @Optional()
    @Inject(PlayerConfigEtagCacheService)
    private readonly configEtagCache: PlayerConfigEtagCacheService | undefined = undefined,
    @Optional()
    @Inject(WidgetPluginsChangedSignalService)
    private readonly widgetPluginChanges: WidgetPluginsChangedSignalService | undefined = undefined,
  ) {
    this.jwtSecret = config.get('JWT_SECRET', { infer: true });
    const maxAgeDays = config.get('MAX_TOKEN_AGE_DAYS', { infer: true });
    this.maxTokenAgeMs = maxAgeDays * 24 * 60 * 60 * 1000;
    this.kioskEnabled = config.get('KIOSK_ENABLED', { infer: true }) === true;
    // Phase 3.3 — size the keepalive modulus from the configured cadence so
    // an unchanged-status device still broadcasts within
    // STATUS_KEEPALIVE_MAX_MS. Guarded beyond `??` because cut-down test
    // rigs stub `config.get` loosely (undefined/false for every key); real
    // boots always resolve the schema-validated integer.
    const rawCadence: unknown = config.get('PLAYER_HEARTBEAT_INTERVAL_SECONDS', {
      infer: true,
    });
    const heartbeatCadenceSeconds =
      typeof rawCadence === 'number' &&
      Number.isFinite(rawCadence) &&
      rawCadence > 0
        ? rawCadence
        : 30;
    this.statusKeepaliveEveryNBeats = Math.max(
      1,
      Math.min(
        4,
        Math.floor(STATUS_KEEPALIVE_MAX_MS / (heartbeatCadenceSeconds * 1000)),
      ),
    );
  }

  // ---- Lifecycle ----

  afterInit(target: Server | Namespace): void {
    // NestJS hands us either the Namespace (when @WebSocketGateway specifies
    // `namespace`) or the root Server. In both cases we install middleware
    // that runs BEFORE the client's 'connect' event fires, so `client.data`
    // is guaranteed populated before any @SubscribeMessage handler (or its
    // guard) sees the socket. This fixes a race where the heartbeat
    // handler's guard checked `client.data` while an async `handleConnection`
    // was still awaiting a DB lookup.
    const namespace: Namespace =
      (target as Namespace).name !== undefined
        ? (target as Namespace)
        : (target as Server).of('/screens');

    // Resolve the root Server so emitStatus can fan events across namespaces
    // (Decision #55). When NestJS hands us a Namespace, its `.server` property
    // is the root engine.io Server; when it hands us the root Server directly,
    // we just use it verbatim.
    this.rootServer =
      (target as Namespace).name !== undefined
        ? (target as Namespace).server
        : (target as Server);

    namespace.use((socket, next) => {
      this.authenticateSocket(socket).then(
        () => next(),
        (err: unknown) => {
          const e = err instanceof Error ? err : new Error(String(err));
          // Every rejection from authenticateSocket is an AUTH failure (bad/
          // expired token, screen-slug mismatch, deleted screen, token policy).
          // Tag it so the player can tell a permanent auth rejection (stop
          // reconnecting + unpair) apart from a transient network drop (keep
          // retrying). socket.io serialises `err.data` into the client's
          // `connect_error`.
          (e as Error & { data?: { code: string } }).data = { code: 'unauthorized' };
          next(e);
        },
      );
    });
    this.logger.log('Screens namespace auth middleware installed');
    this.widgetPluginRefreshGeneration++;
    this.unsubscribeFromWidgetPlugins?.();
    this.unsubscribeFromWidgetPlugins = this.widgetPluginChanges?.subscribe(orgId => {
      void this.refreshWidgetPlugins(orgId).catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error('Widget catalogue player refresh failed', err.stack);
      });
    }) ?? null;

    // Listen for session-end events fired by PreviewSessionService (e.g. the
    // expiry sweeper). The gateway is the only component that knows how to
    // contact the connected sockets, so it owns the broadcast.
    this.unsubscribeFromSessions = this.previewSessions.onSessionEnded(
      (event) => {
        if (event.reason === 'expired') {
          this.broadcastPreviewEnd(event.screenId, event.designerUserId);
        }
      },
    );

    // Start the periodic replay-tracker eviction sweep. Idempotent — if
    // afterInit fires twice (it shouldn't), the prior timer is cleared
    // first so we never leak duplicate intervals.
    if (this.replaySweepTimer) {
      clearInterval(this.replaySweepTimer);
    }
    this.replaySweepTimer = setInterval(() => {
      this.sweepReplayTracker();
    }, ScreensGateway.REPLAY_SWEEP_INTERVAL_MS);
    // Don't let the sweep keep the process alive during graceful shutdown.
    this.replaySweepTimer.unref();

    // Periodic DESIGNER-socket revocation sweep. A designer socket authenticates
    // ONCE at handshake and then lives for hours, so it must not outlive a LATER
    // ban / deletion / tokenVersion bump. Idempotent — clear any prior handle so
    // a double afterInit can never leak two timers.
    if (this.revocationSweepTimer) {
      clearInterval(this.revocationSweepTimer);
    }
    this.revocationSweepTimer = setInterval(() => {
      // The sweep swallows its own failures; this catch only guards against an
      // unforeseen throw killing the interval (leaving sockets unchecked).
      void this.sweepRevokedDesigners().catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'Designer revocation sweep threw unexpectedly: ' + err.message,
          err.stack,
        );
      });
    }, ScreensGateway.REVOCATION_SWEEP_INTERVAL_MS);
    this.revocationSweepTimer.unref();

    // Per-session revocation eviction. A revoke handled on ANY replica (sign out
    // this / other devices, or an account-wide revoke) must drop the matching
    // designer sockets held HERE — only the owning node can close them, so every
    // node subscribes and kicks its own. `@Global` RedisModule means `redis` is
    // always present in a real app; guarded for cut-down test rigs.
    if (this.redis) {
      this.revocationSubscriber = this.redis.duplicate();
      this.revocationSubscriber.on('error', (err: Error) => {
        this.logger.warn(
          'designer session-revocation subscriber error: ' + err.message,
        );
      });
      this.revocationSubscriber
        .subscribe(SESSION_REVOCATION_CHANNEL)
        .catch((error: unknown) => {
          const err = error instanceof Error ? error : new Error(String(error));
          this.logger.error(
            'designer subscriber subscribe failed: ' + err.message,
            err.stack,
          );
        });
      this.revocationSubscriber.on('message', (channel: string, raw: string) => {
        if (channel !== SESSION_REVOCATION_CHANNEL) return;
        try {
          const message = JSON.parse(raw) as SessionRevocationMessage;
          if (!message.userId || typeof message.userId !== 'string') return;
          this.evictRevokedDesignerSessions(message);
        } catch {
          this.logger.warn(
            'Dropping malformed designer session-revocation message',
          );
        }
      });
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.widgetPluginRefreshGeneration++;
    this.unsubscribeFromWidgetPlugins?.();
    this.unsubscribeFromWidgetPlugins = null;
    if (this.replaySweepTimer) {
      clearInterval(this.replaySweepTimer);
      this.replaySweepTimer = null;
    }
    if (this.revocationSweepTimer) {
      clearInterval(this.revocationSweepTimer);
      this.revocationSweepTimer = null;
    }
    if (this.unsubscribeFromSessions) {
      this.unsubscribeFromSessions();
      this.unsubscribeFromSessions = null;
    }
    if (this.revocationSubscriber) {
      try {
        await this.revocationSubscriber.quit();
      } catch {
        // Shutdown path — nothing useful to do with a quit failure.
      }
      this.revocationSubscriber = null;
    }
  }

  /**
   * Evict {@link replayTracker} entries whose sliding window has fully
   * drained. Mirrors the in-window prune in
   * {@link recordTokenUseAndCheckReplay} but runs proactively so a token
   * seen once (then never again) doesn't pin a stale entry for the life of
   * the process. Visible for testing.
   */
  private sweepReplayTracker(): void {
    const cutoff = Date.now() - ScreensGateway.REPLAY_WINDOW_MS;
    let evicted = 0;
    for (const [tokenHash, entry] of this.replayTracker) {
      entry.hits = entry.hits.filter((h) => h.ts >= cutoff);
      if (entry.hits.length === 0) {
        this.replayTracker.delete(tokenHash);
        evicted += 1;
      } else if (
        new Set(entry.hits.map((h) => h.ip)).size <
        ScreensGateway.REPLAY_DISTINCT_IP_THRESHOLD
      ) {
        // Window thinned back below the alert threshold — allow a future
        // burst to warn again (matches the in-window reset semantics).
        entry.warned = false;
      }
    }
    if (evicted > 0) {
      this.logger.debug(
        'replay-tracker sweep evicted ' +
          String(evicted) +
          ' stale entries (' +
          String(this.replayTracker.size) +
          ' remain)',
      );
    }
  }

  /**
   * Re-check every DESIGNER socket local to this replica against the user table
   * and drop the ones whose account has since been deleted, disabled, or had its
   * `tokenVersion` bumped. The device (player / tile) sockets are structurally
   * out of reach: this iterates {@link designerSockets} only — a map that never
   * holds a device — so a deleted user can never take live displays down.
   *
   * Cheap by construction: sockets are already grouped by `userId` and the user
   * rows are fetched in ONE batched query, so cost scales with distinct
   * connected USERS, not sockets. Each socket is compared against its OWN
   * `tokenVersion` claim (two tabs may hold tokens from different generations).
   *
   * Failure policy mirrors {@link DashboardGateway.sweepRevokedSockets}: a
   * failed query skips the tick, and only 3 consecutive failures escalate to
   * dropping everything; a SUCCESSFUL result that omits a user is unambiguous —
   * that row is gone — and fails closed immediately. A snapshot of the live
   * socket sets is taken up front so a disconnect-triggered mutation of
   * {@link designerSockets} cannot corrupt the iteration. Visible for testing.
   */
  private async sweepRevokedDesigners(): Promise<void> {
    // Snapshot to plain arrays first: disconnect(true) may synchronously mutate
    // designerSockets via handleDesignerDisconnect, so we must not iterate the
    // live map/sets while dropping.
    const socketsByUser = new Map<string, Socket[]>();
    for (const [userId, set] of this.designerSockets) {
      const arr = Array.from(set);
      if (arr.length > 0) {
        socketsByUser.set(userId, arr);
      }
    }

    if (socketsByUser.size === 0) {
      this.consecutiveRevocationSweepFailures = 0;
      return;
    }

    let states: Map<string, UserAuthState>;
    try {
      states = await this.users.findAuthStateByIds(
        Array.from(socketsByUser.keys()),
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.consecutiveRevocationSweepFailures += 1;
      this.logger.error(
        'Designer revocation sweep failed (' +
          String(this.consecutiveRevocationSweepFailures) +
          '/' +
          String(ScreensGateway.MAX_CONSECUTIVE_REVOCATION_SWEEP_FAILURES) +
          ' consecutive): ' +
          err.message,
        err.stack,
      );
      if (
        this.consecutiveRevocationSweepFailures >=
        ScreensGateway.MAX_CONSECUTIVE_REVOCATION_SWEEP_FAILURES
      ) {
        this.logger.error(
          'Designer revocation check unavailable for ' +
            String(this.consecutiveRevocationSweepFailures) +
            ' consecutive sweeps — failing closed and dropping all live ' +
            'designer sockets',
        );
        for (const sockets of socketsByUser.values()) {
          for (const socket of sockets) {
            this.disconnectRevokedDesigner(socket, 'user-not-found', null);
          }
        }
        this.consecutiveRevocationSweepFailures = 0;
      }
      return;
    }

    this.consecutiveRevocationSweepFailures = 0;

    let dropped = 0;
    for (const [userId, sockets] of socketsByUser) {
      const state = states.get(userId);
      for (const socket of sockets) {
        const data = socket.data['designer'] as DesignerSocketData | undefined;
        if (!data) {
          // A designer socket with no auth data should be impossible. If it
          // happens we cannot check it, so fail closed rather than leave it.
          this.disconnectRevokedDesigner(socket, 'user-not-found', null);
          dropped += 1;
          continue;
        }
        const reason = revocationReason(state, data.tokenVersion);
        if (reason) {
          this.disconnectRevokedDesigner(socket, reason, userId);
          dropped += 1;
        }
      }
    }

    if (dropped > 0) {
      this.logger.log(
        'Designer revocation sweep disconnected ' +
          String(dropped) +
          ' socket(s) across ' +
          String(socketsByUser.size) +
          ' checked user(s)',
      );
    }
  }

  /**
   * Drop the live DESIGNER socket(s) a per-session revoke just invalidated.
   * Runs on EVERY replica (each closes only the sockets it holds). Selector
   * semantics mirror {@link SessionRevocationMessage} and
   * {@link DashboardGateway.evictRevokedSessions}:
   *   - `sessionId`       → drop only the socket whose `sid` matches.
   *   - `exceptSessionId` → drop every socket EXCEPT the one whose `sid` matches;
   *                         a socket that cannot prove its session is dropped.
   *   - neither           → drop every socket this user holds.
   * Snapshots the user's set before iterating so the disconnect-driven mutation
   * of {@link designerSockets} is safe.
   */
  private evictRevokedDesignerSessions(
    message: SessionRevocationMessage,
  ): void {
    const set = this.designerSockets.get(message.userId);
    if (!set) return;

    let dropped = 0;
    for (const socket of Array.from(set)) {
      const data = socket.data['designer'] as DesignerSocketData | undefined;
      if (!data || data.userId !== message.userId) continue;

      let hit: boolean;
      if (message.sessionId !== undefined) {
        hit = data.sessionId === message.sessionId;
      } else if (message.exceptSessionId !== undefined) {
        // Spare only a socket that can PROVE it is the exempt session; an
        // unidentifiable socket (no sid) is dropped — it may be the target.
        hit = data.sessionId !== message.exceptSessionId;
      } else {
        hit = true;
      }
      if (hit) {
        this.disconnectRevokedDesigner(socket, 'session-revoked', data.userId);
        dropped += 1;
      }
    }

    if (dropped > 0) {
      this.logger.log(
        'Session-revocation (' +
          message.reason +
          ') disconnected ' +
          String(dropped) +
          ' designer socket(s) for user ' +
          message.userId,
      );
    }
  }

  /**
   * Notify then forcibly drop a designer socket whose session is no longer
   * valid. The client is told ONLY that its session was revoked (a fixed
   * string) — the specific {@link RevocationReason} goes to the server log,
   * never the wire, so the event can never become an account-state oracle.
   */
  private disconnectRevokedDesigner(
    socket: Socket,
    reason: RevocationReason,
    userId: string | null,
  ): void {
    try {
      socket.emit(SESSION_REVOKED_EVENT, { reason: 'session-revoked' });
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      // A failed notify must never prevent the disconnect — dropping the socket
      // is the security-relevant half.
      this.logger.warn(
        'Failed to notify designer socket ' +
          socket.id +
          ' of revocation: ' +
          err.message,
      );
    }
    this.logger.warn(
      'Designer socket ' +
        socket.id +
        ' disconnected by revocation (reason=' +
        reason +
        ', user=' +
        (userId ?? 'unknown') +
        ')',
    );
    socket.disconnect(true);
  }

  /**
   * Dual-auth middleware. A connecting client identifies itself as either:
   *   - A player by presenting an opaque screen token (Bearer or `auth.token`).
   *   - A designer by presenting a JWT in `auth.token` AND an org id in
   *     `auth.orgId` / `X-Org-Id` header. Designers use a separate auth field
   *     (`auth.role === 'designer'`) to disambiguate from screen tokens that
   *     might collide on length / format.
   *
   * Order: if the client sets `auth.role === 'designer'` we go straight to
   * JWT auth. Otherwise we try screen-token auth first (preserves existing
   * device behaviour) and fall back to JWT only if explicitly requested.
   */
  private async authenticateSocket(client: Socket): Promise<void> {
    const declaredRole = readDeclaredRole(client);
    if (declaredRole === 'designer') {
      await this.authenticateDesigner(client);
      return;
    }
    await this.authenticatePlayer(client);
  }

  private async authenticatePlayer(client: Socket): Promise<void> {
    const rawToken = extractBearer(client);
    if (!rawToken) {
      this.logger.warn(
        'WS connection rejected (no token) from ' + describeClient(client),
      );
      throw new Error('Unauthorized');
    }

    const tokenHash = hashToken(rawToken);
    let screen: Screen | null;
    try {
      screen = await this.screenRepo.findOne({
        where: { tokenHash },
      });
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'WS handshake DB error for ' + describeClient(client) + ': ' + err.message,
        err.stack,
      );
      throw new Error('Unauthorized');
    }

    if (!screen) {
      // No SCREEN matched this token. Before rejecting, try the video-wall
      // TILE path — a wall-native panel reuses the EXACT player handshake but
      // its token resolves to a `video_wall_tiles` row.
      //
      // CRITICAL isolation: this is reached ONLY when the screen lookup already
      // returned null, so a valid SCREEN token can never enter here. The whole
      // tile attempt is wrapped so any error inside it can never leak back into
      // or corrupt the screen auth flow — on tile-branch failure we throw the
      // same Unauthorized the screen path would have thrown.
      if (await this.tryAuthenticateTile(client, rawToken, tokenHash)) {
        return;
      }
      this.logger.warn(
        'WS connection rejected (invalid token) from ' + describeClient(client),
      );
      throw new Error('Unauthorized');
    }

    // Screen-URL binding (pairing-licensing fix) — the realtime channel
    // mirrors the HTTP ScreenTokenGuard. The player passes the screen slug
    // its kiosk URL is rendering via `auth.screenSlug`; the token must belong
    // to THAT screen. Header/field absent (legacy bundle) → allow + log, so a
    // rolling deploy never drops a correctly-paired live device.
    const claimedSlug = extractScreenSlug(client);
    if (claimedSlug && claimedSlug !== screen.slug) {
      this.logger.warn(
        'WS connection rejected (screen URL/token mismatch) token screen_id=' +
          screen.id +
          ' slug=' +
          screen.slug +
          ' claimed slug=' +
          claimedSlug +
          ' from ' +
          describeClient(client),
      );
      throw new Error('Unauthorized');
    }
    if (!claimedSlug) {
      this.logger.warn(
        'Player WS auth without screenSlug for screen ' +
          screen.id +
          ' — legacy player bundle; URL binding not enforced for this socket',
      );
    }

    // Launch-audit replay protection — reject tokens older than the
    // configured policy window. Tokens with a NULL `tokenIssuedAt` are
    // treated as "not issued" (post-rotation pre-pair state) and rejected
    // — every paired screen has been backfilled to the deploy date by the
    // 1715840000000 migration, so the only way to hit NULL here is for a
    // screen that was never paired (no tokenHash either, so we'd already
    // have bailed above). Belt-and-suspenders.
    const issuedAt = screen.tokenIssuedAt;
    if (!issuedAt) {
      this.logger.warn(
        'WS connection rejected (token has no issued_at) for screen ' +
          screen.id +
          ' from ' +
          describeClient(client),
      );
      throw new Error('Token policy violation (1008)');
    }
    const ageMs = Date.now() - new Date(issuedAt).getTime();
    if (ageMs > this.maxTokenAgeMs) {
      const ageDays = Math.floor(ageMs / (24 * 60 * 60 * 1000));
      this.logger.warn(
        'WS connection rejected (token expired) screen_id=' +
          screen.id +
          ' age_days=' +
          String(ageDays) +
          ' max_days=' +
          String(this.maxTokenAgeMs / (24 * 60 * 60 * 1000)) +
          ' from ' +
          describeClient(client),
      );
      // Socket.IO middleware errors propagate as engine.io disconnects;
      // the message string is what reaches the client, so we tag it with
      // the WS close-code semantics for operator log readability.
      throw new Error('Token policy violation (1008)');
    }

    // Replay-suspect tracking — log a warning if the same token has been
    // seen from N distinct IPs in the last hour. Don't auto-block: false
    // positives on mobile networks would be worse than the threat model.
    const ip = client.handshake.address ?? 'unknown';
    const ua =
      (client.handshake.headers['user-agent'] as string | undefined) ?? 'unknown';
    const ageDaysFloat = ageMs / (24 * 60 * 60 * 1000);
    this.logger.log(
      'Player WS auth screen_id=' +
        screen.id +
        ' ip=' +
        ip +
        ' ua="' +
        ua +
        '" token_age_days=' +
        ageDaysFloat.toFixed(2),
    );
    this.recordTokenUseAndCheckReplay(tokenHash, screen.id, ip);

    const data: PlayerSocketData = { role: 'player', screen };
    client.data['role'] = 'player';
    client.data['screen'] = screen;
    client.data['player'] = data;
  }

  /**
   * Video-wall TILE authentication — the tile sibling of the screen path in
   * {@link authenticatePlayer}. Called ONLY after the screen lookup returned
   * null, so a valid SCREEN token can never reach here.
   *
   * Returns:
   *   - `true`  — a tile matched AND passed every gate; `client.data` is now
   *     populated with role='tile' + the tile row. Caller returns.
   *   - `false` — no tile matched, so the caller should fall through to the
   *     historical Unauthorized rejection.
   *
   * Throws (same semantics as the screen path, permanent auth rejection):
   *   - screen-slug ↔ tile-slug mismatch → 'Unauthorized'.
   *   - token has no `token_issued_at`, or is older than `maxTokenAgeMs`
   *     → 'Token policy violation (1008)'.
   *
   * Defensive isolation: an UNEXPECTED error (e.g. a DB failure on the tile
   * lookup) is caught and downgraded to `false` so the tile attempt can never
   * corrupt the screen auth flow — the caller then rejects with the same
   * Unauthorized it would have thrown for an unknown token. The deliberate
   * slug/policy rejections above are re-thrown unchanged so a matched-but-
   * invalid tile is rejected exactly like a matched-but-invalid screen.
   */
  private async tryAuthenticateTile(
    client: Socket,
    _rawToken: string,
    tokenHash: string,
  ): Promise<boolean> {
    let tile: VideoWallTile | null;
    try {
      tile = await this.tileRepo.findOne({ where: { tokenHash } });
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'WS tile handshake DB error for ' +
          describeClient(client) +
          ': ' +
          err.message,
        err.stack,
      );
      // Never leak a tile-lookup failure into the screen flow — fall through
      // to the caller's Unauthorized rejection.
      return false;
    }

    if (!tile) {
      // No tile either — let the caller reject as an unknown token.
      return false;
    }

    // Tile-URL binding — mirrors the screen slug-bind EXACTLY. The panel passes
    // the tile slug its kiosk URL is rendering via `auth.screenSlug`; the token
    // must belong to THAT tile. Absent slug (legacy bundle) → allow + log, so a
    // rolling deploy never drops a correctly-paired live tile.
    const claimedSlug = extractScreenSlug(client);
    if (claimedSlug && claimedSlug !== tile.slug) {
      this.logger.warn(
        'WS connection rejected (tile URL/token mismatch) token tile_id=' +
          tile.id +
          ' slug=' +
          tile.slug +
          ' claimed slug=' +
          claimedSlug +
          ' from ' +
          describeClient(client),
      );
      throw new Error('Unauthorized');
    }
    if (!claimedSlug) {
      this.logger.warn(
        'Tile WS auth without screenSlug for tile ' +
          tile.id +
          ' — legacy player bundle; URL binding not enforced for this socket',
      );
    }

    // Token max-age — IDENTICAL policy to the screen path. NULL issued_at is
    // "not issued" (post-rotation pre-pair) and rejected; an age past the
    // configured window is a policy violation (WS close-code 1008 semantics in
    // the message for operator log readability).
    const issuedAt = tile.tokenIssuedAt;
    if (!issuedAt) {
      this.logger.warn(
        'WS connection rejected (tile token has no issued_at) for tile ' +
          tile.id +
          ' from ' +
          describeClient(client),
      );
      throw new Error('Token policy violation (1008)');
    }
    const ageMs = Date.now() - new Date(issuedAt).getTime();
    if (ageMs > this.maxTokenAgeMs) {
      const ageDays = Math.floor(ageMs / (24 * 60 * 60 * 1000));
      this.logger.warn(
        'WS connection rejected (tile token expired) tile_id=' +
          tile.id +
          ' age_days=' +
          String(ageDays) +
          ' max_days=' +
          String(this.maxTokenAgeMs / (24 * 60 * 60 * 1000)) +
          ' from ' +
          describeClient(client),
      );
      throw new Error('Token policy violation (1008)');
    }

    // Replay-suspect tracking — reuse the SAME per-tokenHash tracker as the
    // screen path (it is keyed by tokenHash and entity-agnostic). The tile id
    // stands in for the screen id in the log context.
    const ip = client.handshake.address ?? 'unknown';
    const ua =
      (client.handshake.headers['user-agent'] as string | undefined) ??
      'unknown';
    const ageDaysFloat = ageMs / (24 * 60 * 60 * 1000);
    this.logger.log(
      'Tile WS auth tile_id=' +
        tile.id +
        ' video_wall_id=' +
        tile.videoWallId +
        ' ip=' +
        ip +
        ' ua="' +
        ua +
        '" token_age_days=' +
        ageDaysFloat.toFixed(2),
    );
    this.recordTokenUseAndCheckReplay(tokenHash, tile.id, ip);

    const data: TilePlayerSocketData = { role: 'tile', tile };
    client.data['role'] = 'tile';
    client.data['tile'] = tile;
    client.data['player'] = data;
    return true;
  }

  /**
   * Push (ip, ts) into the per-token sliding window and emit a single
   * `token_replay_suspected` warning if the distinct-IP count crosses the
   * threshold. Quiet after the first warn until the window drains so we
   * don't spam logs on a sustained replay.
   *
   * Visible for testing — tests can call this directly to assert the
   * warning fires; production code only invokes it from authenticatePlayer.
   */
  private recordTokenUseAndCheckReplay(
    tokenHash: string,
    screenId: string,
    ip: string,
  ): void {
    const now = Date.now();
    const cutoff = now - ScreensGateway.REPLAY_WINDOW_MS;
    let entry = this.replayTracker.get(tokenHash);
    if (!entry) {
      entry = { hits: [], warned: false };
      this.replayTracker.set(tokenHash, entry);
    }
    // Drop hits outside the window first.
    entry.hits = entry.hits.filter((h) => h.ts >= cutoff);
    entry.hits.push({ ip, ts: now });
    // If the window emptied of distinct IPs after pruning, allow re-warn.
    const distinctIps = new Set(entry.hits.map((h) => h.ip));
    if (distinctIps.size < ScreensGateway.REPLAY_DISTINCT_IP_THRESHOLD) {
      // Reset the warned flag so a future burst still alerts.
      entry.warned = false;
      // Memory hygiene — drop empty entries entirely.
      if (entry.hits.length === 0) {
        this.replayTracker.delete(tokenHash);
      }
      return;
    }
    if (entry.warned) return;
    entry.warned = true;
    this.logger.warn(
      'event=token_replay_suspected screen_id=' +
        screenId +
        ' distinct_ips=' +
        String(distinctIps.size) +
        ' window_minutes=' +
        String(ScreensGateway.REPLAY_WINDOW_MS / 60_000) +
        ' ips=' +
        Array.from(distinctIps).join(','),
    );
  }

  private async authenticateDesigner(client: Socket): Promise<void> {
    const rawToken = extractBearer(client);
    if (!rawToken) {
      this.logger.warn(
        'Designer WS rejected (no token) from ' + describeClient(client),
      );
      throw new Error('Unauthorized');
    }

    let payload: JWTPayload;
    try {
      payload = jwt.verify(rawToken, this.jwtSecret, {
        algorithms: ['HS256'],
      }) as JWTPayload;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Designer WS rejected (invalid JWT: ' + err.message + ') from ' + describeClient(client),
      );
      throw new Error('Unauthorized');
    }

    if (!payload.sub || typeof payload.sub !== 'string') {
      throw new Error('Unauthorized');
    }

    // Defence in depth against token-type confusion — mirrors the dashboard
    // gate. A session access token never carries `purpose`; a purpose-scoped
    // token (pre-2FA challenge, or any future step-up token) must never open a
    // realtime socket even if it were minted with the session secret. We verify
    // with raw `jsonwebtoken`, so `JwtStrategy`'s HTTP-side purpose check does
    // not cover this path — reject on the claim shape alone, before any DB hit.
    if (payload.purpose !== undefined) {
      this.logger.warn(
        'Designer WS rejected (token carries a purpose claim: ' +
          String(payload.purpose) +
          ') from ' +
          describeClient(client),
      );
      throw new Error('Unauthorized');
    }

    const orgId = extractOrgId(client);
    if (!orgId) {
      this.logger.warn(
        'Designer WS rejected (no org id) from ' + describeClient(client),
      );
      throw new Error('Organization required');
    }
    if (!isUUID(orgId)) {
      throw new Error('Organization id must be a UUID');
    }

    // Revocation gate — the SAME identity checks `JwtStrategy.validate` and the
    // dashboard gate apply (row exists, not deleted, not disabled, tokenVersion
    // matches). Without this a banned or deleted account could still open a
    // fresh designer socket for the remaining lifetime of an already-minted
    // access token. Runs before the membership lookup so a revoked identity is
    // refused on identity grounds regardless of tenant. Fails CLOSED: if the
    // check itself cannot run we do not know whether this session is live.
    const claimedTokenVersion =
      typeof payload.tokenVersion === 'number' ? payload.tokenVersion : 0;
    let authState: UserAuthState | undefined;
    try {
      const states = await this.users.findAuthStateByIds([payload.sub]);
      authState = states.get(payload.sub);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Designer WS rejected (revocation check failed for user ' +
          payload.sub +
          ': ' +
          err.message +
          ') from ' +
          describeClient(client),
        err.stack,
      );
      throw new Error('Unauthorized');
    }
    const revocation = revocationReason(authState, claimedTokenVersion);
    if (revocation) {
      this.logger.warn(
        'Designer WS rejected (' +
          revocation +
          ') for user ' +
          payload.sub +
          ' from ' +
          describeClient(client),
      );
      throw new Error('Unauthorized');
    }

    const membership = await this.organizations.findMembership(
      payload.sub,
      orgId,
    );
    if (!membership) {
      this.logger.warn(
        'Designer WS rejected (no active membership for user ' +
          payload.sub +
          ' in org ' +
          orgId +
          ')',
      );
      throw new Error('Forbidden');
    }

    const data: DesignerSocketData = {
      role: 'designer',
      userId: payload.sub,
      orgId,
      orgRole: membership.role,
      // Retained so the sweep can re-compare without keeping the raw token.
      tokenVersion: claimedTokenVersion,
      sessionId: typeof payload.sid === 'string' ? payload.sid : undefined,
    };
    client.data['role'] = 'designer';
    client.data['designer'] = data;
  }

  async handleConnection(client: Socket): Promise<void> {
    const role = client.data['role'] as SocketRole | undefined;
    if (role === 'designer') {
      await this.handleDesignerConnect(client);
      return;
    }
    if (role === 'player') {
      await this.handlePlayerConnect(client);
      return;
    }
    if (role === 'tile') {
      await this.handleTileConnect(client);
      return;
    }
    // Should never happen — middleware rejects unauth'd sockets.
    this.logger.warn(
      'handleConnection fired without authenticated role (socket ' +
        client.id +
        ')',
    );
    client.disconnect(true);
  }

  private async handlePlayerConnect(client: Socket): Promise<void> {
    const screen = client.data['screen'] as Screen | undefined;
    if (!screen) {
      this.logger.warn(
        'Player handleConnection fired without screen (socket ' + client.id + ')',
      );
      client.disconnect(true);
      return;
    }
    await client.join(screenRoom(screen.id));
    this.playerSockets.set(screen.id, client);

    const now = new Date();
    // Capture the status BEFORE the flip so a genuine offline→online
    // transition can be distinguished from a reconnect of an
    // already-online screen — the webhook fires only on a real
    // transition, never on every socket reconnect.
    const wasOnlineBefore = screen.status === ScreenStatus.ONLINE;
    try {
      await this.screenRepo.update(
        { id: screen.id },
        { status: ScreenStatus.ONLINE, lastSeenAt: now },
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to flip screen ' + screen.id + ' online on WS connect: ' + err.message,
        err.stack,
      );
    }

    try {
      await this.presence.markOnline(screen.organizationId, screen.id);
    } catch {
      // already logged inside ScreenPresenceService
    }

    this.emitStatus(screen.organizationId, {
      screenId: screen.id,
      status: ScreenStatus.ONLINE,
      lastSeenAt: now.toISOString(),
    });

    // Phase 3.3 — seed the per-socket fan-out state with the ONLINE status
    // just broadcast, so the connection's first heartbeat (also 'online')
    // doesn't duplicate the connect broadcast and the keepalive counter
    // starts from a clean slate. `lastDbStatus` seeds ONLINE too (the connect
    // path just persisted it) — the first beat still writes via the
    // K-cadence (beat 1 is a write beat), so decimation never delays the
    // first liveness write.
    const fanoutSeed: HeartbeatFanoutState = {
      beats: 0,
      lastBroadcastStatus: ScreenStatus.ONLINE,
      lastTrailStatus: null,
      lastDbStatus: ScreenStatus.ONLINE,
    };
    client.data['heartbeatFanout'] = fanoutSeed;

    // Best-effort outbound-webhook fan-out — only on a genuine
    // offline→online transition, never on a plain reconnect. `dispatch`
    // never throws, so a webhook failure cannot break the connection.
    if (!wasOnlineBefore && this.webhooks) {
      void this.webhooks.dispatch(
        screen.organizationId,
        WebhookEventType.SCREEN_ONLINE,
        {
          screenId: screen.id,
          screenName: screen.name,
          lastSeenAt: now.toISOString(),
        },
      );
    }

    this.logger.log(
      'Screen ' + screen.id + ' connected (org ' + screen.organizationId + ', socket ' + client.id + ')',
    );
  }

  /**
   * Connect handler for an authenticated video-wall TILE. Unlike a screen, a
   * tile joins ONLY its wall's room — that is where the `videowall:tick` clock
   * fan-out and wall-wide content emits land, giving synced playback. A tile
   * has NO presence service, NO webhook transition, NO org-status broadcast,
   * and NO local socket map: it is a pure viewport panel. Online-state is
   * persisted directly on the `video_wall_tiles` row. Every step is guarded so
   * a failure can never throw out of the connection handler (which would drop
   * the socket).
   */
  private async handleTileConnect(client: Socket): Promise<void> {
    const tile = client.data['tile'] as VideoWallTile | undefined;
    if (!tile) {
      this.logger.warn(
        'Tile handleConnection fired without tile (socket ' + client.id + ')',
      );
      client.disconnect(true);
      return;
    }
    try {
      await client.join(videoWallRoom(tile.videoWallId));
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to join tile ' +
          tile.id +
          ' to wall room ' +
          tile.videoWallId +
          ': ' +
          err.message,
        err.stack,
      );
    }

    const now = new Date();
    try {
      await this.tileRepo.update(
        { id: tile.id, organizationId: tile.organizationId },
        { status: 'online', lastSeenAt: now },
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to flip tile ' + tile.id + ' online on WS connect: ' + err.message,
        err.stack,
      );
    }
    // Keep the socket-bound row in step with what was just persisted so the
    // disconnect broadcast below can report the freshest last-seen time.
    tile.status = 'online';
    tile.lastSeenAt = now;

    // Wake the dormant video-wall ticker on THIS replica so clock-sync ticks
    // resume within one interval (it skips its per-second Redis/DB probe
    // while no wall has an online tile). Fired AFTER the status flip above so
    // the woken probe sees this tile as online. In-process only: a sibling
    // replica's dormant ticker recovers via its own ≤60s reconciliation
    // probe. `notifyTileOnline` never throws (listeners are isolated).
    this.videoWallWake?.notifyTileOnline();

    // F2 — live dashboard presence, mirroring the screen connect path's
    // emitStatus. Guarded so a broadcast hiccup can never drop the socket.
    try {
      this.emitTileStatus(tile.organizationId, {
        tileId: tile.id,
        videoWallId: tile.videoWallId,
        status: 'online',
        lastSeenAt: now.toISOString(),
      });
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to broadcast tile:status (online) for tile ' + tile.id + ': ' + err.message,
        err.stack,
      );
    }

    // Phase 3.3 — seed the per-socket fan-out state with the 'online' just
    // broadcast (same rationale as the screen connect path). `lastDbStatus`
    // is unused on the tile path (tile heartbeats persist every beat).
    const fanoutSeed: HeartbeatFanoutState = {
      beats: 0,
      lastBroadcastStatus: 'online',
      lastTrailStatus: null,
      lastDbStatus: 'online',
    };
    client.data['heartbeatFanout'] = fanoutSeed;

    this.logger.log(
      'Tile ' +
        tile.id +
        ' connected (wall ' +
        tile.videoWallId +
        ', org ' +
        tile.organizationId +
        ', socket ' +
        client.id +
        ')',
    );
  }

  private async handleDesignerConnect(client: Socket): Promise<void> {
    const data = client.data['designer'] as DesignerSocketData | undefined;
    if (!data) {
      this.logger.warn(
        'Designer handleConnection fired without auth data (socket ' +
          client.id +
          ')',
      );
      client.disconnect(true);
      return;
    }
    // Join the per-user room so `preview:*-from-server` events reach this
    // tab even when the triggering message is handled by another replica
    // (the Redis adapter fans room broadcasts across nodes). The local
    // `designerSockets` map is kept purely for disconnect bookkeeping.
    await client.join(designerRoom(data.userId));
    let set = this.designerSockets.get(data.userId);
    if (!set) {
      set = new Set<Socket>();
      this.designerSockets.set(data.userId, set);
    }
    set.add(client);
    this.logger.log(
      'Designer ' +
        data.userId +
        ' connected to /screens (org ' +
        data.orgId +
        ', socket ' +
        client.id +
        ')',
    );
  }

  async handleDisconnect(client: Socket): Promise<void> {
    const role = client.data['role'] as SocketRole | undefined;
    if (role === 'designer') {
      this.handleDesignerDisconnect(client);
      return;
    }
    if (role === 'player') {
      await this.handlePlayerDisconnect(client);
      return;
    }
    if (role === 'tile') {
      await this.handleTileDisconnect(client);
      return;
    }
  }

  /**
   * Disconnect handler for a video-wall TILE. Persists the offline state
   * directly on the `video_wall_tiles` row (no presence service, no grace
   * window). Guarded so a DB hiccup can never throw out of the disconnect
   * handler.
   */
  private async handleTileDisconnect(client: Socket): Promise<void> {
    const tile = client.data['tile'] as VideoWallTile | undefined;
    if (!tile) {
      return;
    }
    try {
      await this.tileRepo.update({ id: tile.id }, { status: 'offline' });
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to flip tile ' + tile.id + ' offline on WS disconnect: ' + err.message,
        err.stack,
      );
    }
    // F2 — live dashboard presence. `lastSeenAt` is the socket-bound row's
    // value, kept fresh by the connect / heartbeat handlers, so the dashboard
    // shows when the device was last alive (the disconnect itself does not
    // touch last_seen_at, matching the persisted row). Guarded so a broadcast
    // hiccup can never throw out of the disconnect handler.
    try {
      this.emitTileStatus(tile.organizationId, {
        tileId: tile.id,
        videoWallId: tile.videoWallId,
        status: 'offline',
        lastSeenAt: tile.lastSeenAt ? tile.lastSeenAt.toISOString() : null,
      });
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to broadcast tile:status (offline) for tile ' + tile.id + ': ' + err.message,
        err.stack,
      );
    }
    this.logger.log(
      'Tile ' +
        tile.id +
        ' disconnected (wall ' +
        tile.videoWallId +
        ', org ' +
        tile.organizationId +
        ', socket ' +
        client.id +
        ')',
    );
  }

  private async handlePlayerDisconnect(client: Socket): Promise<void> {
    const screen = client.data['screen'] as Screen | undefined;
    if (!screen) {
      return;
    }

    // Only drop from playerSockets if THIS socket is the registered one —
    // a fast reconnect may have already replaced it with a fresh socket.
    if (this.playerSockets.get(screen.id) === client) {
      this.playerSockets.delete(screen.id);
    }

    // If a preview session is targeting this screen, end it and notify
    // the designer — the player going dark is functionally identical to
    // the player ending the session itself.
    const session = this.previewSessions.getByScreen(screen.id);
    if (session) {
      this.previewSessions.end(session.sessionId, 'player-end');
      this.emitToDesigner(session.designerUserId, 'preview:end-from-server', {
        screenId: screen.id,
      });
      // Track C — flip dashboard tiles back to idle.
      this.broadcastPreviewStatus(
        screen.organizationId,
        screen.id,
        'idle',
      );
    }

    try {
      await this.presence.markOffline(screen.organizationId, screen.id);
    } catch {
      // already logged
    }

    this.logger.log(
      'Screen ' + screen.id + ' disconnected (org ' + screen.organizationId + ', socket ' + client.id + ')',
    );
    // Status column is NOT flipped here — the OfflineGraceService runs the
    // 90s grace window so a momentary reconnect does not flap the dashboard
    // (Decision #48).
  }

  private handleDesignerDisconnect(client: Socket): void {
    const data = client.data['designer'] as DesignerSocketData | undefined;
    if (!data) {
      return;
    }
    const set = this.designerSockets.get(data.userId);
    if (set) {
      set.delete(client);
      if (set.size === 0) {
        this.designerSockets.delete(data.userId);
        // Only end sessions if the designer has NO remaining sockets —
        // multiple tabs sharing one preview should survive one tab
        // closing. As of Session 7.1, a designer may broadcast to many
        // screens; iterate every active session and notify each player
        // before the service drops them in one batch via endByDesigner.
        const sessions = this.previewSessions.getByDesigner(data.userId);
        if (sessions.length > 0) {
          // Snapshot screenIds first because endByDesigner mutates the
          // service's internal Set as it goes.
          const screenIds = sessions.map((s) => s.screenId);
          this.previewSessions.endByDesigner(
            data.userId,
            'designer-disconnect',
          );
          for (const screenId of screenIds) {
            this.emitToScreen(screenId, 'preview:end-from-server', {
              screenId,
            });
            // Track C — every dashboard tile this designer was driving
            // flips back to idle. orgId is safe here because preview
            // offers are guarded to `designer.orgId === screen.orgId`.
            this.broadcastPreviewStatus(data.orgId, screenId, 'idle');
          }
        }
      }
    }
    this.logger.log(
      'Designer ' +
        data.userId +
        ' disconnected from /screens (socket ' +
        client.id +
        ')',
    );
  }

  // ---- Client → Server (player) ----

  @UseGuards(ScreenTokenWsGuard)
  @SubscribeMessage('heartbeat')
  async onHeartbeat(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: HeartbeatEvent | undefined,
  ): Promise<{ accepted: true; serverTime: string }> {
    // Video-wall TILE heartbeat — a tile reuses the exact `heartbeat` message
    // but has no presence service, no heartbeat trail, and no org-status
    // broadcast: it simply touches `last_seen_at` (+ status) on its row and
    // returns the SAME ack shape screens return. Branch first + return so the
    // screen path below is byte-identical to before tiles existed.
    if (client.data['role'] === 'tile') {
      return this.onTileHeartbeat(client);
    }

    const screen = client.data['screen'] as Screen;
    const now = new Date();
    const status = payload?.status ?? ScreenStatus.ONLINE;

    // Phase 3.3 remainder — split the presence-owned `playhead` key out of
    // the free-form deviceInfo bag BEFORE the jsonb merge: the playhead rides
    // Redis presence now (recordBeat below) and never re-enters the screens
    // row's metadata column, so the steady-state beat no longer pays a jsonb
    // write for a value that changes every beat. The remaining deviceInfo
    // keys (deviceModel / osVersion / appVersion / …) keep their historical
    // merge on DB-write beats.
    const deviceInfo =
      payload?.deviceInfo && typeof payload.deviceInfo === 'object'
        ? payload.deviceInfo
        : undefined;
    let rawPlayhead: unknown = null;
    let metadataPatch: ScreenMetadata | undefined;
    if (deviceInfo) {
      const { playhead, ...rest } = deviceInfo;
      rawPlayhead = playhead ?? null;
      metadataPatch = Object.keys(rest).length > 0 ? rest : undefined;
    }

    screen.status = status;
    screen.lastSeenAt = now;
    if (metadataPatch) {
      screen.metadata = { ...(screen.metadata ?? {}), ...metadataPatch };
    }

    // Phase 3.3 — per-socket fan-out decimation. The beat counter drives the
    // K-decimated DB write, the sampled trail INSERT and the keepalive
    // broadcast below; a status change relative to the last write/insert/emit
    // always fires regardless of the counter, so transitions are never
    // delayed.
    const fanout = this.heartbeatFanoutState(client);
    fanout.beats += 1;

    // Phase 3.3 remainder — K-decimated targeted DB write. Presence
    // (recordBeat below) is the authoritative FRESH store updated on EVERY
    // beat; the `screens` row only needs a keepalive write every Kth beat
    // (K = 2: beats 1, 3, 5, …). Status TRANSITIONS write immediately,
    // unchanged. Staleness invariant: see HEARTBEAT_DB_WRITE_EVERY_N_BEATS —
    // the OFFLINE_GRACE boot guard enforces grace ≥ 3 × cadence, so DB
    // lastSeenAt staleness ≤ 2 × cadence < grace and the (DB-only)
    // offline-grace sweep can never see a live screen as stale.
    const dbDue =
      fanout.lastDbStatus !== status ||
      (fanout.beats - 1) % HEARTBEAT_DB_WRITE_EVERY_N_BEATS === 0;
    if (dbDue) {
      fanout.lastDbStatus = status;
      try {
        // Targeted update of ONLY the heartbeat-owned columns. `screen` is the
        // socket-bound entity captured at connect time, so a full `save(screen)`
        // writes back its now-stale snapshot_*/content columns and clobbers any
        // value changed out-of-band since connect — notably the player's own REST
        // snapshot commit, which a full save wipes within one heartbeat interval
        // (the root cause of the "screen preview breaks again" bug). Mirrors the
        // targeted update used on the connect path above.
        // Cast: TypeORM's QueryDeepPartialEntity rejects the jsonb `metadata`
        // column's `Record<string, unknown>` index signature, so type the literal
        // explicitly. The runtime shape is a valid partial of Screen.
        const heartbeatUpdate: QueryDeepPartialEntity<Screen> = {
          status,
          lastSeenAt: now,
          ...(metadataPatch
            ? { metadata: screen.metadata as QueryDeepPartialEntity<Screen>['metadata'] }
            : {}),
        };
        await this.screenRepo.update({ id: screen.id }, heartbeatUpdate);
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'Failed to persist WS heartbeat for ' + screen.id + ': ' + err.message,
          err.stack,
        );
      }
    }

    // Sampled fire-and-forget insert into the heartbeat trail (every Nth beat
    // + on every status transition — AnalyticsService divides its expected-
    // beats uptime math by cadence × HEARTBEAT_TRAIL_SAMPLING_FACTOR to
    // match). Still NOT awaited — the ack contract ({ accepted, serverTime })
    // must return in the same millisecond budget as before the trail landed.
    // Session 6.2 Track C (supersedes Decision #85, adds Decision #88).
    const trailDue =
      fanout.lastTrailStatus !== status ||
      fanout.beats % HEARTBEAT_TRAIL_SAMPLING_FACTOR === 0;
    if (trailDue) {
      fanout.lastTrailStatus = status;
      const metadata: Record<string, unknown> =
        payload?.deviceInfo && typeof payload.deviceInfo === 'object'
          ? { ...(payload.deviceInfo as Record<string, unknown>) }
          : {};
      this.heartbeatRepo
        .save({ screenId: screen.id, receivedAt: now, metadata })
        .catch((err: unknown) => {
          const e = err instanceof Error ? err : new Error(String(err));
          this.logger.warn(
            'Heartbeat-trail insert failed for screen ' + screen.id + ': ' + e.message,
          );
        });
    }

    // Phase 3.3 remainder — presence is the authoritative FRESH store: every
    // beat lands lastSeenAt + the playhead sample in the org presence hash
    // (recordBeat never throws — Redis failures degrade internally, so the
    // ack contract survives a Redis outage).
    const beat = await this.presence.recordBeat(
      screen.organizationId,
      screen.id,
      { at: now, status, playhead: rawPlayhead },
    );

    // Performance Plan 4.1 (API side) — push the beat's playhead to the org's
    // dashboard room on EVERY accepted beat so the web can demote its
    // now-playing polls. Built purely from the beat + presence (no content
    // resolution, no extra DB reads). Guarded: a broadcast hiccup must never
    // fail the ack.
    try {
      this.dashboardGateway.emitScreenNowPlaying(screen.organizationId, {
        screenId: screen.id,
        playhead: toNowPlayingEventPlayhead(beat.current.playhead),
        itemChanged: beat.itemChanged,
        at: now.toISOString(),
      });
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Failed to emit screen:now-playing for ' + screen.id + ': ' + err.message,
      );
    }

    // Broadcast on CHANGE + every Nth-beat keepalive (Phase 3.3). Each emit
    // fans out to BOTH the /screens and /dashboard namespaces AND is
    // PUBLISHed by the socket.io redis-adapter regardless of listener count,
    // so an every-beat broadcast was pure fleet-sized overhead. Transitions
    // always emit immediately; the connect/disconnect paths broadcast
    // unconditionally as before.
    const broadcastDue =
      fanout.lastBroadcastStatus !== status ||
      fanout.beats % this.statusKeepaliveEveryNBeats === 0;
    if (broadcastDue) {
      fanout.lastBroadcastStatus = status;
      this.emitStatus(screen.organizationId, {
        screenId: screen.id,
        status,
        lastSeenAt: now.toISOString(),
      });
    }

    return { accepted: true, serverTime: now.toISOString() };
  }

  /**
   * Lazily create (or return) the per-socket {@link HeartbeatFanoutState}.
   * The connect handlers seed it with the just-broadcast 'online' status so
   * the first beat of a fresh connection doesn't duplicate the connect
   * broadcast; a socket that somehow reaches the heartbeat handler without a
   * seed starts from null, which safely treats the first beat as a
   * transition (over-emitting once, never suppressing).
   */
  private heartbeatFanoutState(client: Socket): HeartbeatFanoutState {
    const existing = client.data['heartbeatFanout'] as
      | HeartbeatFanoutState
      | undefined;
    if (existing) return existing;
    const created: HeartbeatFanoutState = {
      beats: 0,
      lastBroadcastStatus: null,
      lastTrailStatus: null,
      lastDbStatus: null,
    };
    client.data['heartbeatFanout'] = created;
    return created;
  }

  /**
   * Video-wall TILE heartbeat. Touches `last_seen_at` (+ `status:'online'`) on
   * the `video_wall_tiles` row and returns the SAME `{ accepted, serverTime }`
   * ack the screen path returns. No presence service, no heartbeat trail, no
   * org-status broadcast — a tile is a pure viewport panel. The persist is
   * guarded so a DB hiccup never breaks the ack contract.
   */
  private async onTileHeartbeat(
    client: Socket,
  ): Promise<{ accepted: true; serverTime: string }> {
    const tile = client.data['tile'] as VideoWallTile;
    const now = new Date();
    try {
      await this.tileRepo.update(
        { id: tile.id, organizationId: tile.organizationId },
        { status: 'online', lastSeenAt: now },
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to persist WS heartbeat for tile ' + tile.id + ': ' + err.message,
        err.stack,
      );
    }
    // Keep the socket-bound row fresh for the disconnect broadcast (mirrors
    // the screen heartbeat mutating its socket-bound entity).
    tile.status = 'online';
    tile.lastSeenAt = now;
    // F2 + Phase 3.3 — live dashboard presence, decimated exactly like the
    // screen path: a tile beat always carries 'online', so after the connect
    // broadcast only the every-Nth-beat keepalive re-emits (a genuine
    // offline→online transition broadcasts via the connect/disconnect
    // handlers, which are untouched). Guarded so the ack contract can never
    // break.
    const fanout = this.heartbeatFanoutState(client);
    fanout.beats += 1;
    const broadcastDue =
      fanout.lastBroadcastStatus !== 'online' ||
      fanout.beats % this.statusKeepaliveEveryNBeats === 0;
    if (broadcastDue) {
      fanout.lastBroadcastStatus = 'online';
      try {
        this.emitTileStatus(tile.organizationId, {
          tileId: tile.id,
          videoWallId: tile.videoWallId,
          status: 'online',
          lastSeenAt: now.toISOString(),
        });
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'Failed to broadcast tile:status (heartbeat) for tile ' + tile.id + ': ' + err.message,
          err.stack,
        );
      }
    }
    return { accepted: true, serverTime: now.toISOString() };
  }

  /**
   * Interactive-kiosk layer — inbound interaction events from the player. Same
   * screen-token guard as `heartbeat`: the screen (and therefore the org) is
   * taken from the socket-bound token, so a device can only ever report events
   * for its own screen. Routes into {@link KioskService} (order / queue), fans a
   * live activity event to the org's dashboard clients, and acks the player with
   * any order/queue outcome it should reflect on-screen.
   */
  @UseGuards(ScreenTokenWsGuard)
  @SubscribeMessage(KIOSK_EVENT)
  async onKioskEvent(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: ScreenInputEnvelope | undefined,
  ): Promise<KioskEventAck> {
    const now = new Date();
    // Kiosk is a SCREEN-only interactive layer. `ScreenTokenWsGuard` was widened
    // to also admit tile sockets (for the shared `heartbeat` handler), so a tile
    // can now reach this handler — but a tile carries `client.data['tile']`, NOT
    // `client.data['screen']`. Reject it up front (a tile is a passive viewport,
    // never an order/queue surface) so we never read an undefined `screen`.
    if (client.data['role'] === 'tile') {
      return {
        accepted: false,
        serverTime: now.toISOString(),
        reason: 'kiosk events are not supported on a video-wall tile',
      };
    }
    const screen = client.data['screen'] as Screen;
    const envelope = validateInputEnvelope(payload);
    if (!envelope) {
      return {
        accepted: false,
        serverTime: now.toISOString(),
        reason: 'invalid event payload',
      };
    }
    // Master kill-switch (KIOSK_ENABLED, kiosk PARKED for launch per ADR 160):
    // with the flag off the event is acked exactly like an unbound
    // KioskService, so paired devices keep running plain signage untouched.
    if (!this.kioskEnabled || !this.kiosk) {
      return {
        accepted: false,
        serverTime: now.toISOString(),
        reason: 'kiosk layer not available',
      };
    }
    try {
      const outcome = await this.kiosk.handleInputEvent(screen, envelope);
      this.emitKioskActivity(screen.organizationId, {
        screenId: screen.id,
        // Multi-site: the activity entry carries the site the interaction
        // happened at (the screen's site) so the dashboard feed can be
        // filtered per location.
        siteId: screen.siteId,
        action: envelope.event.action,
        at: now.toISOString(),
        summary: outcome.summary,
        ...(outcome.orderId ? { orderId: outcome.orderId } : {}),
        ...(outcome.queueNumber !== undefined
          ? { queueNumber: outcome.queueNumber }
          : {}),
      });
      return {
        accepted: true,
        serverTime: now.toISOString(),
        ...(outcome.orderId ? { orderId: outcome.orderId } : {}),
        ...(outcome.queueNumber !== undefined
          ? { queueNumber: outcome.queueNumber }
          : {}),
      };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'kiosk:event failed for screen ' + screen.id + ': ' + err.message,
      );
      return {
        accepted: false,
        serverTime: now.toISOString(),
        reason: 'kiosk event rejected',
      };
    }
  }

  // ---- Live preview signaling (Phase 7 / Track B) ----

  /**
   * Designer initiates the preview by sending an SDP offer. The api never
   * sees the media — it only routes the offer/answer/ICE traffic between
   * the designer and the player.
   */
  @SubscribeMessage('preview:offer')
  async onPreviewOffer(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: PreviewOfferPayload | undefined,
  ): Promise<void> {
    const designer = this.requireDesigner(client);
    if (!designer) {
      this.emitPreviewError(client, 'PREVIEW_FORBIDDEN', 'designer auth required');
      return;
    }
    const validated = this.validateOfferPayload(payload);
    if (!validated) {
      this.emitPreviewError(client, 'PREVIEW_INVALID_PAYLOAD', 'screenId and sdp are required');
      return;
    }

    if (!hasEditorRole(designer.orgRole)) {
      this.logger.warn(
        'preview:offer denied: user ' +
          designer.userId +
          ' role=' +
          designer.orgRole +
          ' on org ' +
          designer.orgId,
      );
      this.emitPreviewError(
        client,
        'PREVIEW_FORBIDDEN',
        'editor or higher required',
      );
      return;
    }

    let screen: Screen | null;
    try {
      screen = await this.screenRepo.findOne({
        where: { id: validated.screenId, organizationId: designer.orgId },
      });
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'preview:offer DB lookup failed for screen ' +
          validated.screenId +
          ': ' +
          err.message,
        err.stack,
      );
      this.emitPreviewError(client, 'SCREEN_NOT_FOUND', 'screen not found');
      return;
    }
    if (!screen) {
      this.emitPreviewError(client, 'SCREEN_NOT_FOUND', 'screen not found');
      return;
    }

    // Session 7.1 Track A: one designer may broadcast to MANY screens.
    // The only conflict is on the SCREEN — a screen can host exactly one
    // active session at a time. If THIS screen is already held by THIS
    // designer, treat the new offer as an idempotent re-offer and tear
    // down the stale session before starting fresh. If it's held by a
    // DIFFERENT designer, hard-reject with PREVIEW_BUSY (the service
    // will throw `SessionAlreadyActiveError` in `start()` below for the
    // cross-designer case, but we short-circuit here so the same-designer
    // retry path is explicit).
    const existingOnScreen = this.previewSessions.getByScreen(
      validated.screenId,
    );
    if (existingOnScreen) {
      if (existingOnScreen.designerUserId === designer.userId) {
        this.previewSessions.end(
          existingOnScreen.sessionId,
          'designer-end',
        );
        // The presence broadcast for the new session below replaces the
        // entry — no separate idle event needed for the same-designer
        // re-offer path (idempotent presence semantics).
      } else {
        // Cross-designer collision — resolve the busy designer's name so
        // the rejecting client can render "Already live by: <name>".
        const busyDesigner = await this.resolveDesignerName(
          existingOnScreen.designerUserId,
        );
        this.emitPreviewError(
          client,
          'PREVIEW_BUSY',
          'screen ' +
            validated.screenId +
            ' is already in another designer\'s preview',
          busyDesigner,
        );
        return;
      }
    }

    // Presence is checked cross-replica: the player may be connected to a
    // DIFFERENT api node, so we ask the (Redis-adapter-aware) namespace for
    // the screen room's occupancy rather than this process's local map.
    const screenOnline = await this.isScreenSocketPresent(validated.screenId);
    if (!screenOnline) {
      this.emitPreviewError(client, 'SCREEN_OFFLINE', 'screen is offline');
      return;
    }

    let started: { sessionId: string };
    try {
      started = this.previewSessions.start(
        designer.userId,
        validated.screenId,
      );
    } catch (error: unknown) {
      if (error instanceof SessionAlreadyActiveError) {
        // Race between our `getByScreen` check above and `start()` —
        // another designer slipped in. Resolve their name to keep the
        // PREVIEW_BUSY UX consistent.
        const winner = this.previewSessions.getByScreen(validated.screenId);
        const busyDesigner = winner
          ? await this.resolveDesignerName(winner.designerUserId)
          : undefined;
        this.emitPreviewError(
          client,
          'PREVIEW_BUSY',
          'screen already in another preview',
          busyDesigner,
        );
        return;
      }
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'preview:offer start failed: ' + err.message,
        err.stack,
      );
      this.emitPreviewError(client, 'PREVIEW_BUSY', 'failed to start session');
      return;
    }

    this.logger.log(
      'preview:offer routed designer=' +
        designer.userId +
        ' screen=' +
        validated.screenId +
        ' session=' +
        started.sessionId,
    );
    this.emitToScreen(validated.screenId, 'preview:offer-from-server', {
      screenId: validated.screenId,
      sdp: validated.sdp,
      sessionId: started.sessionId,
    });

    // Session 7.2 Track C — fan a 'live' presence event out to dashboard
    // clients in this org so the screen tile flips to the LIVE pill. The
    // designer name resolution is best-effort; if it fails the broadcast
    // still lands with the userId fallback.
    const designerForBroadcast = await this.resolveDesignerName(designer.userId);
    this.broadcastPreviewStatus(
      designer.orgId,
      validated.screenId,
      'live',
      designerForBroadcast,
    );
  }

  /**
   * Player answers the offer. Forwards to the designer that owns the
   * active session for this screen.
   */
  @SubscribeMessage('preview:answer')
  onPreviewAnswer(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: PreviewAnswerPayload | undefined,
  ): void {
    const player = this.requirePlayer(client);
    if (!player) {
      this.emitPreviewError(client, 'PREVIEW_FORBIDDEN', 'player auth required');
      return;
    }
    const validated = this.validateAnswerPayload(payload);
    if (!validated) {
      this.emitPreviewError(client, 'PREVIEW_INVALID_PAYLOAD', 'screenId and sdp are required');
      return;
    }
    if (validated.screenId !== player.screen.id) {
      this.emitPreviewError(client, 'PREVIEW_FORBIDDEN', 'screen mismatch');
      return;
    }
    const session = this.previewSessions.getByScreen(validated.screenId);
    if (!session) {
      this.emitPreviewError(client, 'PREVIEW_NO_SESSION', 'no active preview');
      return;
    }
    this.emitToDesigner(session.designerUserId, 'preview:answer-from-server', {
      screenId: validated.screenId,
      sdp: validated.sdp,
    });
  }

  /**
   * Bidirectional ICE relay. Direction is determined by the sender's role:
   *   designer → forward to the player socket for this screen.
   *   player   → forward to the designer that owns the session.
   */
  @SubscribeMessage('preview:ice')
  onPreviewIce(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: PreviewIcePayload | undefined,
  ): void {
    const validated = this.validateIcePayload(payload);
    if (!validated) {
      this.emitPreviewError(client, 'PREVIEW_INVALID_PAYLOAD', 'screenId and candidate are required');
      return;
    }
    const role = client.data['role'] as SocketRole | undefined;
    if (role === 'designer') {
      const designer = client.data['designer'] as DesignerSocketData;
      // Multi-screen broadcast: a designer may own many sessions.
      // Look up by SCREEN, then verify the active session belongs to
      // the calling designer — this is both faster and safer than
      // scanning the designer's sessions list.
      const session = this.previewSessions.getByScreen(validated.screenId);
      if (!session || session.designerUserId !== designer.userId) {
        // Tolerant — a late ICE candidate after the session ended is benign.
        return;
      }
      this.emitToScreen(validated.screenId, 'preview:ice-from-server', {
        screenId: validated.screenId,
        candidate: validated.candidate,
      });
      return;
    }
    if (role === 'player') {
      const player = client.data['player'] as PlayerSocketData;
      if (player.screen.id !== validated.screenId) {
        return;
      }
      const session = this.previewSessions.getByScreen(validated.screenId);
      if (!session) {
        return;
      }
      this.emitToDesigner(session.designerUserId, 'preview:ice-from-server', {
        screenId: validated.screenId,
        candidate: validated.candidate,
      });
      return;
    }
  }

  /**
   * Either side can end the preview. Idempotent — duplicate ends are safe.
   */
  @SubscribeMessage('preview:end')
  onPreviewEnd(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: PreviewEndPayload | undefined,
  ): void {
    const validated = this.validateEndPayload(payload);
    if (!validated) {
      this.emitPreviewError(client, 'PREVIEW_INVALID_PAYLOAD', 'screenId is required');
      return;
    }
    const role = client.data['role'] as SocketRole | undefined;
    const session = this.previewSessions.getByScreen(validated.screenId);
    if (!session) {
      // Already gone — nothing to do.
      return;
    }
    if (role === 'designer') {
      const designer = client.data['designer'] as DesignerSocketData;
      if (session.designerUserId !== designer.userId) {
        this.emitPreviewError(client, 'PREVIEW_FORBIDDEN', 'not your session');
        return;
      }
      this.previewSessions.end(session.sessionId, 'designer-end');
      this.emitToScreen(validated.screenId, 'preview:end-from-server', {
        screenId: validated.screenId,
      });
      // Track C — flip every dashboard tile in this org back to idle.
      this.broadcastPreviewStatus(
        designer.orgId,
        validated.screenId,
        'idle',
      );
      return;
    }
    if (role === 'player') {
      const player = client.data['player'] as PlayerSocketData;
      if (player.screen.id !== validated.screenId) {
        this.emitPreviewError(client, 'PREVIEW_FORBIDDEN', 'screen mismatch');
        return;
      }
      this.previewSessions.end(session.sessionId, 'player-end');
      this.emitToDesigner(session.designerUserId, 'preview:end-from-server', {
        screenId: validated.screenId,
      });
      this.broadcastPreviewStatus(
        player.screen.organizationId,
        validated.screenId,
        'idle',
      );
      return;
    }
  }

  // ---- Server → Client (public API for ScreensService) ----

  emitCommand(screenId: string, payload: ScreenCommandPayload): void {
    this.server.to(screenRoom(screenId)).emit('command', { screenId, ...payload });
  }

  emitContentUpdated(screenId: string, payload: ScreenContentPayload): void {
    // Callers fire-and-forget; keep the public signature sync but kick
    // the signing off as a floating promise. The signer walks the
    // payload, substituting every persisted bucket URL with a 12h
    // presigned GET so the player keeps working once the bucket goes
    // private. If the signer is unbound (test rigs), pass through
    // untouched and let the legacy public-URL path serve.
    void this.signAndEmitContent(screenId, payload);
  }

  /** Config-only relay: accepted nudge, never a player/render acknowledgement. */
  async emitConfigUpdatedConfirmed(orgId: string, screenId: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (!isUUID(orgId) || !isUUID(screenId) || !this.server || !this.rootServer || !this.configEtagCache)
      throw new Error('Publication notification relay is unavailable');
    const generation = this.widgetPluginRefreshGeneration;
    const org = await this.organizations.findById(orgId);
    signal.throwIfAborted();
    if (org.suspendedAt) throw new Error('Publication workspace is unavailable');
    const screen = await this.screenRepo.findOne({ where: { id: screenId, organizationId: orgId } });
    signal.throwIfAborted();
    if (!screen) throw new Error('Publication target is unavailable');
    const playlist = screen.currentPlaylistId ? await this.screenRepo.manager.getRepository(Playlist).findOne({
      where: { id: screen.currentPlaylistId, organizationId: orgId }, select: { id: true, name: true },
    }) : null;
    signal.throwIfAborted();
    await this.configEtagCache.invalidateForPublication(orgId, screenId);
    signal.throwIfAborted();
    if (generation !== this.widgetPluginRefreshGeneration || !this.server || !this.rootServer)
      throw new Error('Publication notification relay was disposed');
    // The device performs its ordinary guarded config read. Later emergency,
    // schedule or manual changes remain authoritative at that read.
    this.server.to(screenRoom(screenId)).emit('config:updated', { screenId });
    this.rootServer.of('/dashboard').to(orgStatusRoom(orgId)).emit('screen:content', {
      screenId, currentPlaylistId: screen.currentPlaylistId, currentPlaylistName: playlist?.name ?? null,
    });
  }

  private async signAndEmitContent(
    screenId: string,
    payload: ScreenContentPayload,
  ): Promise<void> {
    // Perf 3.6 — drop the per-screen config-ETag fast-path entry BEFORE the
    // event reaches the player: `content:updated` either applies new content
    // or prompts a conditional refetch, and a not-yet-invalidated entry
    // would answer that refetch with a stale 304. invalidateScreen never
    // throws (a lost DEL is logged and bounded by the 15-min entry TTL).
    if (this.configEtagCache) {
      await this.configEtagCache.invalidateScreen(screenId);
    }
    let outgoing: ScreenContentPayload = payload;
    if (this.payloadSigner) {
      try {
        outgoing = await this.payloadSigner.signPayload(payload);
      } catch (err) {
        const e = err instanceof Error ? err : new Error(String(err));
        this.logger.error(
          'content:updated sign failed for screen ' + screenId + ': ' + e.message,
          e.stack,
        );
      }
    }
    this.server
      .to(screenRoom(screenId))
      .emit('content:updated', { screenId, payload: outgoing });
  }

  /** Committed catalogue writes refresh only this tenant's authenticated devices. */
  private async refreshWidgetPlugins(orgId: string): Promise<void> {
    const generation = this.widgetPluginRefreshGeneration;
    // Capture-before-resolve epoch semantics also protect offline/reconnecting screens.
    await this.configEtagCache?.bumpOrgEpoch(orgId);
    if (generation !== this.widgetPluginRefreshGeneration) return;
    const [screens, tiles] = await Promise.all([
      this.screenRepo.find({
        where: { organizationId: orgId, status: ScreenStatus.ONLINE },
        select: { id: true },
      }),
      this.tileRepo.find({
        where: { organizationId: orgId, status: 'online' },
        select: { videoWallId: true },
      }),
    ]);
    if (generation !== this.widgetPluginRefreshGeneration) return;
    for (const screen of screens) this.emitConfigUpdated(screen.id);
    for (const wallId of new Set(tiles.map(tile => tile.videoWallId))) {
      this.emitConfigUpdatedToWall(wallId);
    }
  }

  emitConfigUpdated(screenId: string): void {
    const generation = this.widgetPluginRefreshGeneration;
    // Perf 3.6 — same invalidate-then-emit ordering as signAndEmitContent:
    // the player's `config:updated` handler refetches CONDITIONALLY
    // (If-None-Match), so the fast-path entry must be gone before the nudge
    // lands. Without the cache bound (test rigs) the emit stays synchronous.
    if (!this.configEtagCache) {
      this.server.to(screenRoom(screenId)).emit('config:updated', { screenId });
      return;
    }
    void this.configEtagCache.invalidateScreen(screenId).then(() => {
      if (generation !== this.widgetPluginRefreshGeneration) return;
      this.server.to(screenRoom(screenId)).emit('config:updated', { screenId });
    }).catch((error: unknown) => {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('Player config invalidation failed', err.stack);
    });
  }

  /**
   * Video-wall full fork (follow-up F1) — fan a `config:updated` out to every
   * device joined to `videoWallRoom(videoWallId)`. Wall-native TILES join ONLY
   * that room at connect ({@link handleTileConnect}), so this is THE push path
   * that reaches a wall's panels after a wall edit / delete / bound-playlist
   * change; a tile's handler refetches via `GET /v1/player/tile/config`.
   * Emitting to an empty room is a harmless no-op.
   *
   * The payload carries `videoWallId` (not `screenId`): the player only uses
   * the event as a refetch trigger, and each device's own token routes the
   * follow-up config fetch. The player's `config:updated` handler refetches
   * CONDITIONALLY (ETag / If-None-Match → 304 keeps the current DOM untouched),
   * so we reuse the event name the player already handles idempotently instead
   * of minting a tile-only event.
   */
  emitConfigUpdatedToWall(videoWallId: string): void {
    this.server
      .to(videoWallRoom(videoWallId))
      .emit('config:updated', { videoWallId });
  }

  /**
   * Phase 8 — fan a `videowall:tick` out to every tile of a video wall
   * (the `videowall:<id>` room). Carries the authoritative server clock plus
   * the expected per-zone playback position so panels resync any zone that
   * has drifted. A single emit; the socket.io Redis adapter delivers it to
   * every joined tile across all replicas. Additive — players that predate
   * Phase 8 ignore the event.
   */
  emitVideoWallTick(videoWallId: string, tick: VideoWallTick): void {
    this.server.to(videoWallRoom(videoWallId)).emit(VIDEOWALL_TICK_EVENT, tick);
  }

  /**
   * Forcibly disconnect the player socket bound to `screenId`, after first
   * notifying the client with a `pairing:revoked` event so it can wipe local
   * state and return to the pairing screen immediately rather than spinning
   * on auto-reconnect with a now-invalid token.
   *
   * `reason` lands in the audit log and is forwarded to the player so the UI
   * can surface a context-appropriate message.
   *
   * Multi-replica safe: the `pairing:revoked` event is ALWAYS broadcast to
   * `screenRoom(screenId)` so the socket.io Redis adapter delivers it to the
   * player even when the device is connected to a DIFFERENT api node — the
   * player tears down regardless of which replica handled the revoke. The
   * local `disconnect(true)` is a best-effort extra: only the node that owns
   * the live socket handle can force-close the TCP connection immediately;
   * other nodes rely on the player acting on the broadcast event (it stops
   * reconnecting once its token is invalid). The return value reports whether
   * THIS node held the live socket (so callers can log node-locality); the
   * lock is cleared at the DB layer regardless of the boolean.
   */
  kickPlayerSocket(
    screenId: string,
    reason: 'pairing_revoked' | 'unlocked' | 'rotated' | 'released',
  ): boolean {
    // Cross-replica delivery first — independent of whether this node owns
    // the socket. This is the line that makes pairing-revoke work under
    // `replicas > 1`.
    this.emitToScreen(screenId, 'pairing:revoked', { screenId, reason });

    const socket = this.playerSockets.get(screenId);
    if (!socket) {
      this.logger.log(
        'kickPlayerSocket: pairing:revoked broadcast for screen ' +
          screenId +
          ' (reason=' +
          reason +
          '); no live socket on this node',
      );
      return false;
    }
    this.playerSockets.delete(screenId);
    try {
      socket.disconnect(true);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'kickPlayerSocket: disconnect threw for screen ' + screenId + ': ' + err.message,
      );
    }
    this.logger.log(
      'event=screen_socket_kicked screen_id=' + screenId + ' reason=' + reason,
    );
    return true;
  }

  emitStatus(orgId: string, update: StatusUpdateEvent): void {
    const room = orgStatusRoom(orgId);
    this.server.to(room).emit('screen:status', update);
    // Cross-namespace fan-out (Decision #55): web clients listen on /dashboard,
    // not /screens. Socket.IO rooms are per-namespace, so a second emit through
    // the root server reaches the dashboard listeners joined to the same room.
    if (this.rootServer) {
      this.rootServer.of('/dashboard').to(room).emit('screen:status', update);
    }
  }

  /**
   * Video-wall full fork (follow-up F2) — the TILE analogue of
   * {@link emitStatus}. Broadcast a tile's presence change (connect /
   * heartbeat / disconnect) to the org's status room on both the `/screens`
   * namespace and, via the root server, the `/dashboard` namespace web
   * clients actually listen on — the exact same dual-namespace fan-out as
   * `screen:status`, so the wall editor's tile inspector badge and "awaiting
   * pairing" chip update live. Org-scoped by room: only members of
   * `orgStatusRoom(orgId)` ever receive it (tenant isolation).
   */
  emitTileStatus(orgId: string, update: TileStatusEvent): void {
    const room = orgStatusRoom(orgId);
    this.server.to(room).emit(TILE_STATUS_EVENT, update);
    if (this.rootServer) {
      this.rootServer.of('/dashboard').to(room).emit(TILE_STATUS_EVENT, update);
    }
  }

  /**
   * Feature 5 — screen↔playlist live sync to the dashboard. Tell every
   * dashboard client in this org that a screen's playlist binding changed
   * (assigned / renamed / unassigned) so the screens list, detail card, and
   * By-playlist filter update without a refetch. Mirrors the cross-namespace
   * fan-out in {@link emitStatus}: dashboard clients live on `/dashboard`,
   * and Socket.IO rooms are per-namespace, so the emit goes through the root
   * server's `/dashboard` namespace into the same `orgStatusRoom(orgId)`.
   *
   * Additive — the player-facing `content:updated` emits are untouched. A
   * strict no-op when the root server isn't wired yet (init race) so the
   * fire-and-forget caller never sees a throw.
   */
  emitScreenContent(orgId: string, update: ScreenContentUpdate): void {
    if (!this.rootServer) return;
    this.rootServer
      .of('/dashboard')
      .to(orgStatusRoom(orgId))
      .emit('screen:content', update);
  }

  /**
   * Phase 6c — editor presence / external-update awareness. Broadcast a
   * typed `entity:updated` to every dashboard client in the editing user's
   * org room, so an open editor (composer / designer) referencing the same
   * (kind, id) can react to a change made elsewhere. Mirrors the
   * cross-namespace fan-out in {@link emitStatus}: dashboard clients live on
   * `/dashboard`, and Socket.IO rooms are per-namespace, so the emit goes
   * through the root server's `/dashboard` namespace into the same
   * `orgStatusRoom`. A no-op when the root server isn't wired yet (init
   * race) — never throws into the fire-and-forget caller.
   */
  emitEntityUpdated(orgId: string, update: EditorEntityUpdate): void {
    if (!this.rootServer) return;
    this.rootServer
      .of('/dashboard')
      .to(orgStatusRoom(orgId))
      .emit(EDITOR_ENTITY_UPDATED_EVENT, update);
  }

  /**
   * Interactive-kiosk layer — fan a live kiosk-activity event out to dashboard
   * clients in the org so operators see interactions (taps, orders, queue
   * calls) in real time. Cross-namespace fan-out through the root server's
   * `/dashboard` namespace into `orgStatusRoom(orgId)`, mirroring
   * {@link emitScreenContent}. A no-op when the root server isn't wired yet —
   * never throws into the fire-and-forget caller.
   */
  emitKioskActivity(orgId: string, event: KioskActivityEvent): void {
    if (!this.rootServer) return;
    this.rootServer
      .of('/dashboard')
      .to(orgStatusRoom(orgId))
      .emit(KIOSK_ACTIVITY_EVENT, event);
  }

  /**
   * Resolve an acting user's display name into an {@link EditorEntityActor}
   * for the Phase 6c `entity:updated` payload. Reuses the same best-effort,
   * non-throwing resolver as the preview-presence "Already live by …" hint
   * (a DB hiccup yields a generic fallback rather than failing the emit).
   * The {@link PreviewBusyDesigner} it returns is structurally an
   * `EditorEntityActor` ({ userId, name }).
   */
  async resolveActorName(userId: string): Promise<EditorEntityActor> {
    return this.resolveDesignerName(userId);
  }

  // ---- Internal helpers ----

  private requireDesigner(client: Socket): DesignerSocketData | null {
    if (client.data['role'] !== 'designer') return null;
    const data = client.data['designer'] as DesignerSocketData | undefined;
    return data ?? null;
  }

  private requirePlayer(client: Socket): PlayerSocketData | null {
    if (client.data['role'] !== 'player') return null;
    const data = client.data['player'] as PlayerSocketData | undefined;
    return data ?? null;
  }

  private emitPreviewError(
    client: Socket,
    code: PreviewErrorCode,
    message: string,
    busyDesigner?: PreviewBusyDesigner,
  ): void {
    const payload: PreviewErrorPayload = { code, message };
    if (busyDesigner) {
      payload.busyDesigner = busyDesigner;
    }
    this.safeEmit(client, 'preview:error', payload);
  }

  /**
   * Deliver an event to the player socket(s) bound to a screen. Broadcasts to
   * `screenRoom(screenId)` rather than a stored in-process socket handle, so
   * the socket.io Redis adapter reaches the player even when it is connected
   * to a DIFFERENT replica (multi-replica safe). A screen hosts at most one
   * live socket at a time, so this targets exactly that device. A no-op on
   * the wire when the screen is offline (no room members).
   */
  private emitToScreen(screenId: string, event: string, payload: unknown): void {
    try {
      this.server.to(screenRoom(screenId)).emit(event, payload);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'WS emit to screen ' + screenId + ' failed event=' + event + ': ' + err.message,
      );
    }
  }

  /**
   * Cross-replica presence check for a screen's player socket. Asks the
   * (Redis-adapter-aware) namespace whether `screenRoom(screenId)` has any
   * member on ANY node, so the `preview:offer` SCREEN_OFFLINE gate is correct
   * even when the device is paired to a different replica than the designer.
   * Falls back to the local map on an adapter error so a single-replica
   * deployment (or a transient Redis hiccup) still answers correctly.
   */
  private async isScreenSocketPresent(screenId: string): Promise<boolean> {
    try {
      const sockets = await this.server.in(screenRoom(screenId)).fetchSockets();
      return sockets.length > 0;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'isScreenSocketPresent: adapter lookup failed for screen ' +
          screenId +
          ', falling back to local map: ' +
          err.message,
      );
      return this.playerSockets.has(screenId);
    }
  }

  /**
   * Deliver an event to every connected tab of a designer. Broadcasts to
   * `designerRoom(userId)` rather than iterating an in-process socket set, so
   * the socket.io Redis adapter fans it out to tabs on ANY replica
   * (multi-replica safe). A no-op-on-the-wire when the user has no live tab
   * (Socket.IO simply has no room members to deliver to).
   */
  private emitToDesigner(userId: string, event: string, payload: unknown): void {
    try {
      this.server.to(designerRoom(userId)).emit(event, payload);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'WS emit to designer ' + userId + ' failed event=' + event + ': ' + err.message,
      );
    }
  }

  /**
   * Resolve a designer's display name for cross-app presence + the
   * "Already live by …" hint. Returns a best-effort fallback rather than
   * throwing — presence is a UX nicety; an api-side DB hiccup must not
   * cascade into a failed offer/end.
   */
  private async resolveDesignerName(
    userId: string,
  ): Promise<PreviewBusyDesigner> {
    try {
      const user = await this.users.findById(userId);
      const name = (user.firstName + ' ' + user.lastName).trim();
      return { userId, name: name.length > 0 ? name : userId };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Failed to resolve designer display name for ' + userId + ': ' + err.message,
      );
      return { userId, name: userId };
    }
  }

  /**
   * Session 7.2 Track C — fan a `preview:status-changed` event out to
   * every dashboard client in the org. Tenant-isolated: the dashboard
   * gateway scopes the emit to the `org:{orgId}` room.
   */
  private broadcastPreviewStatus(
    orgId: string,
    screenId: string,
    status: 'live' | 'idle',
    designer?: PreviewBusyDesigner,
  ): void {
    const payload: {
      screenId: string;
      status: 'live' | 'idle';
      designer?: PreviewBusyDesigner;
    } = { screenId, status };
    if (designer) {
      payload.designer = designer;
    }
    this.dashboardGateway.emitPreviewStatusChanged(orgId, payload);
  }

  private safeEmit(socket: Socket, event: string, payload: unknown): void {
    try {
      socket.emit(event, payload);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'WS emit failed event=' + event + ' socket=' + socket.id + ': ' + err.message,
      );
    }
  }

  private broadcastPreviewEnd(screenId: string, designerUserId: string): void {
    this.emitToScreen(screenId, 'preview:end-from-server', { screenId });
    this.emitToDesigner(designerUserId, 'preview:end-from-server', { screenId });

    // Track C — also flip dashboard tiles back to idle for this screen.
    // The expiry callback doesn't carry orgId so we look it up from the
    // screen repo. Best-effort: a DB hiccup must not throw out of an
    // event-emitter callback.
    this.screenRepo
      .findOne({ where: { id: screenId } })
      .then((screen) => {
        if (!screen) return;
        this.broadcastPreviewStatus(screen.organizationId, screenId, 'idle');
      })
      .catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'broadcastPreviewEnd: failed to resolve org for screen ' +
            screenId +
            ': ' +
            err.message,
        );
      });
  }

  private validateOfferPayload(
    payload: PreviewOfferPayload | undefined,
  ): PreviewOfferPayload | null {
    if (!payload || typeof payload !== 'object') return null;
    if (typeof payload.screenId !== 'string' || !isUUID(payload.screenId)) return null;
    if (typeof payload.sdp !== 'string' || payload.sdp.length === 0) return null;
    return { screenId: payload.screenId, sdp: payload.sdp };
  }

  private validateAnswerPayload(
    payload: PreviewAnswerPayload | undefined,
  ): PreviewAnswerPayload | null {
    if (!payload || typeof payload !== 'object') return null;
    if (typeof payload.screenId !== 'string' || !isUUID(payload.screenId)) return null;
    if (typeof payload.sdp !== 'string' || payload.sdp.length === 0) return null;
    return { screenId: payload.screenId, sdp: payload.sdp };
  }

  private validateIcePayload(
    payload: PreviewIcePayload | undefined,
  ): PreviewIcePayload | null {
    if (!payload || typeof payload !== 'object') return null;
    if (typeof payload.screenId !== 'string' || !isUUID(payload.screenId)) return null;
    if (!payload.candidate || typeof payload.candidate !== 'object') return null;
    return { screenId: payload.screenId, candidate: payload.candidate };
  }

  private validateEndPayload(
    payload: PreviewEndPayload | undefined,
  ): PreviewEndPayload | null {
    if (!payload || typeof payload !== 'object') return null;
    if (typeof payload.screenId !== 'string' || !isUUID(payload.screenId)) return null;
    return { screenId: payload.screenId };
  }
}

const KIOSK_INPUT_ACTIONS: readonly ScreenInputAction[] = [
  'session:start',
  'session:end',
  'tap',
  'navigate',
  'order:update',
  'order:submit',
  'queue:call',
  'custom',
];

/**
 * Validate + normalize an inbound `kiosk:event` envelope. Returns null for any
 * malformed payload (so the handler acks `accepted:false`) and strips the
 * envelope down to the known fields — the screen id is NEVER read off the wire,
 * it comes from the socket-bound token.
 */
function validateInputEnvelope(
  payload: ScreenInputEnvelope | undefined,
): ScreenInputEnvelope | null {
  if (!payload || typeof payload !== 'object') return null;
  const event = payload.event as ScreenInputEvent | undefined;
  if (!event || typeof event !== 'object') return null;
  if (
    typeof event.action !== 'string' ||
    !KIOSK_INPUT_ACTIONS.includes(event.action as ScreenInputAction)
  ) {
    return null;
  }
  const normalizedEvent: ScreenInputEvent = { action: event.action };
  if (typeof event.sourceId === 'string') normalizedEvent.sourceId = event.sourceId;
  if (event.data && typeof event.data === 'object') normalizedEvent.data = event.data;
  if (typeof event.correlationId === 'string') {
    normalizedEvent.correlationId = event.correlationId;
  }
  return {
    event: normalizedEvent,
    clientTs:
      typeof payload.clientTs === 'string'
        ? payload.clientTs
        : new Date().toISOString(),
  };
}

function extractBearer(client: Socket): string | null {
  const auth = client.handshake.auth as { token?: unknown } | undefined;
  if (auth && typeof auth.token === 'string' && auth.token.length > 0) {
    return auth.token;
  }
  const header = client.handshake.headers.authorization;
  if (typeof header === 'string') {
    const [scheme, token] = header.split(' ');
    if (scheme === 'Bearer' && token && token.length > 0) {
      return token;
    }
  }
  const query = client.handshake.query['token'];
  if (typeof query === 'string' && query.length > 0) {
    return query;
  }
  return null;
}

function extractScreenSlug(client: Socket): string | null {
  const auth = client.handshake.auth as
    | { [SCREEN_SLUG_AUTH_FIELD]?: unknown }
    | undefined;
  const fromAuth = auth?.[SCREEN_SLUG_AUTH_FIELD];
  if (typeof fromAuth === 'string' && fromAuth.trim().length > 0) {
    return fromAuth.trim();
  }
  const header = client.handshake.headers[SCREEN_SLUG_HEADER];
  if (typeof header === 'string' && header.trim().length > 0) {
    return header.trim();
  }
  if (Array.isArray(header) && typeof header[0] === 'string' && header[0].trim().length > 0) {
    return header[0].trim();
  }
  return null;
}

function extractOrgId(client: Socket): string | null {
  const auth = client.handshake.auth as { orgId?: unknown } | undefined;
  if (auth && typeof auth.orgId === 'string' && auth.orgId.length > 0) {
    return auth.orgId;
  }
  const header = client.handshake.headers['x-org-id'];
  if (typeof header === 'string' && header.length > 0) {
    return header;
  }
  if (Array.isArray(header) && typeof header[0] === 'string') {
    return header[0];
  }
  const query = client.handshake.query['orgId'];
  if (typeof query === 'string' && query.length > 0) {
    return query;
  }
  return null;
}

function readDeclaredRole(client: Socket): SocketRole | null {
  const auth = client.handshake.auth as { role?: unknown } | undefined;
  if (auth && typeof auth.role === 'string') {
    if (auth.role === 'designer' || auth.role === 'player') {
      return auth.role;
    }
  }
  const headerRole = client.handshake.headers['x-sc-role'];
  if (typeof headerRole === 'string') {
    if (headerRole === 'designer' || headerRole === 'player') {
      return headerRole;
    }
  }
  return null;
}

function hasEditorRole(role: OrgRole): boolean {
  return (
    role === OrgRole.OWNER ||
    role === OrgRole.ADMIN ||
    role === OrgRole.EDITOR
  );
}

function describeClient(client: Socket): string {
  const ip = client.handshake.address;
  const ua =
    (client.handshake.headers['user-agent'] as string | undefined) ?? 'unknown';
  return 'ip=' + ip + ' ua="' + ua + '"';
}

/**
 * Why a live DESIGNER socket was refused / revoked. Server-side log field only;
 * the wire always carries the fixed {@link SESSION_REVOKED_EVENT} reason so this
 * can never become an account-state oracle. Parallels the dashboard gateway's
 * own reason set (a separate file-local copy — no cross-gateway coupling).
 */
type RevocationReason =
  | 'user-not-found'
  | 'user-deleted'
  | 'user-disabled'
  | 'token-version-mismatch'
  | 'session-revoked';

/**
 * Fixed wire payload emitted to a designer socket immediately before it is
 * dropped for revocation, so the web app can clear its session instead of
 * entering a reconnect loop. Identical to the dashboard gateway's event name so
 * a single client handler covers both namespaces.
 */
const SESSION_REVOKED_EVENT = 'auth:session-revoked';

/**
 * The revocation predicate shared by the designer connect gate and the periodic
 * sweep, so the two can never drift. Mirrors `JwtStrategy.validate` and the
 * dashboard gateway exactly:
 *   - no row            → revoked ('user-not-found'). An ABSENT state is always
 *                         a denial — callers must not substitute a default.
 *   - `deletedAt` set   → revoked (account tombstoned / anonymised).
 *   - `disabledAt` set  → revoked (platform ban).
 *   - version mismatch  → revoked (password reset / 2FA disable bumped the
 *                         generation). A legacy token is normalised to 0 by the
 *                         caller, so the rollout never mass-disconnects.
 * Returns `null` only when the session is fully valid.
 */
function revocationReason(
  state: UserAuthState | undefined,
  claimedTokenVersion: number,
): RevocationReason | null {
  if (!state) {
    return 'user-not-found';
  }
  if (state.deletedAt) {
    return 'user-deleted';
  }
  if (state.disabledAt) {
    return 'user-disabled';
  }
  if (claimedTokenVersion !== (state.tokenVersion ?? 0)) {
    return 'token-version-mismatch';
  }
  return null;
}
