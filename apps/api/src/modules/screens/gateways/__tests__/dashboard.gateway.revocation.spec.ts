import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import type { Namespace, Socket } from 'socket.io';
import * as jwt from 'jsonwebtoken';
import { DashboardGateway } from '../dashboard.gateway';
import type { OrganizationsService } from '../../../organizations/organizations.service';
import type { UserAuthState, UsersService } from '../../../users/users.service';

/**
 * GAP 1 — a dashboard WebSocket previously authenticated with `jwt.verify()`
 * alone, so a deleted / banned / password-reset account kept a live socket for
 * as long as the tab stayed open. These specs pin BOTH halves of the fix:
 *
 *   1. connect-time parity with `JwtStrategy.validate` (row exists, not
 *      deleted, not disabled, tokenVersion matches) — and fail-closed when the
 *      check itself cannot run;
 *   2. the periodic sweep that drops sockets revoked AFTER connect.
 *
 * Plus the isolation guarantee that matters most in this repo: the sweep is
 * scoped to the `/dashboard` namespace and can never reach a DEVICE socket
 * (player / video-wall tile), which lives on `/screens`, has no user row, and
 * has no `tokenVersion` at all.
 */
describe('DashboardGateway — session revocation', () => {
  const JWT_SECRET = 'unit-test-secret-which-is-32-bytes-long';
  const USER_ID = '11111111-1111-4111-8111-111111111111';
  const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
  const ORG_ID = '33333333-3333-4333-8333-333333333333';

  function makeConfig(): ConfigService<Record<string, unknown>, true> {
    return {
      get(key: string): unknown {
        if (key === 'JWT_SECRET') return JWT_SECRET;
        return undefined;
      },
    } as unknown as ConfigService<Record<string, unknown>, true>;
  }

  function makeRedis(): Redis {
    const duplicate = {
      on: jest.fn(),
      subscribe: jest.fn().mockResolvedValue(undefined),
      quit: jest.fn().mockResolvedValue(undefined),
    };
    return {
      duplicate: jest.fn(() => duplicate),
    } as unknown as Redis;
  }

  function makeOrganizations(
    hasMembership = true,
    activeMembership: 'all' | 'none' = 'all',
  ): OrganizationsService {
    // The sweep's membership pass calls findActiveMembershipKeys with the
    // DISTINCT (userId, orgId) pairs of surviving sockets and expects the set of
    // still-active `${userId}:${orgId}` keys back. Default 'all' keeps every
    // pre-existing sweep test green (membership intact); 'none' models a user
    // removed from the org for the FIX-2 tests below.
    const findActiveMembershipKeys = jest.fn(
      (pairs: Array<{ userId: string; orgId: string }>) =>
        Promise.resolve(
          activeMembership === 'all'
            ? new Set(pairs.map((p) => `${p.userId}:${p.orgId}`))
            : new Set<string>(),
        ),
    );
    return {
      findMembership: jest
        .fn()
        .mockResolvedValue(hasMembership ? { role: 'owner' } : null),
      findActiveMembershipKeys,
    } as unknown as OrganizationsService;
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

  /** UsersService double whose batch lookup returns the given states. */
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

  /** UsersService double whose batch lookup always rejects (DB unreachable). */
  function makeFailingUsers(): UsersService & { findAuthStateByIds: jest.Mock } {
    const findAuthStateByIds = jest
      .fn()
      .mockRejectedValue(new Error('connection terminated unexpectedly'));
    return { findAuthStateByIds } as unknown as UsersService & {
      findAuthStateByIds: jest.Mock;
    };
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
    };
  }

  function signToken(
    sub: string,
    tokenVersion: number | undefined,
    email = 'user@example.com',
    extra: { sid?: string; purpose?: string } = {},
  ): string {
    const payload: Record<string, unknown> = { sub, email };
    if (tokenVersion !== undefined) payload['tokenVersion'] = tokenVersion;
    if (extra.sid !== undefined) payload['sid'] = extra.sid;
    if (extra.purpose !== undefined) payload['purpose'] = extra.purpose;
    return jwt.sign(payload, JWT_SECRET, { algorithm: 'HS256' });
  }

  function makeNamespace(
    name: string,
    sockets: FakeSocket[] = [],
  ): Namespace & { sockets: Map<string, FakeSocket> } {
    return {
      name,
      use: jest.fn(),
      server: {},
      sockets: new Map(sockets.map((s) => [s.id, s])),
    } as unknown as Namespace & { sockets: Map<string, FakeSocket> };
  }

  interface Internals {
    authenticateSocket(client: Socket): Promise<void>;
    sweepRevokedSockets(): Promise<void>;
    evictRevokedSessions(message: {
      userId: string;
      sessionId?: string;
      exceptSessionId?: string;
      reason: string;
    }): void;
    consecutiveSweepFailures: number;
  }

  function internals(gateway: DashboardGateway): Internals {
    return gateway as unknown as Internals;
  }

  function buildGateway(
    users: UsersService,
    organizations: OrganizationsService = makeOrganizations(),
  ): DashboardGateway {
    return new DashboardGateway(makeConfig(), organizations, makeRedis(), users);
  }

  // ---- Connect-time gate ----

  describe('connect', () => {
    it('admits a healthy user whose tokenVersion matches', async () => {
      const gateway = buildGateway(makeUsers([liveState()]));
      const socket = makeSocket('s1', {
        token: signToken(USER_ID, 0),
        orgId: ORG_ID,
      });

      await expect(
        internals(gateway).authenticateSocket(socket as unknown as Socket),
      ).resolves.toBeUndefined();

      expect(socket.data['dashboard']).toEqual({
        userId: USER_ID,
        orgId: ORG_ID,
        tokenVersion: 0,
      });
    });

    it('never stores the raw token on the socket', async () => {
      const token = signToken(USER_ID, 0);
      const gateway = buildGateway(makeUsers([liveState()]));
      const socket = makeSocket('s1', { token, orgId: ORG_ID });

      await internals(gateway).authenticateSocket(socket as unknown as Socket);

      expect(JSON.stringify(socket.data)).not.toContain(token);
    });

    it('refuses a DELETED user', async () => {
      const gateway = buildGateway(
        makeUsers([liveState({ deletedAt: new Date('2026-07-01T00:00:00Z') })]),
      );
      const socket = makeSocket('s1', {
        token: signToken(USER_ID, 0),
        orgId: ORG_ID,
      });

      await expect(
        internals(gateway).authenticateSocket(socket as unknown as Socket),
      ).rejects.toThrow('Unauthorized');
      expect(socket.data['dashboard']).toBeUndefined();
    });

    it('refuses a DISABLED (platform-banned) user', async () => {
      const gateway = buildGateway(
        makeUsers([liveState({ disabledAt: new Date('2026-07-01T00:00:00Z') })]),
      );
      const socket = makeSocket('s1', {
        token: signToken(USER_ID, 0),
        orgId: ORG_ID,
      });

      await expect(
        internals(gateway).authenticateSocket(socket as unknown as Socket),
      ).rejects.toThrow('Unauthorized');
      expect(socket.data['dashboard']).toBeUndefined();
    });

    it('refuses a token whose tokenVersion is stale', async () => {
      const gateway = buildGateway(makeUsers([liveState({ tokenVersion: 2 })]));
      const socket = makeSocket('s1', {
        token: signToken(USER_ID, 1),
        orgId: ORG_ID,
      });

      await expect(
        internals(gateway).authenticateSocket(socket as unknown as Socket),
      ).rejects.toThrow('Unauthorized');
    });

    it('refuses a user whose row no longer exists', async () => {
      const gateway = buildGateway(makeUsers([]));
      const socket = makeSocket('s1', {
        token: signToken(USER_ID, 0),
        orgId: ORG_ID,
      });

      await expect(
        internals(gateway).authenticateSocket(socket as unknown as Socket),
      ).rejects.toThrow('Unauthorized');
    });

    it('admits a legacy token with NO tokenVersion claim against generation 0', async () => {
      const gateway = buildGateway(makeUsers([liveState({ tokenVersion: 0 })]));
      const socket = makeSocket('s1', {
        token: signToken(USER_ID, undefined),
        orgId: ORG_ID,
      });

      await expect(
        internals(gateway).authenticateSocket(socket as unknown as Socket),
      ).resolves.toBeUndefined();
      expect(
        (socket.data['dashboard'] as { tokenVersion: number }).tokenVersion,
      ).toBe(0);
    });

    it('fails CLOSED when the revocation check itself cannot run', async () => {
      const gateway = buildGateway(makeFailingUsers());
      const socket = makeSocket('s1', {
        token: signToken(USER_ID, 0),
        orgId: ORG_ID,
      });

      await expect(
        internals(gateway).authenticateSocket(socket as unknown as Socket),
      ).rejects.toThrow('Unauthorized');
      expect(socket.data['dashboard']).toBeUndefined();
    });

    it('checks revocation BEFORE the membership lookup', async () => {
      const organizations = makeOrganizations();
      const gateway = buildGateway(
        makeUsers([liveState({ disabledAt: new Date() })]),
        organizations,
      );
      const socket = makeSocket('s1', {
        token: signToken(USER_ID, 0),
        orgId: ORG_ID,
      });

      await expect(
        internals(gateway).authenticateSocket(socket as unknown as Socket),
      ).rejects.toThrow('Unauthorized');
      expect(organizations.findMembership).not.toHaveBeenCalled();
    });

    it('still rejects an unsigned / tampered token before touching the DB', async () => {
      const users = makeUsers([liveState()]);
      const gateway = buildGateway(users);
      const socket = makeSocket('s1', {
        token: jwt.sign({ sub: USER_ID }, 'the-wrong-secret-entirely-32-byte'),
        orgId: ORG_ID,
      });

      await expect(
        internals(gateway).authenticateSocket(socket as unknown as Socket),
      ).rejects.toThrow('Unauthorized');
      expect(users.findAuthStateByIds).not.toHaveBeenCalled();
    });

    it('captures the sid claim so a per-session revoke can target this socket', async () => {
      const gateway = buildGateway(makeUsers([liveState()]));
      const socket = makeSocket('s1', {
        token: signToken(USER_ID, 0, 'user@example.com', { sid: 'sess-42' }),
        orgId: ORG_ID,
      });

      await internals(gateway).authenticateSocket(socket as unknown as Socket);

      expect(
        (socket.data['dashboard'] as { sessionId?: string }).sessionId,
      ).toBe('sess-42');
    });

    it('rejects a token carrying a purpose claim (token-type confusion defence)', async () => {
      // A pre-2FA challenge (or any future step-up token) sets `purpose`. It must
      // never open a realtime socket even if it were minted with the session
      // secret — the gateway verifies with raw jsonwebtoken, so JwtStrategy's
      // HTTP-side purpose check does not cover this path.
      const users = makeUsers([liveState()]);
      const gateway = buildGateway(users);
      const socket = makeSocket('s1', {
        token: signToken(USER_ID, 0, 'user@example.com', { purpose: 'totp' }),
        orgId: ORG_ID,
      });

      await expect(
        internals(gateway).authenticateSocket(socket as unknown as Socket),
      ).rejects.toThrow('Unauthorized');
      // Rejected on the claim shape alone — no DB lookup for a token type that
      // can never be admitted here.
      expect(users.findAuthStateByIds).not.toHaveBeenCalled();
      expect(socket.data['dashboard']).toBeUndefined();
    });
  });

  // ---- Periodic sweep ----

  describe('sweep', () => {
    /** Wires an already-authenticated socket the way the middleware would. */
    function authed(
      id: string,
      userId: string,
      tokenVersion: number,
    ): FakeSocket {
      const socket = makeSocket(id);
      socket.data['dashboard'] = { userId, orgId: ORG_ID, tokenVersion };
      return socket;
    }

    function attachNamespace(
      gateway: DashboardGateway,
      sockets: FakeSocket[],
    ): void {
      gateway.afterInit(makeNamespace('/dashboard', sockets));
    }

    it('leaves a healthy live socket connected', async () => {
      const socket = authed('s1', USER_ID, 0);
      const gateway = buildGateway(makeUsers([liveState()]));
      attachNamespace(gateway, [socket]);

      await internals(gateway).sweepRevokedSockets();

      expect(socket.disconnect).not.toHaveBeenCalled();
    });

    it('disconnects a live socket after its tokenVersion is bumped', async () => {
      const socket = authed('s1', USER_ID, 0);
      // Socket connected at generation 0; the user row has since moved to 1
      // (password reset / 2FA disable).
      const gateway = buildGateway(makeUsers([liveState({ tokenVersion: 1 })]));
      attachNamespace(gateway, [socket]);

      await internals(gateway).sweepRevokedSockets();

      expect(socket.disconnect).toHaveBeenCalledWith(true);
    });

    it('disconnects a live socket after the account is disabled', async () => {
      const socket = authed('s1', USER_ID, 0);
      const gateway = buildGateway(
        makeUsers([liveState({ disabledAt: new Date() })]),
      );
      attachNamespace(gateway, [socket]);

      await internals(gateway).sweepRevokedSockets();

      expect(socket.disconnect).toHaveBeenCalledWith(true);
    });

    it('disconnects a live socket after the account is deleted', async () => {
      const socket = authed('s1', USER_ID, 0);
      const gateway = buildGateway(
        makeUsers([liveState({ deletedAt: new Date() })]),
      );
      attachNamespace(gateway, [socket]);

      await internals(gateway).sweepRevokedSockets();

      expect(socket.disconnect).toHaveBeenCalledWith(true);
    });

    it('fails closed on a user missing from a SUCCESSFUL batch result', async () => {
      const socket = authed('s1', USER_ID, 0);
      const gateway = buildGateway(makeUsers([]));
      attachNamespace(gateway, [socket]);

      await internals(gateway).sweepRevokedSockets();

      expect(socket.disconnect).toHaveBeenCalledWith(true);
    });

    it('notifies the client with a FIXED reason that leaks no account state', async () => {
      const deleted = authed('s1', USER_ID, 0);
      const bumped = authed('s2', OTHER_USER_ID, 0);
      const gateway = buildGateway(
        makeUsers([
          liveState({ deletedAt: new Date() }),
          liveState({ id: OTHER_USER_ID, tokenVersion: 9 }),
        ]),
      );
      attachNamespace(gateway, [deleted, bumped]);

      await internals(gateway).sweepRevokedSockets();

      // Two DIFFERENT server-side reasons, one identical wire payload.
      expect(deleted.emit).toHaveBeenCalledWith('auth:session-revoked', {
        reason: 'session-revoked',
      });
      expect(bumped.emit).toHaveBeenCalledWith('auth:session-revoked', {
        reason: 'session-revoked',
      });
    });

    it('drops a stale tab while its re-authenticated sibling survives', async () => {
      // Same user, two tabs: one still holding a generation-0 token, one that
      // has re-authenticated at generation 1.
      const staleTab = authed('s1', USER_ID, 0);
      const freshTab = authed('s2', USER_ID, 1);
      const gateway = buildGateway(makeUsers([liveState({ tokenVersion: 1 })]));
      attachNamespace(gateway, [staleTab, freshTab]);

      await internals(gateway).sweepRevokedSockets();

      expect(staleTab.disconnect).toHaveBeenCalledWith(true);
      expect(freshTab.disconnect).not.toHaveBeenCalled();
    });

    it('batches: one query for many sockets, de-duplicated by userId', async () => {
      const users = makeUsers([
        liveState(),
        liveState({ id: OTHER_USER_ID }),
      ]);
      const gateway = buildGateway(users);
      attachNamespace(gateway, [
        authed('s1', USER_ID, 0),
        authed('s2', USER_ID, 0),
        authed('s3', USER_ID, 0),
        authed('s4', OTHER_USER_ID, 0),
      ]);

      await internals(gateway).sweepRevokedSockets();

      expect(users.findAuthStateByIds).toHaveBeenCalledTimes(1);
      const ids = users.findAuthStateByIds.mock.calls[0]![0] as string[];
      expect([...ids].sort()).toEqual([USER_ID, OTHER_USER_ID].sort());
    });

    it('drops a connected socket that somehow carries no auth data', async () => {
      const orphan = makeSocket('s1'); // no client.data.dashboard
      const gateway = buildGateway(makeUsers([liveState()]));
      attachNamespace(gateway, [orphan]);

      await internals(gateway).sweepRevokedSockets();

      expect(orphan.disconnect).toHaveBeenCalledWith(true);
    });

    it('tolerates ONE transient failure without mass-disconnecting', async () => {
      const socket = authed('s1', USER_ID, 0);
      const gateway = buildGateway(makeFailingUsers());
      attachNamespace(gateway, [socket]);

      await internals(gateway).sweepRevokedSockets();

      expect(socket.disconnect).not.toHaveBeenCalled();
      expect(internals(gateway).consecutiveSweepFailures).toBe(1);
    });

    it('fails closed once the check is unavailable for 3 consecutive sweeps', async () => {
      const socket = authed('s1', USER_ID, 0);
      const gateway = buildGateway(makeFailingUsers());
      attachNamespace(gateway, [socket]);

      await internals(gateway).sweepRevokedSockets();
      await internals(gateway).sweepRevokedSockets();
      expect(socket.disconnect).not.toHaveBeenCalled();

      await internals(gateway).sweepRevokedSockets();
      expect(socket.disconnect).toHaveBeenCalledWith(true);
    });

    it('resets the failure counter after a successful sweep', async () => {
      const socket = authed('s1', USER_ID, 0);
      const users = makeUsers([liveState()]);
      let fail = true;
      users.findAuthStateByIds.mockImplementation((ids: string[]) => {
        if (fail) return Promise.reject(new Error('db down'));
        return Promise.resolve(
          new Map(ids.map((id) => [id, liveState({ id })])),
        );
      });
      const gateway = buildGateway(users);
      attachNamespace(gateway, [socket]);

      await internals(gateway).sweepRevokedSockets();
      expect(internals(gateway).consecutiveSweepFailures).toBe(1);

      fail = false;
      await internals(gateway).sweepRevokedSockets();
      expect(internals(gateway).consecutiveSweepFailures).toBe(0);
      expect(socket.disconnect).not.toHaveBeenCalled();
    });

    it('is a no-op before afterInit has resolved a namespace', async () => {
      const users = makeUsers([liveState()]);
      const gateway = buildGateway(users);

      await expect(
        internals(gateway).sweepRevokedSockets(),
      ).resolves.toBeUndefined();
      expect(users.findAuthStateByIds).not.toHaveBeenCalled();
    });

    // ---- FIX 2 — membership re-check ----
    //
    // Removing a user from an org does NOT bump `tokenVersion`, so the identity
    // pass keeps their socket and they would keep receiving that org's realtime
    // broadcasts. The sweep re-verifies membership as a SECOND pass, keyed on
    // `socket.data.orgId`, and folds a membership-query failure into the shared
    // consecutive-failure counter (a DB blip skips the tick, never mass-drops).
    describe('membership re-check', () => {
      it('drops a socket whose (userId,orgId) membership went inactive while identity is unchanged', async () => {
        const socket = authed('s1', USER_ID, 0);
        const users = makeUsers([liveState()]); // identity perfectly valid
        const organizations = makeOrganizations(true, 'none'); // membership gone
        const gateway = buildGateway(users, organizations);
        attachNamespace(gateway, [socket]);

        await internals(gateway).sweepRevokedSockets();

        // Identity WAS re-checked and passed — only membership revoked it.
        expect(users.findAuthStateByIds).toHaveBeenCalledWith([USER_ID]);
        expect(organizations.findActiveMembershipKeys).toHaveBeenCalledWith([
          { userId: USER_ID, orgId: ORG_ID },
        ]);
        expect(socket.disconnect).toHaveBeenCalledWith(true);
        // Fixed, state-free wire reason — identical to every other revocation.
        expect(socket.emit).toHaveBeenCalledWith('auth:session-revoked', {
          reason: 'session-revoked',
        });
      });

      it('keeps a socket whose membership is still active (happy path)', async () => {
        const socket = authed('s1', USER_ID, 0);
        const gateway = buildGateway(
          makeUsers([liveState()]),
          makeOrganizations(true, 'all'),
        );
        attachNamespace(gateway, [socket]);

        await internals(gateway).sweepRevokedSockets();

        expect(socket.disconnect).not.toHaveBeenCalled();
      });

      it('a membership-query DB failure skips the tick without mass-dropping', async () => {
        const socket = authed('s1', USER_ID, 0);
        const users = makeUsers([liveState()]); // identity fine
        const organizations = {
          findMembership: jest.fn().mockResolvedValue({ role: 'owner' }),
          findActiveMembershipKeys: jest
            .fn()
            .mockRejectedValue(new Error('connection terminated unexpectedly')),
        } as unknown as OrganizationsService;
        const gateway = buildGateway(users, organizations);
        attachNamespace(gateway, [socket]);

        await internals(gateway).sweepRevokedSockets();

        // Identity ran and left the socket; the membership query threw, so the
        // tick is skipped — the socket is NOT dropped ...
        expect(socket.disconnect).not.toHaveBeenCalled();
        // ... and the failure folded into the shared consecutive-failure count.
        expect(internals(gateway).consecutiveSweepFailures).toBe(1);
      });

      it('does not reset the failure counter when the membership pass fails after an identity success', async () => {
        // Two ticks of membership-down: the counter must accumulate (identity
        // succeeding must NOT reset it while membership stays unavailable).
        const users = makeUsers([liveState()]);
        const organizations = {
          findMembership: jest.fn().mockResolvedValue({ role: 'owner' }),
          findActiveMembershipKeys: jest
            .fn()
            .mockRejectedValue(new Error('db down')),
        } as unknown as OrganizationsService;
        const gateway = buildGateway(users, organizations);
        attachNamespace(gateway, [authed('s1', USER_ID, 0)]);

        await internals(gateway).sweepRevokedSockets();
        await internals(gateway).sweepRevokedSockets();

        expect(internals(gateway).consecutiveSweepFailures).toBe(2);
      });
    });
  });

  // ---- Per-session revocation eviction (over SESSION_REVOCATION_CHANNEL) ----

  describe('session-revocation eviction', () => {
    /** An authenticated socket carrying a `sid`, as the middleware leaves it. */
    function authedSid(
      id: string,
      userId: string,
      sessionId: string | undefined,
    ): FakeSocket {
      const socket = makeSocket(id);
      socket.data['dashboard'] = { userId, orgId: ORG_ID, tokenVersion: 0, sessionId };
      return socket;
    }

    function attach(gateway: DashboardGateway, sockets: FakeSocket[]): void {
      gateway.afterInit(makeNamespace('/dashboard', sockets));
    }

    it('sessionId selector drops only the matching socket', () => {
      const target = authedSid('s1', USER_ID, 'sess-a');
      const kept = authedSid('s2', USER_ID, 'sess-b');
      const gateway = buildGateway(makeUsers([liveState()]));
      attach(gateway, [target, kept]);

      internals(gateway).evictRevokedSessions({
        userId: USER_ID,
        sessionId: 'sess-a',
        reason: 'revoke-session',
      });

      expect(target.disconnect).toHaveBeenCalledWith(true);
      expect(kept.disconnect).not.toHaveBeenCalled();
    });

    it('exceptSessionId selector spares only the identified socket and drops the rest', () => {
      const spared = authedSid('s1', USER_ID, 'sess-current');
      const other = authedSid('s2', USER_ID, 'sess-phone');
      const unidentified = authedSid('s3', USER_ID, undefined);
      const gateway = buildGateway(makeUsers([liveState()]));
      attach(gateway, [spared, other, unidentified]);

      internals(gateway).evictRevokedSessions({
        userId: USER_ID,
        exceptSessionId: 'sess-current',
        reason: 'revoke-others',
      });

      // The spared device keeps its socket; every other one — including the
      // socket that cannot prove which session it is — is dropped.
      expect(spared.disconnect).not.toHaveBeenCalled();
      expect(other.disconnect).toHaveBeenCalledWith(true);
      expect(unidentified.disconnect).toHaveBeenCalledWith(true);
    });

    it('with no selector drops every socket the user holds', () => {
      const a = authedSid('s1', USER_ID, 'sess-a');
      const b = authedSid('s2', USER_ID, 'sess-b');
      const gateway = buildGateway(makeUsers([liveState()]));
      attach(gateway, [a, b]);

      internals(gateway).evictRevokedSessions({
        userId: USER_ID,
        reason: 'password-change',
      });

      expect(a.disconnect).toHaveBeenCalledWith(true);
      expect(b.disconnect).toHaveBeenCalledWith(true);
    });

    it('never touches another user\'s sockets', () => {
      const mine = authedSid('s1', USER_ID, 'sess-a');
      const theirs = authedSid('s2', OTHER_USER_ID, 'sess-x');
      const gateway = buildGateway(makeUsers([liveState()]));
      attach(gateway, [mine, theirs]);

      internals(gateway).evictRevokedSessions({
        userId: USER_ID,
        reason: 'password-change',
      });

      expect(mine.disconnect).toHaveBeenCalledWith(true);
      expect(theirs.disconnect).not.toHaveBeenCalled();
    });

    it('emits the same fixed, state-free reason as the sweep does', () => {
      const target = authedSid('s1', USER_ID, 'sess-a');
      const gateway = buildGateway(makeUsers([liveState()]));
      attach(gateway, [target]);

      internals(gateway).evictRevokedSessions({
        userId: USER_ID,
        sessionId: 'sess-a',
        reason: 'revoke-session',
      });

      expect(target.emit).toHaveBeenCalledWith('auth:session-revoked', {
        reason: 'session-revoked',
      });
    });
  });

  // ---- Device-path isolation ----

  describe('device sockets are untouched', () => {
    /**
     * Player and video-wall TILE sockets authenticate on the `/screens`
     * namespace (ScreensGateway) with an opaque device token. They have NO user
     * row and NO tokenVersion, so applying user-revocation to them would drop
     * every live display. The sweep reads ONLY the namespace captured in
     * DashboardGateway.afterInit — i.e. `/dashboard` — so a device socket is
     * structurally out of reach.
     */
    it('sweeps only the /dashboard namespace, never sockets on /screens', async () => {
      const dashboardSocket = makeSocket('dash-1');
      dashboardSocket.data['dashboard'] = {
        userId: USER_ID,
        orgId: ORG_ID,
        tokenVersion: 0,
      };

      // Device sockets exactly as ScreensGateway leaves them: a role + entity
      // row, no `dashboard` key, no user id, no tokenVersion anywhere.
      const playerSocket = makeSocket('player-1');
      playerSocket.data['role'] = 'player';
      playerSocket.data['screen'] = { id: 'screen-1', organizationId: ORG_ID };
      const tileSocket = makeSocket('tile-1');
      tileSocket.data['role'] = 'tile';
      tileSocket.data['tile'] = { id: 'tile-1', organizationId: ORG_ID };

      const users = makeUsers([liveState()]);
      const gateway = buildGateway(users);

      // The gateway is handed the /dashboard namespace, as NestJS does. The
      // /screens namespace holding the devices is never given to it.
      gateway.afterInit(makeNamespace('/dashboard', [dashboardSocket]));
      const screensNamespace = makeNamespace('/screens', [
        playerSocket,
        tileSocket,
      ]);

      await internals(gateway).sweepRevokedSockets();

      expect(playerSocket.disconnect).not.toHaveBeenCalled();
      expect(tileSocket.disconnect).not.toHaveBeenCalled();
      expect(playerSocket.emit).not.toHaveBeenCalled();
      expect(tileSocket.emit).not.toHaveBeenCalled();
      // Only the dashboard user was ever looked up — no device id reached the
      // user table.
      expect(users.findAuthStateByIds).toHaveBeenCalledWith([USER_ID]);
      // And the devices are still sitting in their own namespace, untouched.
      expect(screensNamespace.sockets.size).toBe(2);
    });

    it('does not disconnect device sockets even when the swept user is revoked', async () => {
      const dashboardSocket = makeSocket('dash-1');
      dashboardSocket.data['dashboard'] = {
        userId: USER_ID,
        orgId: ORG_ID,
        tokenVersion: 0,
      };
      const playerSocket = makeSocket('player-1');
      playerSocket.data['role'] = 'player';
      playerSocket.data['screen'] = { id: 'screen-1', organizationId: ORG_ID };

      const gateway = buildGateway(
        makeUsers([liveState({ disabledAt: new Date() })]),
      );
      gateway.afterInit(makeNamespace('/dashboard', [dashboardSocket]));
      makeNamespace('/screens', [playerSocket]);

      await internals(gateway).sweepRevokedSockets();

      expect(dashboardSocket.disconnect).toHaveBeenCalledWith(true);
      expect(playerSocket.disconnect).not.toHaveBeenCalled();
    });
  });

  // ---- Timer hygiene ----

  describe('timer lifecycle', () => {
    it('clears the sweep interval on module destroy', async () => {
      const clearSpy = jest.spyOn(global, 'clearInterval');
      const gateway = buildGateway(makeUsers([liveState()]));
      gateway.afterInit(makeNamespace('/dashboard'));

      await gateway.onModuleDestroy();

      expect(clearSpy).toHaveBeenCalled();
      clearSpy.mockRestore();
    });

    it('does not leak a second timer if afterInit runs twice', () => {
      const clearSpy = jest.spyOn(global, 'clearInterval');
      const gateway = buildGateway(makeUsers([liveState()]));

      gateway.afterInit(makeNamespace('/dashboard'));
      const afterFirst = clearSpy.mock.calls.length;
      gateway.afterInit(makeNamespace('/dashboard'));

      // The second afterInit cleared the first timer before installing its own.
      expect(clearSpy.mock.calls.length).toBeGreaterThan(afterFirst);
      clearSpy.mockRestore();
      void gateway.onModuleDestroy();
    });

    it('the installed interval actually invokes the sweep after ~60s', async () => {
      // The other sweep tests call sweepRevokedSockets() directly; this one
      // proves the timer→sweep wiring so a broken interval cannot ship green.
      jest.useFakeTimers();
      try {
        const users = makeUsers([liveState({ tokenVersion: 1 })]);
        const gateway = buildGateway(users);
        const socket = makeSocket('s1');
        socket.data['dashboard'] = { userId: USER_ID, orgId: ORG_ID, tokenVersion: 0 };
        gateway.afterInit(makeNamespace('/dashboard', [socket]));

        expect(users.findAuthStateByIds).not.toHaveBeenCalled();

        // Fire the interval and let the async sweep it schedules settle.
        jest.advanceTimersByTime(60_000);
        await Promise.resolve();
        await Promise.resolve();

        expect(users.findAuthStateByIds).toHaveBeenCalledWith([USER_ID]);
        // And the sweep it ran actually acted on the revoked socket.
        expect(socket.disconnect).toHaveBeenCalledWith(true);

        await gateway.onModuleDestroy();
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
