import {
  forwardRef,
  Inject,
  Logger,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Namespace, Server, Socket } from 'socket.io';
import { isUUID } from 'class-validator';
import * as jwt from 'jsonwebtoken';
import type { Redis } from 'ioredis';
import type { JWTPayload } from '@vewport/shared-types';
import { buildCorsOriginValidator } from '../../../common/cors.helper';
import type { EnvConfig } from '../../../config/app.config';
import {
  ALERTS_CHANGED_CHANNEL,
  MEDIA_STATUS_CHANNEL,
  REDIS_CLIENT,
  SCREEN_NOW_PLAYING_CHANNEL,
  SESSION_REVOCATION_CHANNEL,
  type AlertsChangedMessage,
  type MediaStatusMessage,
  type ScreenNowPlayingEvent,
  type ScreenNowPlayingMessage,
  type SessionRevocationMessage,
} from '../../../redis/redis.constants';
import { OrganizationsService } from '../../organizations/organizations.service';
import {
  UsersService,
  type UserAuthState,
} from '../../users/users.service';
import { orgStatusRoom } from './screen-room.util';

// Decorator-time evaluation: `@WebSocketGateway` runs at class-definition
// time, before NestJS bootstraps `ConfigService`, so we read the
// `CORS_ORIGINS` env var directly here. This is acceptable because the
// allowlist is set at deploy time (env var, immutable for the process
// lifetime) — runtime-mutable allowlists aren't a requirement we have.
// Tests can override by mutating `process.env.CORS_ORIGINS` before
// importing the module under test.
const dashboardCorsOriginValidator = buildCorsOriginValidator(
  process.env['CORS_ORIGINS'],
);

interface DashboardSocketData {
  userId: string;
  orgId: string;
  /**
   * The `tokenVersion` claim carried by the JWT this socket handshook with,
   * normalised to 0 when absent (a token minted before the claim existed —
   * same treatment as `JwtStrategy.validate`). Retained so the periodic
   * revocation sweep can re-compare it against the live user row WITHOUT
   * re-parsing (or, worse, retaining) the raw token: the token itself is never
   * stored on the socket.
   */
  tokenVersion: number;
  /**
   * The `sid` (refresh-token row id) claim, when present. Lets a PER-SESSION
   * revoke ("sign out this device" / "sign out other devices") target exactly
   * the right socket over {@link SESSION_REVOCATION_CHANNEL} — those revokes do
   * NOT bump `tokenVersion` (that would nuke the caller's own kept sessions), so
   * the sweep cannot see them and the `sid` is the only handle that can. Absent
   * for a token minted before the claim existed: such a socket cannot prove
   * which session it is, so a `exceptSessionId` (spare-one) eviction drops it
   * rather than sparing it.
   */
  sessionId?: string;
}

/**
 * Why a live dashboard socket can be revoked mid-connection. Emitted to the
 * client as an opaque code before the disconnect — it tells the tab to stop
 * reconnecting and bounce to login. Server-side only as a log field; the wire
 * payload is the constant {@link SESSION_REVOKED_EVENT} reason below, so the
 * client learns nothing it did not already know about its own account.
 */
type RevocationReason =
  | 'user-not-found'
  | 'user-deleted'
  | 'user-disabled'
  | 'token-version-mismatch'
  // The identity is still valid, but the user was REMOVED from the org whose
  // realtime room this socket is joined to. Membership removal does NOT bump
  // `tokenVersion` (that would nuke the user's other, still-valid sessions), so
  // the identity predicate above can never see it — the sweep re-checks
  // membership separately and drops the socket with this reason. Keyed on
  // `socket.data.orgId`, not on the user row, so it stays out of
  // `revocationReason` (which is identity-only).
  | 'membership-revoked'
  // A per-session revoke pushed over SESSION_REVOCATION_CHANNEL (sign out this /
  // other devices, or an account-wide revoke). Distinct from the sweep reasons
  // above so logs say which mechanism dropped the socket.
  | 'session-revoked';

/**
 * Emitted to a socket immediately before it is dropped for revocation, so the
 * web app can clear its session and redirect instead of entering a reconnect
 * loop against an account that will never be admitted again. The payload is a
 * FIXED string for every {@link RevocationReason} — the specific reason stays
 * in server logs, so this event can never become an account-state oracle.
 */
const SESSION_REVOKED_EVENT = 'auth:session-revoked';

/**
 * `/dashboard` namespace. Web clients (authenticated via JWT + X-Org-Id)
 * subscribe here to receive `screen:status` broadcasts for every screen in
 * their active organization. Listener-only — no @SubscribeMessage handlers.
 */
@WebSocketGateway({
  namespace: '/dashboard',
  cors: {
    origin: dashboardCorsOriginValidator,
    credentials: true,
  },
})
export class DashboardGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy
{
  private readonly logger = new Logger(DashboardGateway.name);
  private readonly jwtSecret: string;
  /** Dedicated subscriber connection — ioredis can't mix SUBSCRIBE with commands. */
  private subscriber: Redis | null = null;

  /**
   * How often live dashboard sockets are re-checked against the user table.
   *
   * A WebSocket authenticates ONCE at handshake and then lives for hours, so
   * without this sweep a ban / deletion / password-reset only takes effect on
   * the socket's next reconnect — i.e. never, for a tab left open. 60s bounds
   * the post-revocation exposure of an already-connected tab to one minute,
   * which matches the practical exposure of the HTTP path (an idle tab issues
   * no request, so its next DB re-validation is also "whenever it next acts").
   *
   * Cost is one batched query per replica per tick, keyed by DISTINCT userId —
   * a replica holding 500 sockets across 200 users runs 1 query/minute, not
   * 500. Shortening it buys little (revocation is not a race against a
   * millisecond-scale attacker); lengthening it past the access-token lifetime
   * would make expiry, not revocation, the binding control.
   */
  private static readonly REVOCATION_SWEEP_INTERVAL_MS = 60 * 1000;

  /**
   * How many CONSECUTIVE failed sweeps are tolerated before the gateway drops
   * every live socket.
   *
   * The connect path fails closed unconditionally. The sweep cannot: mass-
   * disconnecting on a single transient DB blip produces a reconnect storm
   * whose every retry issues two more queries against the already-struggling
   * database — the check would amplify the outage it is reacting to. So one
   * failed tick is tolerated (sockets are listener-only, and every action they
   * could motivate still re-validates over HTTP), but a check that stays
   * unavailable for 3 ticks (~3min) is no longer "momentary": at that point we
   * can no longer assert these sessions are live, and we fail closed.
   */
  private static readonly MAX_CONSECUTIVE_SWEEP_FAILURES = 3;

  /**
   * Resolved `/dashboard` namespace, captured in {@link afterInit}. The sweep
   * iterates `namespace.sockets`, which holds only the sockets local to THIS
   * replica — exactly right, since each replica sweeps the sockets whose
   * handles it owns and only the owning node can actually disconnect them.
   */
  private namespace: Namespace | null = null;

  /** Handle for the periodic revocation sweep; cleared in onModuleDestroy. */
  private revocationSweepTimer: NodeJS.Timeout | null = null;

  /** Consecutive {@link sweepRevokedSockets} failures; reset on any success. */
  private consecutiveSweepFailures = 0;

  @WebSocketServer()
  server!: Server;

  constructor(
    config: ConfigService<EnvConfig, true>,
    @Inject(forwardRef(() => OrganizationsService))
    private readonly organizations: OrganizationsService,
    @Inject(REDIS_CLIENT)
    private readonly redis: Redis,
    @Inject(forwardRef(() => UsersService))
    private readonly users: UsersService,
  ) {
    this.jwtSecret = config.get('JWT_SECRET', { infer: true });
  }

  afterInit(target: Server | Namespace): void {
    const namespace: Namespace =
      (target as Namespace).name !== undefined
        ? (target as Namespace)
        : (target as Server).of('/dashboard');

    this.namespace = namespace;

    namespace.use((socket, next) => {
      this.authenticateSocket(socket).then(
        () => next(),
        (err: unknown) => next(err instanceof Error ? err : new Error(String(err))),
      );
    });
    this.logger.log('Dashboard namespace auth middleware installed');

    // Periodic revocation sweep. A socket authenticated at connect time must
    // not outlive a LATER ban / deletion / tokenVersion bump, so re-check every
    // live socket against the user table on an interval. Idempotent — clear any
    // prior handle first so a double afterInit can never leak two timers.
    if (this.revocationSweepTimer) {
      clearInterval(this.revocationSweepTimer);
    }
    this.revocationSweepTimer = setInterval(() => {
      // The sweep swallows its own failures; this catch only exists so an
      // unforeseen throw can never kill the interval (leaving sockets
      // permanently unchecked).
      void this.sweepRevokedSockets().catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'Dashboard revocation sweep threw unexpectedly: ' + err.message,
          err.stack,
        );
      });
    }, DashboardGateway.REVOCATION_SWEEP_INTERVAL_MS);
    // Never hold the event loop open on shutdown (mirrors the screens gateway's
    // replay sweep) — this is what keeps the timer from hanging Jest.
    this.revocationSweepTimer.unref();

    // Media-pipeline status bridge: the worker publishes READY/FAILED flips
    // on a Redis channel (module-cycle-free seam); forward each to the org's
    // dashboard room so the media grid updates without polling. The
    // now-playing and alerts channels ride the SAME subscriber: the HTTP
    // heartbeat endpoint (PlayerApiModule) and AlertsService must not inject
    // this (unexported) gateway, so they publish and we forward.
    this.subscriber = this.redis.duplicate();
    this.subscriber.on('error', (err: Error) => {
      this.logger.warn('media:status subscriber error: ' + err.message);
    });
    this.subscriber
      .subscribe(
        MEDIA_STATUS_CHANNEL,
        SESSION_REVOCATION_CHANNEL,
        SCREEN_NOW_PLAYING_CHANNEL,
        ALERTS_CHANGED_CHANNEL,
      )
      .catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'dashboard subscriber subscribe failed: ' + err.message,
          err.stack,
        );
      });
    this.subscriber.on('message', (channel: string, raw: string) => {
      if (channel === MEDIA_STATUS_CHANNEL) {
        try {
          const message = JSON.parse(raw) as MediaStatusMessage;
          if (!message.orgId || !message.mediaId) return;
          this.emitMediaStatusChanged(message.orgId, {
            mediaId: message.mediaId,
            status: message.status,
          });
        } catch {
          this.logger.warn('Dropping malformed media:status message');
        }
        return;
      }
      if (channel === SCREEN_NOW_PLAYING_CHANNEL) {
        try {
          const message = JSON.parse(raw) as ScreenNowPlayingMessage;
          if (!message.orgId || !message.event || !message.event.screenId) {
            return;
          }
          this.emitScreenNowPlaying(message.orgId, message.event);
        } catch {
          this.logger.warn('Dropping malformed screen:now-playing message');
        }
        return;
      }
      if (channel === ALERTS_CHANGED_CHANNEL) {
        try {
          const message = JSON.parse(raw) as AlertsChangedMessage;
          if (!message.orgId || typeof message.orgId !== 'string') return;
          this.emitAlertsChanged(message.orgId);
        } catch {
          this.logger.warn('Dropping malformed alerts:changed message');
        }
        return;
      }
      if (channel === SESSION_REVOCATION_CHANNEL) {
        try {
          const message = JSON.parse(raw) as SessionRevocationMessage;
          if (!message.userId || typeof message.userId !== 'string') return;
          this.evictRevokedSessions(message);
        } catch {
          this.logger.warn('Dropping malformed session-revocation message');
        }
        return;
      }
    });
  }

  /**
   * Drop the live dashboard socket(s) a per-session revoke just invalidated.
   * Runs on EVERY replica (each closes only the sockets it holds), so a revoke
   * handled on another node still reaches the socket here.
   *
   * Selector semantics mirror {@link SessionRevocationMessage}:
   *   - `sessionId`       → drop only the socket whose `sid` matches.
   *   - `exceptSessionId` → drop every socket EXCEPT the one whose `sid` matches;
   *                         a socket that cannot prove its session (no `sid`) is
   *                         dropped, not spared — it might be the ejected one.
   *   - neither           → drop every socket this user holds.
   *
   * A per-session revoke deliberately does not bump `tokenVersion`, so the
   * periodic sweep cannot see it; this is the ONLY thing that closes the
   * realtime channel for that session before its access token expires.
   */
  private evictRevokedSessions(message: SessionRevocationMessage): void {
    const namespace = this.namespace;
    if (!namespace) return;

    let dropped = 0;
    for (const socket of namespace.sockets.values()) {
      const data = socket.data['dashboard'] as DashboardSocketData | undefined;
      if (!data || data.userId !== message.userId) continue;

      let hit: boolean;
      if (message.sessionId !== undefined) {
        hit = data.sessionId === message.sessionId;
      } else if (message.exceptSessionId !== undefined) {
        // Spare only a socket that can PROVE it is the exempt session. An
        // unidentifiable socket (no sid) is dropped — it may be the very device
        // this revoke targets, and sparing it on a guess is the unsafe default.
        hit = data.sessionId !== message.exceptSessionId;
      } else {
        hit = true;
      }
      if (hit) {
        this.disconnectRevoked(socket, 'session-revoked', data.userId);
        dropped += 1;
      }
    }

    if (dropped > 0) {
      this.logger.log(
        'Session-revocation (' +
          message.reason +
          ') disconnected ' +
          String(dropped) +
          ' dashboard socket(s) for user ' +
          message.userId,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.revocationSweepTimer) {
      clearInterval(this.revocationSweepTimer);
      this.revocationSweepTimer = null;
    }
    if (this.subscriber) {
      try {
        await this.subscriber.quit();
      } catch {
        // Shutdown path — nothing useful to do with a quit failure.
      }
      this.subscriber = null;
    }
  }

  private async authenticateSocket(client: Socket): Promise<void> {
    const rawToken = extractBearer(client);
    if (!rawToken) {
      this.logger.warn(
        'Dashboard WS rejected (no token) from ' + describeClient(client),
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
        'Dashboard WS rejected (invalid JWT: ' + err.message + ') from ' + describeClient(client),
      );
      throw new Error('Unauthorized');
    }

    if (!payload.sub || typeof payload.sub !== 'string') {
      throw new Error('Unauthorized');
    }

    // Defence in depth against token-type confusion: a session access token
    // never carries `purpose`, and `JwtStrategy` rejects any HTTP token that
    // does. This gateway verifies the JWT with raw `jsonwebtoken`, so that HTTP
    // guard does not cover it — mirror the check here so a purpose-scoped token
    // (e.g. a pre-2FA challenge, or any future step-up token) can never open a
    // realtime socket even if it were ever minted with the session secret.
    if (payload.purpose !== undefined) {
      this.logger.warn(
        'Dashboard WS rejected (token carries a purpose claim: ' +
          String(payload.purpose) +
          ') from ' +
          describeClient(client),
      );
      throw new Error('Unauthorized');
    }

    const orgId = extractOrgId(client);
    if (!orgId) {
      this.logger.warn(
        'Dashboard WS rejected (no org id) from ' + describeClient(client),
      );
      throw new Error('Organization required');
    }
    if (!isUUID(orgId)) {
      throw new Error('Organization id must be a UUID');
    }

    // Revocation gate — the SAME three checks `JwtStrategy.validate` applies on
    // every HTTP request (row exists, not deleted, not disabled, tokenVersion
    // matches). Without this a banned or deleted account could still open a
    // fresh socket for the remaining lifetime of an already-minted access
    // token. Runs before the membership lookup so a revoked identity is refused
    // on identity grounds regardless of tenant.
    const claimedTokenVersion =
      typeof payload.tokenVersion === 'number' ? payload.tokenVersion : 0;
    let authState: UserAuthState | undefined;
    try {
      const states = await this.users.findAuthStateByIds([payload.sub]);
      authState = states.get(payload.sub);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      // Fail CLOSED: if the revocation check cannot be performed we do not know
      // whether this session is live, so we refuse it.
      this.logger.error(
        'Dashboard WS rejected (revocation check failed for user ' +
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
        'Dashboard WS rejected (' +
          revocation +
          ') for user ' +
          payload.sub +
          ' from ' +
          describeClient(client),
      );
      throw new Error('Unauthorized');
    }

    const membership = await this.organizations.findMembership(payload.sub, orgId);
    if (!membership) {
      this.logger.warn(
        'Dashboard WS rejected (no active membership for user ' +
          payload.sub +
          ' in org ' +
          orgId +
          ') from ' +
          describeClient(client),
      );
      throw new Error('Forbidden');
    }

    const data: DashboardSocketData = {
      userId: payload.sub,
      orgId,
      tokenVersion: claimedTokenVersion,
      sessionId: typeof payload.sid === 'string' ? payload.sid : undefined,
    };
    client.data['dashboard'] = data;
  }

  /**
   * Re-check every dashboard socket LOCAL to this replica against the user
   * table and drop the ones whose account has since been deleted, disabled, or
   * had its `tokenVersion` bumped.
   *
   * Cheap by construction: sockets are grouped by `userId` and the user rows
   * are fetched in ONE batched query, so cost scales with distinct connected
   * USERS, not with sockets. The per-socket comparison still uses each socket's
   * OWN `tokenVersion` claim, because two tabs of the same user may hold tokens
   * from different generations — a stale tab must be dropped even while its
   * freshly-re-authenticated sibling survives.
   *
   * Failure policy (see {@link MAX_CONSECUTIVE_SWEEP_FAILURES}): a failed query
   * skips the tick, and only a sustained failure escalates to dropping
   * everything. A SUCCESSFUL query whose result omits a user is unambiguous —
   * that row is gone — and fails closed immediately.
   *
   * Visible for testing.
   */
  private async sweepRevokedSockets(): Promise<void> {
    const namespace = this.namespace;
    if (!namespace) {
      return;
    }

    const socketsByUser = new Map<string, Socket[]>();
    for (const socket of namespace.sockets.values()) {
      const data = socket.data['dashboard'] as DashboardSocketData | undefined;
      if (!data) {
        // A connected socket with no auth data should be impossible (the
        // middleware populates it before 'connect' fires). If it happens we
        // cannot check it, so we fail closed rather than leave it running.
        this.logger.warn(
          'Dashboard revocation sweep dropping socket ' +
            socket.id +
            ' with no auth data',
        );
        this.disconnectRevoked(socket, 'user-not-found', null);
        continue;
      }
      const existing = socketsByUser.get(data.userId);
      if (existing) {
        existing.push(socket);
      } else {
        socketsByUser.set(data.userId, [socket]);
      }
    }

    if (socketsByUser.size === 0) {
      this.consecutiveSweepFailures = 0;
      return;
    }

    let states: Map<string, UserAuthState>;
    try {
      states = await this.users.findAuthStateByIds(
        Array.from(socketsByUser.keys()),
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.consecutiveSweepFailures += 1;
      this.logger.error(
        'Dashboard revocation sweep failed (' +
          String(this.consecutiveSweepFailures) +
          '/' +
          String(DashboardGateway.MAX_CONSECUTIVE_SWEEP_FAILURES) +
          ' consecutive): ' +
          err.message,
        err.stack,
      );
      if (
        this.consecutiveSweepFailures >=
        DashboardGateway.MAX_CONSECUTIVE_SWEEP_FAILURES
      ) {
        this.logger.error(
          'Dashboard revocation check unavailable for ' +
            String(this.consecutiveSweepFailures) +
            ' consecutive sweeps — failing closed and dropping all ' +
            String(namespace.sockets.size) +
            ' live dashboard sockets',
        );
        for (const sockets of socketsByUser.values()) {
          for (const socket of sockets) {
            this.disconnectRevoked(socket, 'user-not-found', null);
          }
        }
        this.consecutiveSweepFailures = 0;
      }
      return;
    }

    // Identity pass — drop every socket whose USER is gone/banned/reset, and
    // collect the survivors for the membership pass below. The success-reset of
    // `consecutiveSweepFailures` is deferred to the END of the tick so that a
    // membership-query failure (below) can fold into the same counter.
    let dropped = 0;
    const survivors: Socket[] = [];
    for (const [userId, sockets] of socketsByUser) {
      const state = states.get(userId);
      for (const socket of sockets) {
        const data = socket.data['dashboard'] as DashboardSocketData;
        const reason = revocationReason(state, data.tokenVersion);
        if (reason) {
          this.disconnectRevoked(socket, reason, userId);
          dropped += 1;
        } else {
          survivors.push(socket);
        }
      }
    }

    // Membership pass — a valid identity is not enough. Removing a user from an
    // org does NOT bump `tokenVersion`, so the identity pass keeps their socket
    // and they would keep receiving that org's realtime broadcasts. Re-verify
    // every SURVIVING socket's (userId, orgId) against active memberships in ONE
    // batched query keyed by the DISTINCT connected pairs (cost scales with
    // connected users, not sockets). A membership-query failure folds into the
    // same consecutive-failure counter and SKIPS the tick — a DB blip must not
    // mass-drop; the identity revocations already applied above still stand.
    if (survivors.length > 0) {
      const pairKeyOf = (d: DashboardSocketData): string =>
        d.userId + ':' + d.orgId;
      const distinctPairs = new Map<
        string,
        { userId: string; orgId: string }
      >();
      for (const socket of survivors) {
        const data = socket.data['dashboard'] as DashboardSocketData;
        distinctPairs.set(pairKeyOf(data), {
          userId: data.userId,
          orgId: data.orgId,
        });
      }

      let activeKeys: Set<string>;
      try {
        activeKeys = await this.organizations.findActiveMembershipKeys(
          Array.from(distinctPairs.values()),
        );
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.consecutiveSweepFailures += 1;
        this.logger.error(
          'Dashboard membership re-check failed (' +
            String(this.consecutiveSweepFailures) +
            '/' +
            String(DashboardGateway.MAX_CONSECUTIVE_SWEEP_FAILURES) +
            ' consecutive) — skipping the membership pass this tick: ' +
            err.message,
          err.stack,
        );
        return;
      }

      for (const socket of survivors) {
        const data = socket.data['dashboard'] as DashboardSocketData;
        if (!activeKeys.has(pairKeyOf(data))) {
          this.disconnectRevoked(socket, 'membership-revoked', data.userId);
          dropped += 1;
        }
      }
    }

    // Both the identity and membership checks completed this tick — healthy.
    this.consecutiveSweepFailures = 0;

    if (dropped > 0) {
      this.logger.log(
        'Dashboard revocation sweep disconnected ' +
          String(dropped) +
          ' socket(s) across ' +
          String(socketsByUser.size) +
          ' checked user(s)',
      );
    }
  }

  /**
   * Notify then forcibly drop a socket whose session is no longer valid. The
   * client is told ONLY that its session was revoked (a fixed string) — the
   * specific {@link RevocationReason} goes to the server log, never the wire,
   * so the event cannot be used to probe account state.
   */
  private disconnectRevoked(
    socket: Socket,
    reason: RevocationReason,
    userId: string | null,
  ): void {
    try {
      socket.emit(SESSION_REVOKED_EVENT, { reason: 'session-revoked' });
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      // A failed notify must never prevent the disconnect below — dropping the
      // socket is the security-relevant half.
      this.logger.warn(
        'Failed to notify socket ' + socket.id + ' of revocation: ' + err.message,
      );
    }
    this.logger.warn(
      'Dashboard socket ' +
        socket.id +
        ' disconnected by revocation sweep (reason=' +
        reason +
        ', user=' +
        (userId ?? 'unknown') +
        ')',
    );
    socket.disconnect(true);
  }

  async handleConnection(client: Socket): Promise<void> {
    const data = client.data['dashboard'] as DashboardSocketData | undefined;
    if (!data) {
      this.logger.warn(
        'Dashboard handleConnection fired without auth data (socket ' + client.id + ')',
      );
      client.disconnect(true);
      return;
    }
    await client.join(orgStatusRoom(data.orgId));
    this.logger.log(
      'Dashboard client connected (user ' +
        data.userId +
        ', org ' +
        data.orgId +
        ', socket ' +
        client.id +
        ')',
    );
  }

  handleDisconnect(client: Socket): void {
    const data = client.data['dashboard'] as DashboardSocketData | undefined;
    if (!data) {
      return;
    }
    this.logger.log(
      'Dashboard client disconnected (user ' +
        data.userId +
        ', org ' +
        data.orgId +
        ', socket ' +
        client.id +
        ')',
    );
  }

  /**
   * Session 7.2 Track C — broadcast a `preview:status-changed` event to
   * every dashboard client joined to the given org's room. Tenant-scoped
   * (room key is `org:{orgId}` as set by `orgStatusRoom()` in
   * `handleConnection` above), so cross-tenant leakage is impossible.
   *
   * `designer` is required when `status === 'live'` (the UI needs the
   * name to populate the "Already live by …" hint). For `idle` status
   * the field is optional and intentionally left undefined.
   */
  emitPreviewStatusChanged(
    orgId: string,
    payload: {
      screenId: string;
      status: 'live' | 'idle';
      designer?: { userId: string; name: string };
    },
  ): void {
    this.server.to(orgStatusRoom(orgId)).emit('preview:status-changed', payload);
  }

  /**
   * Broadcast a media-pipeline status flip (READY/FAILED) to every dashboard
   * client in the org's room. Tenant-scoped by the room key. The web media
   * grid uses this to refetch instead of polling every few seconds.
   */
  emitMediaStatusChanged(
    orgId: string,
    payload: { mediaId: string; status: 'ready' | 'failed' },
  ): void {
    this.server.to(orgStatusRoom(orgId)).emit('media:status', payload);
  }

  /**
   * Performance Plan 4.1 (API side) — push a `screen:now-playing` event to
   * every dashboard client in the org's room on EVERY accepted heartbeat, so
   * the web can demote its now-playing polls to a slow safety net. Called
   * directly by the screens gateway on the WS beat path and via the
   * {@link SCREEN_NOW_PLAYING_CHANNEL} bridge for the HTTP beat path.
   * Tenant-scoped by the room key; the payload carries only the screen's own
   * telemetry (never credential material).
   */
  emitScreenNowPlaying(orgId: string, event: ScreenNowPlayingEvent): void {
    this.server.to(orgStatusRoom(orgId)).emit('screen:now-playing', event);
  }

  /**
   * Performance Plan 4.1 (API side) — tell every dashboard client in the
   * org's room that an emergency alert's lifecycle changed (broadcast /
   * clear / expire) so the active-alerts banner refetches instead of
   * polling. Fed by the {@link ALERTS_CHANGED_CHANNEL} bridge (AlertsService
   * publishes; it must not inject this gateway). Tenant-scoped by the room
   * key; the payload is just the org id.
   */
  emitAlertsChanged(orgId: string): void {
    this.server.to(orgStatusRoom(orgId)).emit('alerts:changed', { orgId });
  }
}

/**
 * The single revocation predicate, shared by the connect gate and the periodic
 * sweep so the two can never drift apart. Mirrors `JwtStrategy.validate`
 * exactly:
 *   - no row            → revoked ('user-not-found'). An ABSENT state is always
 *                         a denial, never a pass — callers must not hand in a
 *                         default-constructed state on lookup failure.
 *   - `deletedAt` set   → revoked (account tombstoned / anonymised).
 *   - `disabledAt` set  → revoked (platform ban).
 *   - version mismatch  → revoked (password reset / 2FA disable bumped the
 *                         generation). A token predating the claim is
 *                         normalised to 0 by the caller, so the rollout never
 *                         mass-disconnects.
 *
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

function describeClient(client: Socket): string {
  const ip = client.handshake.address;
  const ua =
    (client.handshake.headers['user-agent'] as string | undefined) ?? 'unknown';
  return 'ip=' + ip + ' ua="' + ua + '"';
}
