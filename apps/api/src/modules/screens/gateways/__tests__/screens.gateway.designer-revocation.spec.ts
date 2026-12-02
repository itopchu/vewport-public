import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import type { Namespace, Socket } from 'socket.io';
import type { Repository } from 'typeorm';
import * as jwt from 'jsonwebtoken';
import { ScreensGateway } from '../screens.gateway';
import type { Screen } from '../../entities/screen.entity';
import type { ScreenHeartbeat } from '../../entities/screen-heartbeat.entity';
import type { VideoWallTile } from '../../../video-walls/entities/video-wall-tile.entity';
import type { PreviewSessionService } from '../../services/preview-session.service';
import type { ScreenPresenceService } from '../screen-presence.service';
import type { OrganizationsService } from '../../../organizations/organizations.service';
import type { UserAuthState, UsersService } from '../../../users/users.service';
import type { DashboardGateway } from '../dashboard.gateway';
import {
  SESSION_REVOCATION_CHANNEL,
  type SessionRevocationMessage,
} from '../../../../redis/redis.constants';

/**
 * FIX 1 — a DESIGNER WebSocket on `/screens` previously authenticated with
 * `jwt.verify()` + a membership lookup ONLY, so a deleted / banned /
 * password-reset account kept a live designer socket for as long as the tab
 * stayed open — the sibling `DashboardGateway` fix never covered it. These
 * specs pin the three halves that close the gap:
 *
 *   1. connect-time identity parity with `JwtStrategy.validate` (row exists,
 *      not deleted, not disabled, tokenVersion matches) + the purpose-claim
 *      token-type-confusion guard — and fail-closed when the check cannot run;
 *   2. the periodic sweep that drops designer sockets revoked AFTER connect;
 *   3. per-session eviction over SESSION_REVOCATION_CHANNEL.
 *
 * Device (player / tile) sockets are excluded by construction: they carry an
 * opaque token with NO user row and are never placed in `designerSockets`,
 * which is the only collection the sweep reads.
 */
describe('ScreensGateway — designer session revocation', () => {
  const JWT_SECRET = 'unit-test-secret-which-is-32-bytes-long';
  const USER_ID = '11111111-1111-4111-8111-111111111111';
  const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
  const ORG_ID = '33333333-3333-4333-8333-333333333333';

  function makeConfig(): ConfigService<Record<string, unknown>, true> {
    return {
      get(key: string): unknown {
        if (key === 'JWT_SECRET') return JWT_SECRET;
        if (key === 'MAX_TOKEN_AGE_DAYS') return 90;
        if (key === 'KIOSK_ENABLED') return false;
        return undefined;
      },
    } as unknown as ConfigService<Record<string, unknown>, true>;
  }

  function makeOrganizations(hasMembership = true): OrganizationsService {
    return {
      findMembership: jest
        .fn()
        .mockResolvedValue(hasMembership ? { role: 'owner' } : null),
    } as unknown as OrganizationsService;
  }

  function makePreviewSessions(): PreviewSessionService {
    return {
      // afterInit subscribes here and keeps the returned unsubscribe handle.
      onSessionEnded: jest.fn(() => jest.fn()),
    } as unknown as PreviewSessionService;
  }

  function liveState(overrides: Partial<UserAuthState> = {}): UserAuthState {
    return {
      id: USER_ID,
      deletedAt: null,
      disabledAt: null,
      tokenVersion: 0,
      ...overrides,
    };
  }

  function makeUsers(states: UserAuthState[]): UsersService & {
    findAuthStateByIds: jest.Mock;
  } {
    const findAuthStateByIds = jest.fn((ids: string[]) => {
      const map = new Map<string, UserAuthState>();
      for (const state of states) {
        if (ids.includes(state.id)) map.set(state.id, state);
      }
      return Promise.resolve(map);
    });
    return { findAuthStateByIds } as unknown as UsersService & {
      findAuthStateByIds: jest.Mock;
    };
  }

  function makeFailingUsers(): UsersService & { findAuthStateByIds: jest.Mock } {
    const findAuthStateByIds = jest
      .fn()
      .mockRejectedValue(new Error('connection terminated unexpectedly'));
    return { findAuthStateByIds } as unknown as UsersService & {
      findAuthStateByIds: jest.Mock;
    };
  }

  type MessageHandler = (channel: string, raw: string) => void;

  /** Redis double capturing the 'message' handler so a test can publish. */
  function makeRedisDouble(): {
    redis: Redis;
    publish: MessageHandler;
    duplicate: { subscribe: jest.Mock; quit: jest.Mock };
  } {
    let handler: MessageHandler | null = null;
    const duplicate = {
      on: jest.fn((event: string, cb: MessageHandler) => {
        if (event === 'message') handler = cb;
      }),
      subscribe: jest.fn().mockResolvedValue(undefined),
      quit: jest.fn().mockResolvedValue(undefined),
    };
    const redis = {
      duplicate: jest.fn(() => duplicate),
    } as unknown as Redis;
    const publish: MessageHandler = (channel, raw) => {
      if (handler) handler(channel, raw);
    };
    return { redis, publish, duplicate };
  }

  interface FakeSocket {
    id: string;
    data: Record<string, unknown>;
    handshake: {
      auth: Record<string, unknown>;
      headers: Record<string, string | undefined>;
      address: string;
      query: Record<string, string>;
    };
    emit: jest.Mock;
    disconnect: jest.Mock;
    join: jest.Mock;
  }

  function makeSocket(
    id: string,
    auth: Record<string, unknown> = {},
  ): FakeSocket {
    return {
      id,
      data: {},
      handshake: {
        auth,
        headers: { 'user-agent': 'jest' },
        address: '203.0.113.10',
        query: {},
      },
      emit: jest.fn(),
      disconnect: jest.fn(),
      join: jest.fn().mockResolvedValue(undefined),
    };
  }

  function signToken(
    sub: string,
    tokenVersion: number | undefined,
    extra: { sid?: string; purpose?: string } = {},
  ): string {
    const payload: Record<string, unknown> = { sub, email: 'user@example.com' };
    if (tokenVersion !== undefined) payload['tokenVersion'] = tokenVersion;
    if (extra.sid !== undefined) payload['sid'] = extra.sid;
    if (extra.purpose !== undefined) payload['purpose'] = extra.purpose;
    return jwt.sign(payload, JWT_SECRET, { algorithm: 'HS256' });
  }

  function makeNamespace(name = '/screens'): Namespace {
    return {
      name,
      use: jest.fn(),
      server: {},
    } as unknown as Namespace;
  }

  interface Internals {
    authenticateDesigner(client: Socket): Promise<void>;
    sweepRevokedDesigners(): Promise<void>;
    evictRevokedDesignerSessions(message: SessionRevocationMessage): void;
    designerSockets: Map<string, Set<Socket>>;
    consecutiveRevocationSweepFailures: number;
  }

  function internals(gateway: ScreensGateway): Internals {
    return gateway as unknown as Internals;
  }

  function buildGateway(opts: {
    users: UsersService;
    organizations?: OrganizationsService;
    redis?: Redis;
  }): ScreensGateway {
    return new ScreensGateway(
      {} as unknown as Repository<Screen>,
      {} as unknown as Repository<ScreenHeartbeat>,
      {} as unknown as ScreenPresenceService,
      makePreviewSessions(),
      opts.organizations ?? makeOrganizations(),
      opts.users,
      {} as unknown as DashboardGateway,
      makeConfig(),
      undefined, // webhooks (@Optional)
      undefined, // payloadSigner (@Optional)
      undefined, // kiosk (@Optional)
      {} as unknown as Repository<VideoWallTile>,
      opts.redis, // redis (@Optional)
    );
  }

  /** Seed an already-authenticated designer socket into `designerSockets`. */
  function seedDesigner(
    gateway: ScreensGateway,
    socket: FakeSocket,
    userId: string,
    tokenVersion: number,
    sessionId?: string,
  ): void {
    socket.data['role'] = 'designer';
    socket.data['designer'] = {
      role: 'designer',
      userId,
      orgId: ORG_ID,
      orgRole: 'owner',
      tokenVersion,
      sessionId,
    };
    const map = internals(gateway).designerSockets;
    let set = map.get(userId);
    if (!set) {
      set = new Set<Socket>();
      map.set(userId, set);
    }
    set.add(socket as unknown as Socket);
  }

  // ---- Connect-time gate ----

  describe('connect', () => {
    it('admits a healthy designer and stores tokenVersion + sid, never the raw token', async () => {
      const gateway = buildGateway({ users: makeUsers([liveState()]) });
      const token = signToken(USER_ID, 0, { sid: 'sess-42' });
      const socket = makeSocket('d1', { token, orgId: ORG_ID });

      await expect(
        internals(gateway).authenticateDesigner(socket as unknown as Socket),
      ).resolves.toBeUndefined();

      expect(socket.data['designer']).toEqual({
        role: 'designer',
        userId: USER_ID,
        orgId: ORG_ID,
        orgRole: 'owner',
        tokenVersion: 0,
        sessionId: 'sess-42',
      });
      expect(JSON.stringify(socket.data)).not.toContain(token);
    });

    it('refuses a DELETED user', async () => {
      const gateway = buildGateway({
        users: makeUsers([liveState({ deletedAt: new Date() })]),
      });
      const socket = makeSocket('d1', {
        token: signToken(USER_ID, 0),
        orgId: ORG_ID,
      });

      await expect(
        internals(gateway).authenticateDesigner(socket as unknown as Socket),
      ).rejects.toThrow('Unauthorized');
      expect(socket.data['designer']).toBeUndefined();
    });

    it('refuses a DISABLED (platform-banned) user', async () => {
      const gateway = buildGateway({
        users: makeUsers([liveState({ disabledAt: new Date() })]),
      });
      const socket = makeSocket('d1', {
        token: signToken(USER_ID, 0),
        orgId: ORG_ID,
      });

      await expect(
        internals(gateway).authenticateDesigner(socket as unknown as Socket),
      ).rejects.toThrow('Unauthorized');
      expect(socket.data['designer']).toBeUndefined();
    });

    it('refuses a token whose tokenVersion is stale (password reset / 2FA disable)', async () => {
      const gateway = buildGateway({
        users: makeUsers([liveState({ tokenVersion: 2 })]),
      });
      const socket = makeSocket('d1', {
        token: signToken(USER_ID, 1),
        orgId: ORG_ID,
      });

      await expect(
        internals(gateway).authenticateDesigner(socket as unknown as Socket),
      ).rejects.toThrow('Unauthorized');
    });

    it('refuses a user whose row no longer exists', async () => {
      const gateway = buildGateway({ users: makeUsers([]) });
      const socket = makeSocket('d1', {
        token: signToken(USER_ID, 0),
        orgId: ORG_ID,
      });

      await expect(
        internals(gateway).authenticateDesigner(socket as unknown as Socket),
      ).rejects.toThrow('Unauthorized');
    });

    it('checks revocation BEFORE the membership lookup', async () => {
      const organizations = makeOrganizations();
      const gateway = buildGateway({
        users: makeUsers([liveState({ disabledAt: new Date() })]),
        organizations,
      });
      const socket = makeSocket('d1', {
        token: signToken(USER_ID, 0),
        orgId: ORG_ID,
      });

      await expect(
        internals(gateway).authenticateDesigner(socket as unknown as Socket),
      ).rejects.toThrow('Unauthorized');
      expect(organizations.findMembership).not.toHaveBeenCalled();
    });

    it('fails CLOSED when the revocation check itself cannot run', async () => {
      const gateway = buildGateway({ users: makeFailingUsers() });
      const socket = makeSocket('d1', {
        token: signToken(USER_ID, 0),
        orgId: ORG_ID,
      });

      await expect(
        internals(gateway).authenticateDesigner(socket as unknown as Socket),
      ).rejects.toThrow('Unauthorized');
      expect(socket.data['designer']).toBeUndefined();
    });

    it('rejects a token carrying a purpose claim before any DB lookup', async () => {
      const users = makeUsers([liveState()]);
      const gateway = buildGateway({ users });
      const socket = makeSocket('d1', {
        token: signToken(USER_ID, 0, { purpose: 'totp' }),
        orgId: ORG_ID,
      });

      await expect(
        internals(gateway).authenticateDesigner(socket as unknown as Socket),
      ).rejects.toThrow('Unauthorized');
      expect(users.findAuthStateByIds).not.toHaveBeenCalled();
      expect(socket.data['designer']).toBeUndefined();
    });

    it('admits a legacy token with NO tokenVersion claim against generation 0', async () => {
      const gateway = buildGateway({
        users: makeUsers([liveState({ tokenVersion: 0 })]),
      });
      const socket = makeSocket('d1', {
        token: signToken(USER_ID, undefined),
        orgId: ORG_ID,
      });

      await internals(gateway).authenticateDesigner(socket as unknown as Socket);
      expect(
        (socket.data['designer'] as { tokenVersion: number }).tokenVersion,
      ).toBe(0);
    });
  });

  // ---- Periodic sweep ----

  describe('sweep', () => {
    it('leaves a healthy designer socket connected', async () => {
      const gateway = buildGateway({ users: makeUsers([liveState()]) });
      const socket = makeSocket('d1');
      seedDesigner(gateway, socket, USER_ID, 0);

      await internals(gateway).sweepRevokedDesigners();

      expect(socket.disconnect).not.toHaveBeenCalled();
    });

    it('disconnects a designer socket after its tokenVersion is bumped', async () => {
      const gateway = buildGateway({
        users: makeUsers([liveState({ tokenVersion: 1 })]),
      });
      const socket = makeSocket('d1');
      seedDesigner(gateway, socket, USER_ID, 0);

      await internals(gateway).sweepRevokedDesigners();

      expect(socket.disconnect).toHaveBeenCalledWith(true);
      // Fixed, state-free wire reason.
      expect(socket.emit).toHaveBeenCalledWith('auth:session-revoked', {
        reason: 'session-revoked',
      });
    });

    it('disconnects a designer socket after the account is disabled', async () => {
      const gateway = buildGateway({
        users: makeUsers([liveState({ disabledAt: new Date() })]),
      });
      const socket = makeSocket('d1');
      seedDesigner(gateway, socket, USER_ID, 0);

      await internals(gateway).sweepRevokedDesigners();

      expect(socket.disconnect).toHaveBeenCalledWith(true);
    });

    it('disconnects a designer socket after the account is deleted', async () => {
      const gateway = buildGateway({
        users: makeUsers([liveState({ deletedAt: new Date() })]),
      });
      const socket = makeSocket('d1');
      seedDesigner(gateway, socket, USER_ID, 0);

      await internals(gateway).sweepRevokedDesigners();

      expect(socket.disconnect).toHaveBeenCalledWith(true);
    });

    it('fails closed on a user missing from a SUCCESSFUL batch result', async () => {
      const gateway = buildGateway({ users: makeUsers([]) });
      const socket = makeSocket('d1');
      seedDesigner(gateway, socket, USER_ID, 0);

      await internals(gateway).sweepRevokedDesigners();

      expect(socket.disconnect).toHaveBeenCalledWith(true);
    });

    it('drops a stale tab while its re-authenticated sibling survives', async () => {
      const gateway = buildGateway({
        users: makeUsers([liveState({ tokenVersion: 1 })]),
      });
      const staleTab = makeSocket('d1');
      const freshTab = makeSocket('d2');
      seedDesigner(gateway, staleTab, USER_ID, 0);
      seedDesigner(gateway, freshTab, USER_ID, 1);

      await internals(gateway).sweepRevokedDesigners();

      expect(staleTab.disconnect).toHaveBeenCalledWith(true);
      expect(freshTab.disconnect).not.toHaveBeenCalled();
    });

    it('batches: one query for many designer sockets, de-duplicated by userId', async () => {
      const users = makeUsers([liveState(), liveState({ id: OTHER_USER_ID })]);
      const gateway = buildGateway({ users });
      seedDesigner(gateway, makeSocket('d1'), USER_ID, 0);
      seedDesigner(gateway, makeSocket('d2'), USER_ID, 0);
      seedDesigner(gateway, makeSocket('d3'), OTHER_USER_ID, 0);

      await internals(gateway).sweepRevokedDesigners();

      expect(users.findAuthStateByIds).toHaveBeenCalledTimes(1);
      const ids = users.findAuthStateByIds.mock.calls[0]![0] as string[];
      expect([...ids].sort()).toEqual([USER_ID, OTHER_USER_ID].sort());
    });

    it('tolerates ONE transient failure without mass-disconnecting', async () => {
      const gateway = buildGateway({ users: makeFailingUsers() });
      const socket = makeSocket('d1');
      seedDesigner(gateway, socket, USER_ID, 0);

      await internals(gateway).sweepRevokedDesigners();

      expect(socket.disconnect).not.toHaveBeenCalled();
      expect(internals(gateway).consecutiveRevocationSweepFailures).toBe(1);
    });

    it('fails closed once the check is unavailable for 3 consecutive sweeps', async () => {
      const gateway = buildGateway({ users: makeFailingUsers() });
      const socket = makeSocket('d1');
      seedDesigner(gateway, socket, USER_ID, 0);

      await internals(gateway).sweepRevokedDesigners();
      await internals(gateway).sweepRevokedDesigners();
      expect(socket.disconnect).not.toHaveBeenCalled();

      await internals(gateway).sweepRevokedDesigners();
      expect(socket.disconnect).toHaveBeenCalledWith(true);
    });

    it('is a no-op when no designer sockets are connected', async () => {
      const users = makeUsers([liveState()]);
      const gateway = buildGateway({ users });

      await expect(
        internals(gateway).sweepRevokedDesigners(),
      ).resolves.toBeUndefined();
      expect(users.findAuthStateByIds).not.toHaveBeenCalled();
    });

    it('never reaches a DEVICE token: only designer userIds hit the user table', async () => {
      // A player/tile socket authenticates on /screens with an opaque token and
      // is NEVER placed in designerSockets, so the sweep structurally cannot
      // reach it. Prove the batch lookup only ever sees the designer's userId.
      const users = makeUsers([liveState()]);
      const gateway = buildGateway({ users });
      seedDesigner(gateway, makeSocket('d1'), USER_ID, 0);

      // A device socket exists in the wild but not in designerSockets.
      const playerSocket = makeSocket('player-1');
      playerSocket.data['role'] = 'player';
      playerSocket.data['screen'] = { id: 'screen-1', organizationId: ORG_ID };

      await internals(gateway).sweepRevokedDesigners();

      expect(users.findAuthStateByIds).toHaveBeenCalledWith([USER_ID]);
      expect(playerSocket.disconnect).not.toHaveBeenCalled();
      expect(playerSocket.emit).not.toHaveBeenCalled();
    });
  });

  // ---- Per-session eviction over SESSION_REVOCATION_CHANNEL ----

  describe('session-revocation eviction', () => {
    it('sessionId selector drops only the matching designer socket', () => {
      const gateway = buildGateway({ users: makeUsers([liveState()]) });
      const target = makeSocket('d1');
      const kept = makeSocket('d2');
      seedDesigner(gateway, target, USER_ID, 0, 'sess-a');
      seedDesigner(gateway, kept, USER_ID, 0, 'sess-b');

      internals(gateway).evictRevokedDesignerSessions({
        userId: USER_ID,
        sessionId: 'sess-a',
        reason: 'revoke-session',
      });

      expect(target.disconnect).toHaveBeenCalledWith(true);
      expect(kept.disconnect).not.toHaveBeenCalled();
    });

    it('exceptSessionId spares only the identified socket and drops the rest (incl. unidentifiable)', () => {
      const gateway = buildGateway({ users: makeUsers([liveState()]) });
      const spared = makeSocket('d1');
      const other = makeSocket('d2');
      const unidentified = makeSocket('d3');
      seedDesigner(gateway, spared, USER_ID, 0, 'sess-current');
      seedDesigner(gateway, other, USER_ID, 0, 'sess-phone');
      seedDesigner(gateway, unidentified, USER_ID, 0, undefined);

      internals(gateway).evictRevokedDesignerSessions({
        userId: USER_ID,
        exceptSessionId: 'sess-current',
        reason: 'revoke-others',
      });

      expect(spared.disconnect).not.toHaveBeenCalled();
      expect(other.disconnect).toHaveBeenCalledWith(true);
      expect(unidentified.disconnect).toHaveBeenCalledWith(true);
    });

    it('with no selector drops every socket the user holds, never another user\'s', () => {
      const gateway = buildGateway({ users: makeUsers([liveState()]) });
      const a = makeSocket('d1');
      const b = makeSocket('d2');
      const theirs = makeSocket('d3');
      seedDesigner(gateway, a, USER_ID, 0, 'sess-a');
      seedDesigner(gateway, b, USER_ID, 0, 'sess-b');
      seedDesigner(gateway, theirs, OTHER_USER_ID, 0, 'sess-x');

      internals(gateway).evictRevokedDesignerSessions({
        userId: USER_ID,
        reason: 'password-change',
      });

      expect(a.disconnect).toHaveBeenCalledWith(true);
      expect(b.disconnect).toHaveBeenCalledWith(true);
      expect(theirs.disconnect).not.toHaveBeenCalled();
    });

    it('afterInit subscribes and a channel message evicts the matching designer socket', async () => {
      const { redis, publish, duplicate } = makeRedisDouble();
      const gateway = buildGateway({
        users: makeUsers([liveState()]),
        redis,
      });
      gateway.afterInit(makeNamespace('/screens'));

      expect(duplicate.subscribe).toHaveBeenCalledWith(SESSION_REVOCATION_CHANNEL);

      const socket = makeSocket('d1');
      seedDesigner(gateway, socket, USER_ID, 0, 'sess-a');

      publish(
        SESSION_REVOCATION_CHANNEL,
        JSON.stringify({
          userId: USER_ID,
          sessionId: 'sess-a',
          reason: 'revoke-session',
        }),
      );

      expect(socket.disconnect).toHaveBeenCalledWith(true);

      await gateway.onModuleDestroy();
      expect(duplicate.quit).toHaveBeenCalled();
    });

    it('a malformed channel message is dropped without throwing', () => {
      const { redis, publish } = makeRedisDouble();
      const gateway = buildGateway({ users: makeUsers([liveState()]), redis });
      gateway.afterInit(makeNamespace('/screens'));

      expect(() =>
        publish(SESSION_REVOCATION_CHANNEL, 'not-json{'),
      ).not.toThrow();
    });
  });

  // ---- Timer lifecycle ----

  describe('timer lifecycle', () => {
    it('starts the revocation sweep timer in afterInit and clears it on destroy', async () => {
      const clearSpy = jest.spyOn(global, 'clearInterval');
      const gateway = buildGateway({ users: makeUsers([liveState()]) });
      gateway.afterInit(makeNamespace('/screens'));

      await gateway.onModuleDestroy();

      expect(clearSpy).toHaveBeenCalled();
      clearSpy.mockRestore();
    });

    it('the installed interval actually invokes the designer sweep after ~60s', async () => {
      jest.useFakeTimers();
      try {
        const users = makeUsers([liveState({ tokenVersion: 1 })]);
        const gateway = buildGateway({ users });
        gateway.afterInit(makeNamespace('/screens'));

        const socket = makeSocket('d1');
        seedDesigner(gateway, socket, USER_ID, 0);

        expect(users.findAuthStateByIds).not.toHaveBeenCalled();

        jest.advanceTimersByTime(60_000);
        await Promise.resolve();
        await Promise.resolve();

        expect(users.findAuthStateByIds).toHaveBeenCalledWith([USER_ID]);
        expect(socket.disconnect).toHaveBeenCalledWith(true);

        await gateway.onModuleDestroy();
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
