import 'reflect-metadata';
import { EventEmitter } from 'node:events';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import type { Socket } from 'socket.io';
import { OrgRole } from '@vewport/shared-types';
import { ScreensGateway } from '../screens.gateway';
import {
  PreviewSessionService,
  type PreviewSession,
  type SessionEndEvent,
} from '../../services/preview-session.service';
import type { Screen } from '../../entities/screen.entity';
import type { ScreenHeartbeat } from '../../entities/screen-heartbeat.entity';
import type { VideoWallTile } from '../../../video-walls/entities/video-wall-tile.entity';
import type { ScreenPresenceService } from '../screen-presence.service';
import type { OrganizationsService } from '../../../organizations/organizations.service';
import type { Membership } from '../../../organizations/entities/membership.entity';
import type { UsersService } from '../../../users/users.service';
import type { User } from '../../../users/entities/user.entity';
import type { DashboardGateway } from '../dashboard.gateway';

/**
 * Phase 7 / Track B — preview signaling handler tests.
 *
 * We exercise the gateway as a plain class. The Socket.IO and TypeORM
 * dependencies are replaced with hand-rolled stubs that capture every
 * `emit()` call, so the assertions can compare exact event names + payloads
 * without spinning up a real server.
 *
 * The `handleConnection` / `handleDisconnect` / preview handler methods
 * never read `client.handshake.*` (auth lives in the namespace middleware
 * which we don't exercise here), so the fake socket only needs to expose
 * `data`, `id`, and an `emit` mock.
 */

// Valid v4 UUIDs (the gateway uses class-validator's isUUID() which by default
// requires the version-4 nibble at position 13). The version digit (4) and
// variant nibble (8/9/a/b) at position 17 are what make these well-formed.
const ORG_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ORG_ID = '22222222-2222-4222-8222-222222222222';
const SCREEN_ID = '33333333-3333-4333-8333-333333333333';
const DESIGNER_USER_ID = '44444444-4444-4444-8444-444444444444';
const SCREEN_SDP_OFFER = 'v=0\r\no=- 1 1 IN IP4 0.0.0.0\r\ns=-\r\nm=video';
const SCREEN_SDP_ANSWER = 'v=0\r\no=- 2 2 IN IP4 0.0.0.0\r\ns=-\r\nm=video';

interface FakeEmit {
  event: string;
  payload: unknown;
}

interface FakeSocket {
  id: string;
  data: Record<string, unknown>;
  emits: FakeEmit[];
  rooms: Set<string>;
  emit(event: string, payload: unknown): void;
  join(room: string): Promise<void>;
}

function makeFakeSocket(id: string): FakeSocket {
  const emits: FakeEmit[] = [];
  const rooms = new Set<string>();
  return {
    id,
    data: {},
    emits,
    rooms,
    emit(event: string, payload: unknown): void {
      emits.push({ event, payload });
    },
    async join(room: string): Promise<void> {
      rooms.add(room);
    },
  };
}

function asSocket(s: FakeSocket): Socket {
  return s as unknown as Socket;
}

function makeScreen(id: string, organizationId: string): Screen {
  return {
    id,
    organizationId,
    name: 'Lobby',
    slug: 'lobby',
  } as unknown as Screen;
}

interface ScreenRepoStub {
  repo: Repository<Screen>;
  set(screen: Screen | null): void;
  setError(err: Error | null): void;
}

function makeScreenRepo(): ScreenRepoStub {
  let stored: Screen | null = null;
  let throwErr: Error | null = null;
  const repo = {
    async findOne(_args: { where: Record<string, unknown> }): Promise<Screen | null> {
      if (throwErr) throw throwErr;
      // The gateway always queries with both id + organizationId — only
      // return a hit if the test loaded a matching screen.
      const where = _args.where as { id?: string; organizationId?: string };
      if (
        stored &&
        stored.id === where.id &&
        stored.organizationId === where.organizationId
      ) {
        return stored;
      }
      return null;
    },
    async update(): Promise<{ affected: number }> {
      return { affected: 1 };
    },
    async save(arg: Screen): Promise<Screen> {
      return arg;
    },
  } as unknown as Repository<Screen>;
  return {
    repo,
    set(screen: Screen | null): void {
      stored = screen;
    },
    setError(err: Error | null): void {
      throwErr = err;
    },
  };
}

function makeHeartbeatRepo(): Repository<ScreenHeartbeat> {
  return {
    async save(): Promise<ScreenHeartbeat> {
      return {} as ScreenHeartbeat;
    },
  } as unknown as Repository<ScreenHeartbeat>;
}

function makePresence(): ScreenPresenceService {
  return {
    async markOnline(): Promise<void> {
      // no-op
    },
    async markOffline(): Promise<void> {
      // no-op
    },
    async listOnlineScreenIds(): Promise<string[]> {
      return [];
    },
    async countOnline(): Promise<number> {
      return 0;
    },
  } as unknown as ScreenPresenceService;
}

interface PreviewSessionStub {
  service: PreviewSessionService;
  endCalls: Array<{ sessionId: string; reason: string }>;
  endByDesignerCalls: Array<{ designerUserId: string; reason: string }>;
  startCalls: Array<{ designerUserId: string; screenId: string }>;
  emit(event: SessionEndEvent): void;
}

function makePreviewSessionStub(): PreviewSessionStub {
  const endCalls: PreviewSessionStub['endCalls'] = [];
  const endByDesignerCalls: PreviewSessionStub['endByDesignerCalls'] = [];
  const startCalls: PreviewSessionStub['startCalls'] = [];
  // Session 7.1 Track A: a designer may broadcast to N screens, so the
  // designer index now stores a Set of sessionIds keyed by user.
  const sessionsByDesigner = new Map<string, Set<string>>();
  const sessionsByScreen = new Map<string, PreviewSession>();
  const sessionsById = new Map<string, PreviewSession>();
  const listeners: Array<(e: SessionEndEvent) => void> = [];

  const service = {
    start(designerUserId: string, screenId: string): { sessionId: string } {
      startCalls.push({ designerUserId, screenId });
      const sessionId = 'session-' + String(startCalls.length);
      const session: PreviewSession = {
        sessionId,
        designerUserId,
        screenId,
        startedAt: new Date(),
      };
      let designerSet = sessionsByDesigner.get(designerUserId);
      if (!designerSet) {
        designerSet = new Set<string>();
        sessionsByDesigner.set(designerUserId, designerSet);
      }
      designerSet.add(sessionId);
      sessionsByScreen.set(screenId, session);
      sessionsById.set(sessionId, session);
      return { sessionId };
    },
    end(sessionId: string, reason: string = 'designer-end'): void {
      endCalls.push({ sessionId, reason });
      const session = sessionsById.get(sessionId);
      if (!session) return;
      sessionsById.delete(sessionId);
      const designerSet = sessionsByDesigner.get(session.designerUserId);
      if (designerSet) {
        designerSet.delete(sessionId);
        if (designerSet.size === 0) {
          sessionsByDesigner.delete(session.designerUserId);
        }
      }
      const onScreen = sessionsByScreen.get(session.screenId);
      if (onScreen?.sessionId === sessionId) {
        sessionsByScreen.delete(session.screenId);
      }
    },
    endByDesigner(designerUserId: string, reason: string): void {
      endByDesignerCalls.push({ designerUserId, reason });
      const designerSet = sessionsByDesigner.get(designerUserId);
      if (!designerSet) return;
      const snapshot = Array.from(designerSet);
      for (const sessionId of snapshot) {
        const session = sessionsById.get(sessionId);
        if (!session) continue;
        endCalls.push({ sessionId, reason });
        sessionsById.delete(sessionId);
        const onScreen = sessionsByScreen.get(session.screenId);
        if (onScreen?.sessionId === sessionId) {
          sessionsByScreen.delete(session.screenId);
        }
      }
      sessionsByDesigner.delete(designerUserId);
    },
    getByDesigner(designerUserId: string): ReadonlyArray<PreviewSession> {
      const designerSet = sessionsByDesigner.get(designerUserId);
      if (!designerSet || designerSet.size === 0) return [];
      const out: PreviewSession[] = [];
      for (const sessionId of designerSet) {
        const session = sessionsById.get(sessionId);
        if (session) out.push(session);
      }
      return out;
    },
    getByScreen(screenId: string): PreviewSession | null {
      return sessionsByScreen.get(screenId) ?? null;
    },
    onSessionEnded(cb: (e: SessionEndEvent) => void): () => void {
      listeners.push(cb);
      return () => {
        const idx = listeners.indexOf(cb);
        if (idx !== -1) listeners.splice(idx, 1);
      };
    },
    evictExpired(): void {
      // not exercised in these tests
    },
  } as unknown as PreviewSessionService;

  return {
    service,
    endCalls,
    endByDesignerCalls,
    startCalls,
    emit(event: SessionEndEvent): void {
      for (const cb of listeners.slice()) cb(event);
    },
  };
}

interface OrganizationsStub {
  service: OrganizationsService;
  setMembership(m: Membership | null): void;
}

function makeOrganizations(): OrganizationsStub {
  let membership: Membership | null = null;
  const service = {
    async findMembership(): Promise<Membership | null> {
      return membership;
    },
  } as unknown as OrganizationsService;
  return {
    service,
    setMembership(m: Membership | null): void {
      membership = m;
    },
  };
}

interface UsersStub {
  service: UsersService;
  setUser(user: { id: string; firstName: string; lastName: string }): void;
}

function makeUsers(): UsersStub {
  const users = new Map<string, { id: string; firstName: string; lastName: string }>();
  const service = {
    async findById(id: string): Promise<User> {
      const u = users.get(id);
      if (!u) throw new Error('User ' + id + ' not found');
      return u as unknown as User;
    },
  } as unknown as UsersService;
  return {
    service,
    setUser(user): void {
      users.set(user.id, user);
    },
  };
}

interface DashboardStub {
  gateway: DashboardGateway;
  emits: Array<{
    orgId: string;
    payload: { screenId: string; status: 'live' | 'idle'; designer?: { userId: string; name: string } };
  }>;
}

function makeDashboardGateway(): DashboardStub {
  const emits: DashboardStub['emits'] = [];
  const gateway = {
    emitPreviewStatusChanged(
      orgId: string,
      payload: { screenId: string; status: 'live' | 'idle'; designer?: { userId: string; name: string } },
    ): void {
      emits.push({ orgId, payload });
    },
  } as unknown as DashboardGateway;
  return { gateway, emits };
}

function makeConfig(): ConfigService<Record<string, unknown>, true> {
  return {
    get(key: string): unknown {
      if (key === 'JWT_SECRET') return 'unit-test-secret-which-is-32-bytes-long';
      if (key === 'WEBRTC_PREVIEW_MAX_DURATION_SEC') return 1800;
      return undefined;
    },
  } as unknown as ConfigService<Record<string, unknown>, true>;
}

interface Harness {
  gateway: ScreensGateway;
  screenRepo: ScreenRepoStub;
  preview: PreviewSessionStub;
  orgs: OrganizationsStub;
  users: UsersStub;
  dashboard: DashboardStub;
  designer: FakeSocket;
  player: FakeSocket;
}

/**
 * Room-aware fake `Server`. Multi-replica correctness depends on the gateway
 * routing preview signaling + pairing-revoke through `server.to(room).emit()`
 * (so the Redis adapter can fan them across nodes) rather than poking a stored
 * `Socket` handle. This fake therefore models the real room semantics: an
 * `emit` to a room is delivered to every registered socket that has JOINED
 * that room. That lets the existing per-socket assertions keep working AND
 * proves the events now flow through rooms.
 *
 * `in(room).fetchSockets()` backs the cross-replica `SCREEN_OFFLINE` gate; it
 * returns the joined sockets so an online screen passes the presence check.
 * The `.of(ns)` cross-namespace chain (dashboard fan-out) is a no-op here —
 * no dashboard sockets are registered in this harness.
 */
interface FakeServer {
  register(socket: FakeSocket): void;
  to(room: string): { emit(event: string, payload: unknown): void };
  in(room: string): { fetchSockets(): Promise<Array<{ id: string }>> };
  of(ns: string): { to(room: string): { emit(): void } };
}

function makeFakeServer(): FakeServer {
  const registered: FakeSocket[] = [];
  const membersOf = (room: string): FakeSocket[] =>
    registered.filter((s) => s.rooms.has(room));
  return {
    register(socket: FakeSocket): void {
      if (!registered.includes(socket)) registered.push(socket);
    },
    to(room: string): { emit(event: string, payload: unknown): void } {
      return {
        emit(event: string, payload: unknown): void {
          for (const s of membersOf(room)) {
            s.emit(event, payload);
          }
        },
      };
    },
    in(room: string): { fetchSockets(): Promise<Array<{ id: string }>> } {
      return {
        async fetchSockets(): Promise<Array<{ id: string }>> {
          return membersOf(room).map((s) => ({ id: s.id }));
        },
      };
    },
    of(): { to(room: string): { emit(): void } } {
      return { to: () => ({ emit: () => undefined }) };
    },
  };
}

function buildHarness(): Harness {
  const screenRepo = makeScreenRepo();
  const heartbeatRepo = makeHeartbeatRepo();
  const presence = makePresence();
  const preview = makePreviewSessionStub();
  const orgs = makeOrganizations();
  const users = makeUsers();
  // Pre-load the canonical designer so the gateway's name lookups resolve
  // to a deterministic display string in every test.
  users.setUser({
    id: DESIGNER_USER_ID,
    firstName: 'Dana',
    lastName: 'Designer',
  });
  const dashboard = makeDashboardGateway();
  const config = makeConfig();
  const gateway = new ScreensGateway(
    screenRepo.repo,
    heartbeatRepo,
    presence,
    preview.service,
    orgs.service,
    users.service,
    dashboard.gateway,
    config,
    undefined, // webhooks (@Optional)
    undefined, // payloadSigner (@Optional)
    undefined, // kiosk (@Optional)
    {} as unknown as Repository<VideoWallTile>,
  );
  // The gateway's lifecycle hooks reach for the injected Socket.IO `server`
  // (and its sibling root for cross-namespace fan-out) via `emitStatus`.
  // Both are normally wired by NestJS — we stub them so the lifecycle
  // hooks don't NPE during connection setup.
  const fakeServer = makeFakeServer();
  Object.defineProperty(gateway, 'server', {
    value: fakeServer,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(gateway, 'rootServer', {
    value: fakeServer,
    writable: true,
    configurable: true,
  });
  const designer = makeFakeSocket('designer-socket-1');
  designer.data['role'] = 'designer';
  designer.data['designer'] = {
    role: 'designer',
    userId: DESIGNER_USER_ID,
    orgId: ORG_ID,
    orgRole: OrgRole.EDITOR,
  };
  const player = makeFakeSocket('player-socket-1');
  player.data['role'] = 'player';
  const screen = makeScreen(SCREEN_ID, ORG_ID);
  player.data['screen'] = screen;
  player.data['player'] = { role: 'player', screen };
  // Register both sockets with the room-aware fake server so a
  // `server.to(room).emit(...)` is delivered to whichever socket joined
  // that room during the lifecycle hooks (mirrors real Socket.IO).
  fakeServer.register(designer);
  fakeServer.register(player);
  return {
    gateway,
    screenRepo,
    preview,
    orgs,
    users,
    dashboard,
    designer,
    player,
  };
}

/**
 * Connect both sockets through the lifecycle hooks so the gateway's
 * internal `playerSockets` and `designerSockets` maps are populated.
 * `handleConnection` for a player calls into the screen repository;
 * we pre-load the matching screen first.
 */
async function connectBoth(h: Harness): Promise<void> {
  h.screenRepo.set(makeScreen(SCREEN_ID, ORG_ID));
  await h.gateway.handleConnection(asSocket(h.player));
  await h.gateway.handleConnection(asSocket(h.designer));
}

describe('ScreensGateway — preview signaling', () => {
  it('1. designer offer with valid role + online screen → emits preview:offer-from-server to the player', async () => {
    const h = buildHarness();
    await connectBoth(h);
    h.player.emits.length = 0;

    await h.gateway.onPreviewOffer(asSocket(h.designer), {
      screenId: SCREEN_ID,
      sdp: SCREEN_SDP_OFFER,
    });

    // No error to the designer.
    const designerErrors = h.designer.emits.filter(
      (e) => e.event === 'preview:error',
    );
    expect(designerErrors).toHaveLength(0);

    // Player receives the offer with the SDP, screen id, and a session id.
    const offers = h.player.emits.filter(
      (e) => e.event === 'preview:offer-from-server',
    );
    expect(offers).toHaveLength(1);
    const payload = offers[0]!.payload as {
      screenId: string;
      sdp: string;
      sessionId: string;
    };
    expect(payload.screenId).toBe(SCREEN_ID);
    expect(payload.sdp).toBe(SCREEN_SDP_OFFER);
    expect(payload.sessionId).toBe('session-1');

    // Session bookkeeping called exactly once.
    expect(h.preview.startCalls).toEqual([
      { designerUserId: DESIGNER_USER_ID, screenId: SCREEN_ID },
    ]);
  });

  it('2. designer offer without EDITOR role → emits preview:error PREVIEW_FORBIDDEN', async () => {
    const h = buildHarness();
    await connectBoth(h);
    // Demote to viewer.
    (h.designer.data['designer'] as { orgRole: OrgRole }).orgRole = OrgRole.VIEWER;
    h.player.emits.length = 0;
    h.designer.emits.length = 0;

    await h.gateway.onPreviewOffer(asSocket(h.designer), {
      screenId: SCREEN_ID,
      sdp: SCREEN_SDP_OFFER,
    });

    // Player saw nothing.
    expect(
      h.player.emits.filter((e) => e.event === 'preview:offer-from-server'),
    ).toHaveLength(0);
    // Designer received PREVIEW_FORBIDDEN.
    const errors = h.designer.emits.filter((e) => e.event === 'preview:error');
    expect(errors).toHaveLength(1);
    expect(errors[0]!.payload).toMatchObject({ code: 'PREVIEW_FORBIDDEN' });
    // No session was started.
    expect(h.preview.startCalls).toEqual([]);
  });

  it('3a. ICE candidate from designer is forwarded to the player', async () => {
    const h = buildHarness();
    await connectBoth(h);
    // Bootstrap a session by issuing an offer first.
    await h.gateway.onPreviewOffer(asSocket(h.designer), {
      screenId: SCREEN_ID,
      sdp: SCREEN_SDP_OFFER,
    });
    h.player.emits.length = 0;
    h.designer.emits.length = 0;

    h.gateway.onPreviewIce(asSocket(h.designer), {
      screenId: SCREEN_ID,
      candidate: { candidate: 'candidate:designer', sdpMid: '0', sdpMLineIndex: 0 },
    });

    const playerIce = h.player.emits.filter(
      (e) => e.event === 'preview:ice-from-server',
    );
    expect(playerIce).toHaveLength(1);
    expect(playerIce[0]!.payload).toMatchObject({
      screenId: SCREEN_ID,
      candidate: { candidate: 'candidate:designer' },
    });
    // Designer side never echoes its own ICE.
    expect(
      h.designer.emits.filter((e) => e.event === 'preview:ice-from-server'),
    ).toHaveLength(0);
  });

  it('3b. ICE candidate from player is forwarded to the designer', async () => {
    const h = buildHarness();
    await connectBoth(h);
    await h.gateway.onPreviewOffer(asSocket(h.designer), {
      screenId: SCREEN_ID,
      sdp: SCREEN_SDP_OFFER,
    });
    h.player.emits.length = 0;
    h.designer.emits.length = 0;

    h.gateway.onPreviewIce(asSocket(h.player), {
      screenId: SCREEN_ID,
      candidate: { candidate: 'candidate:player', sdpMid: '0', sdpMLineIndex: 0 },
    });

    const designerIce = h.designer.emits.filter(
      (e) => e.event === 'preview:ice-from-server',
    );
    expect(designerIce).toHaveLength(1);
    expect(designerIce[0]!.payload).toMatchObject({
      screenId: SCREEN_ID,
      candidate: { candidate: 'candidate:player' },
    });
    expect(
      h.player.emits.filter((e) => e.event === 'preview:ice-from-server'),
    ).toHaveLength(0);
  });

  it('3c. player answer is forwarded to the designer', async () => {
    const h = buildHarness();
    await connectBoth(h);
    await h.gateway.onPreviewOffer(asSocket(h.designer), {
      screenId: SCREEN_ID,
      sdp: SCREEN_SDP_OFFER,
    });
    h.designer.emits.length = 0;

    h.gateway.onPreviewAnswer(asSocket(h.player), {
      screenId: SCREEN_ID,
      sdp: SCREEN_SDP_ANSWER,
    });

    const answers = h.designer.emits.filter(
      (e) => e.event === 'preview:answer-from-server',
    );
    expect(answers).toHaveLength(1);
    expect(answers[0]!.payload).toMatchObject({
      screenId: SCREEN_ID,
      sdp: SCREEN_SDP_ANSWER,
    });
  });

  it('4. designer disconnect ends the active session and emits preview:end-from-server to the player', async () => {
    const h = buildHarness();
    await connectBoth(h);
    await h.gateway.onPreviewOffer(asSocket(h.designer), {
      screenId: SCREEN_ID,
      sdp: SCREEN_SDP_OFFER,
    });
    h.player.emits.length = 0;
    h.designer.emits.length = 0;

    await h.gateway.handleDisconnect(asSocket(h.designer));

    // Session bookkeeping invoked.
    expect(h.preview.endByDesignerCalls).toEqual([
      { designerUserId: DESIGNER_USER_ID, reason: 'designer-disconnect' },
    ]);
    // Player got the end signal.
    const ends = h.player.emits.filter(
      (e) => e.event === 'preview:end-from-server',
    );
    expect(ends).toHaveLength(1);
    expect(ends[0]!.payload).toMatchObject({ screenId: SCREEN_ID });
  });

  it('5. designer offer for a screen in a different org → SCREEN_NOT_FOUND', async () => {
    const h = buildHarness();
    await connectBoth(h);
    // The screen is in OTHER_ORG_ID — designer is in ORG_ID.
    h.screenRepo.set(makeScreen(SCREEN_ID, OTHER_ORG_ID));

    h.designer.emits.length = 0;
    await h.gateway.onPreviewOffer(asSocket(h.designer), {
      screenId: SCREEN_ID,
      sdp: SCREEN_SDP_OFFER,
    });

    const errors = h.designer.emits.filter((e) => e.event === 'preview:error');
    expect(errors).toHaveLength(1);
    expect(errors[0]!.payload).toMatchObject({ code: 'SCREEN_NOT_FOUND' });
    expect(h.preview.startCalls).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // Session 7.2 Track C — cross-app preview presence broadcasts.
  // -------------------------------------------------------------------------

  it('6. broadcasts preview:status-changed { status: "live" } via dashboardGateway on offer accept', async () => {
    const h = buildHarness();
    await connectBoth(h);
    h.dashboard.emits.length = 0;

    await h.gateway.onPreviewOffer(asSocket(h.designer), {
      screenId: SCREEN_ID,
      sdp: SCREEN_SDP_OFFER,
    });

    // The dashboard gateway must have been called with a 'live' payload
    // tenant-scoped to the designer's org.
    const liveCalls = h.dashboard.emits.filter(
      (e) => e.payload.status === 'live',
    );
    expect(liveCalls).toHaveLength(1);
    const call = liveCalls[0];
    expect(call).toBeDefined();
    if (!call) return;
    expect(call.orgId).toBe(ORG_ID);
    expect(call.payload).toMatchObject({
      screenId: SCREEN_ID,
      status: 'live',
      designer: { userId: DESIGNER_USER_ID, name: 'Dana Designer' },
    });
  });

  it('7. broadcasts preview:status-changed { status: "idle" } via dashboardGateway on designer-initiated end', async () => {
    const h = buildHarness();
    await connectBoth(h);
    // Bootstrap a session.
    await h.gateway.onPreviewOffer(asSocket(h.designer), {
      screenId: SCREEN_ID,
      sdp: SCREEN_SDP_OFFER,
    });
    h.dashboard.emits.length = 0;

    h.gateway.onPreviewEnd(asSocket(h.designer), { screenId: SCREEN_ID });

    const idleCalls = h.dashboard.emits.filter(
      (e) => e.payload.status === 'idle',
    );
    expect(idleCalls).toHaveLength(1);
    const call = idleCalls[0];
    expect(call).toBeDefined();
    if (!call) return;
    expect(call.orgId).toBe(ORG_ID);
    expect(call.payload).toMatchObject({
      screenId: SCREEN_ID,
      status: 'idle',
    });
    // Idle payloads do NOT carry a designer field.
    expect(call.payload.designer).toBeUndefined();
  });

  // -------------------------------------------------------------------------
  // Multi-replica fan-out (socket.io Redis adapter precondition).
  //
  // These prove the gateway delivers preview signaling + pairing-revoke via
  // ROOM broadcasts (`server.to(room).emit`) rather than a stored in-process
  // `Socket` handle. Room broadcasts are what the Redis adapter fans across
  // api replicas, so this is the behaviour that makes `replicas > 1` safe.
  // -------------------------------------------------------------------------

  it('8. preview:offer reaches the player even when no local socket handle is stored (cross-replica delivery via the screen room)', async () => {
    const h = buildHarness();
    await connectBoth(h);
    // Simulate the player being paired to a DIFFERENT api replica: clear the
    // local socket map (so the old direct-handle path would find nothing) but
    // KEEP the player joined to its screen room (the Redis adapter exposes
    // remote room members to `fetchSockets()` / room emits).
    (
      h.gateway as unknown as { playerSockets: Map<string, unknown> }
    ).playerSockets.clear();
    h.player.emits.length = 0;
    h.designer.emits.length = 0;

    await h.gateway.onPreviewOffer(asSocket(h.designer), {
      screenId: SCREEN_ID,
      sdp: SCREEN_SDP_OFFER,
    });

    // No SCREEN_OFFLINE error — the cross-replica presence check sees the
    // player in the room despite the empty local map.
    expect(
      h.designer.emits.filter((e) => e.event === 'preview:error'),
    ).toHaveLength(0);
    // The offer still lands on the player via the room broadcast.
    const offers = h.player.emits.filter(
      (e) => e.event === 'preview:offer-from-server',
    );
    expect(offers).toHaveLength(1);
    expect(offers[0]!.payload).toMatchObject({ screenId: SCREEN_ID });
  });

  it('9. kickPlayerSocket broadcasts pairing:revoked to the screen room (no local socket handle required)', async () => {
    const h = buildHarness();
    await connectBoth(h);
    // Player is connected on a different replica: drop the local handle so
    // only the room-broadcast path can reach it.
    (
      h.gateway as unknown as { playerSockets: Map<string, unknown> }
    ).playerSockets.clear();
    h.player.emits.length = 0;

    const hadLocalSocket = h.gateway.kickPlayerSocket(SCREEN_ID, 'pairing_revoked');

    // No live socket on THIS node → false, but the broadcast still fired.
    expect(hadLocalSocket).toBe(false);
    const revokes = h.player.emits.filter(
      (e) => e.event === 'pairing:revoked',
    );
    expect(revokes).toHaveLength(1);
    expect(revokes[0]!.payload).toMatchObject({
      screenId: SCREEN_ID,
      reason: 'pairing_revoked',
    });
  });

  it('10. preview:answer reaches the designer via the per-user room even without a local socket set', async () => {
    const h = buildHarness();
    await connectBoth(h);
    await h.gateway.onPreviewOffer(asSocket(h.designer), {
      screenId: SCREEN_ID,
      sdp: SCREEN_SDP_OFFER,
    });
    // Designer tab lives on another replica: clear the local designer map.
    (
      h.gateway as unknown as { designerSockets: Map<string, unknown> }
    ).designerSockets.clear();
    h.designer.emits.length = 0;

    h.gateway.onPreviewAnswer(asSocket(h.player), {
      screenId: SCREEN_ID,
      sdp: SCREEN_SDP_ANSWER,
    });

    const answers = h.designer.emits.filter(
      (e) => e.event === 'preview:answer-from-server',
    );
    expect(answers).toHaveLength(1);
    expect(answers[0]!.payload).toMatchObject({
      screenId: SCREEN_ID,
      sdp: SCREEN_SDP_ANSWER,
    });
  });

  // Reference EventEmitter so the import isn't dropped — kept for future
  // expansions that wire the gateway into a Socket.IO test server.
  it('sanity: EventEmitter is importable for future test expansions', () => {
    expect(typeof EventEmitter).toBe('function');
  });
});
