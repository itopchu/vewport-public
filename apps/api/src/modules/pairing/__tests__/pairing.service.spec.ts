import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../../../config/app.config';
import type { Redis } from 'ioredis';
import type { PairResponseDto } from '../../player-api/dto/pair-response.dto';
import {
  hashToken,
  normalizePairingCode,
} from '../../../common/tokens/screen-token.util';
import { PairingService } from '../pairing.service';

/**
 * Targeted unit tests for the pairing-redesign P1.4 (config-driven rotating
 * TTL) and P1.5 (global per-code attempt budget) hardening.
 *
 * A minimal in-memory ioredis fake records every command the service issues so
 * we can assert (a) the TTL written to Redis is the configured value, on BOTH
 * pairing flows AND the claim stash; and (b) the per-code budget INCRements a
 * code-hash key that carries the code TTL (self-cleaning, no unbounded growth),
 * trips at the configured cap, and is keyed by the code — never the IP.
 */

interface SetCall {
  key: string;
  value: string;
  exSeconds: number | null;
  nx: boolean;
}

interface FakeRedis {
  redis: Redis;
  store: Map<string, string>;
  setCalls: SetCall[];
  incrCalls: string[];
  expireCalls: Array<{ key: string; seconds: number }>;
  delCalls: string[][];
  getCalls: string[];
  getdelCalls: string[];
}

function makeRedis(): FakeRedis {
  const store = new Map<string, string>();
  const counters = new Map<string, number>();
  const setCalls: SetCall[] = [];
  const incrCalls: string[] = [];
  const expireCalls: Array<{ key: string; seconds: number }> = [];
  const delCalls: string[][] = [];
  const getCalls: string[] = [];
  const getdelCalls: string[] = [];

  const fake = {
    async set(key: string, value: string, ...rest: unknown[]): Promise<'OK' | null> {
      // The service calls set(key, value, 'EX', ttl) and
      // set(key, value, 'EX', ttl, 'NX').
      let exSeconds: number | null = null;
      let nx = false;
      for (let i = 0; i < rest.length; i += 1) {
        const arg = rest[i];
        if (arg === 'EX' && typeof rest[i + 1] === 'number') {
          exSeconds = rest[i + 1] as number;
        }
        if (arg === 'NX') {
          nx = true;
        }
      }
      setCalls.push({ key, value, exSeconds, nx });
      if (nx && store.has(key)) {
        return null;
      }
      store.set(key, value);
      return 'OK';
    },
    async get(key: string): Promise<string | null> {
      getCalls.push(key);
      return store.get(key) ?? null;
    },
    async getdel(key: string): Promise<string | null> {
      getdelCalls.push(key);
      const v = store.get(key) ?? null;
      store.delete(key);
      return v;
    },
    async incr(key: string): Promise<number> {
      incrCalls.push(key);
      const next = (counters.get(key) ?? 0) + 1;
      counters.set(key, next);
      return next;
    },
    async expire(key: string, seconds: number): Promise<number> {
      expireCalls.push({ key, seconds });
      return 1;
    },
    async del(...keys: string[]): Promise<number> {
      delCalls.push(keys);
      let removed = 0;
      for (const k of keys) {
        if (store.delete(k)) removed += 1;
        counters.delete(k);
      }
      return removed;
    },
    // Minimal MULTI: queues set() commands and applies them on exec() through
    // the same instrumented set() above, so TTL assertions see them too.
    // (The device-auth approve writes its three keys atomically via multi.)
    multi(): unknown {
      const queued: Array<() => Promise<unknown>> = [];
      const chain = {
        set(key: string, value: string, ...rest: unknown[]): unknown {
          queued.push(() =>
            (fake as unknown as { set: (k: string, v: string, ...r: unknown[]) => Promise<unknown> }).set(
              key,
              value,
              ...rest,
            ),
          );
          return chain;
        },
        async exec(): Promise<Array<[null, unknown]>> {
          const results: Array<[null, unknown]> = [];
          for (const run of queued) {
            results.push([null, await run()]);
          }
          return results;
        },
      };
      return chain;
    },
  } as unknown as Redis;

  return {
    redis: fake,
    store,
    setCalls,
    incrCalls,
    expireCalls,
    delCalls,
    getCalls,
    getdelCalls,
  };
}

function makeConfig(values: {
  ttl: number;
  maxAttempts: number;
  /** Platform-wide failed-exchange ceiling. High by default so it never fires
   * in specs that are exercising the per-code budget. */
  maxGlobalFailures?: number;
}): ConfigService<EnvConfig, true> {
  return {
    get(key: string): number {
      if (key === 'PAIRING_CODE_TTL_SECONDS') return values.ttl;
      if (key === 'PAIRING_CODE_MAX_ATTEMPTS') return values.maxAttempts;
      if (key === 'PAIRING_GLOBAL_MAX_FAILURES_PER_MINUTE') {
        return values.maxGlobalFailures ?? 100_000;
      }
      throw new Error('unexpected config key ' + key);
    },
  } as unknown as ConfigService<EnvConfig, true>;
}

function attemptKeyFor(code: string): string {
  return 'pairattempts:' + hashToken(normalizePairingCode(code));
}

describe('PairingService — P1.4 rotating TTL + P1.5 per-code budget', () => {
  describe('P1.4 — TTL honored from config', () => {
    it('issue() writes the configured TTL (not the legacy 600s)', async () => {
      const fake = makeRedis();
      const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));

      const result = await svc.issue('screen-1', 'org-1', 'user-1');

      const pairSet = fake.setCalls.find((c) => c.key.startsWith('pair:'));
      expect(pairSet).toBeDefined();
      expect(pairSet?.exSeconds).toBe(120);
      expect(pairSet?.nx).toBe(true);
      // expiresAt is ~120s out, definitely not the old 600s window.
      const deltaMs = result.expiresAt.getTime() - Date.now();
      expect(deltaMs).toBeGreaterThan(110_000);
      expect(deltaMs).toBeLessThanOrEqual(120_000);
    });

    it('issueDeviceCode() writes the configured TTL', async () => {
      const fake = makeRedis();
      const svc = new PairingService(fake.redis, makeConfig({ ttl: 90, maxAttempts: 8 }));

      const result = await svc.issueDeviceCode();

      const devSet = fake.setCalls.find((c) => c.key.startsWith('devcode:'));
      expect(devSet?.exSeconds).toBe(90);
      const deltaMs = result.expiresAt.getTime() - Date.now();
      expect(deltaMs).toBeGreaterThan(80_000);
      expect(deltaMs).toBeLessThanOrEqual(90_000);
    });

    it('the device-claim stash tracks the SAME configured TTL', async () => {
      const fake = makeRedis();
      const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));

      // The stashed payload is inert here — this test asserts the KEY and the
      // TTL, never the body — so it is cast once through `unknown` rather than
      // hand-building a full ScreenResponseForPlayerDto + PlayerConfigDto.
      await svc.stashClaim('device-1', {
        screen: {},
        token: 'tok',
        config: {},
      } as unknown as PairResponseDto);

      const claimSet = fake.setCalls.find((c) => c.key.startsWith('devclaim:'));
      expect(claimSet?.exSeconds).toBe(120);
    });
  });

  describe('P1.5 — global per-code attempt budget', () => {
    it('records a failed attempt under a code-hash key carrying the code TTL', async () => {
      const fake = makeRedis();
      const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));

      const res = await svc.recordFailedAttempt('ABC234');

      expect(res.attempts).toBe(1);
      expect(res.overCap).toBe(false);
      // Key is the hash of the SUBMITTED code — no IP component anywhere.
      expect(fake.incrCalls).toEqual([attemptKeyFor('ABC234')]);
      // EXPIRE equal to the code TTL => the key self-cleans (no pile-up).
      expect(fake.expireCalls).toEqual([
        { key: attemptKeyFor('ABC234'), seconds: 120 },
      ]);
    });

    it('trips overCap on the (cap+1)th failed attempt', async () => {
      const fake = makeRedis();
      const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 3 }));

      const r1 = await svc.recordFailedAttempt('CDE234');
      const r2 = await svc.recordFailedAttempt('CDE234');
      const r3 = await svc.recordFailedAttempt('CDE234');
      const r4 = await svc.recordFailedAttempt('CDE234');

      expect(r1.overCap).toBe(false);
      expect(r2.overCap).toBe(false);
      expect(r3.overCap).toBe(false); // exactly at the cap is still allowed
      expect(r4.attempts).toBe(4);
      expect(r4.overCap).toBe(true); // cap+1 trips it
    });

    it('the budget is keyed by the code, INDEPENDENT of caller IP', async () => {
      const fake = makeRedis();
      const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 2 }));

      // recordFailedAttempt takes ONLY the code — there is no IP parameter, so
      // many different IPs hammering the same code share one budget. Three
      // calls (simulating three IPs) on the same code trip the cap.
      await svc.recordFailedAttempt('SHARED');
      await svc.recordFailedAttempt('SHARED');
      const third = await svc.recordFailedAttempt('SHARED');

      expect(third.overCap).toBe(true);
      // All increments hit the SAME single key.
      expect(new Set(fake.incrCalls)).toEqual(new Set([attemptKeyFor('SHARED')]));
    });

    it('invalidateCode() deletes both code namespaces AND the attempt counter', async () => {
      const fake = makeRedis();
      const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));

      await svc.invalidateCode('BURN-ME');

      expect(fake.delCalls).toHaveLength(1);
      const deleted = fake.delCalls[0];
      const hash = hashToken(normalizePairingCode('BURN-ME'));
      expect(deleted).toContain('pair:' + hash);
      expect(deleted).toContain('devcode:' + hash);
      expect(deleted).toContain('pairattempts:' + hash);
    });

    it('a successful consume removes the code so it cannot be re-attempted', async () => {
      const fake = makeRedis();
      const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));

      const issued = await svc.issueDeviceCode();
      const first = await svc.consumeDeviceCode(issued.code);
      const second = await svc.consumeDeviceCode(issued.code);

      expect(first?.deviceId).toBe(issued.deviceId);
      expect(second).toBeNull(); // single-use getdel
    });

    it('recordFailedAttempt fails OPEN on a Redis error (never throws)', async () => {
      const fake = makeRedis();
      // Narrow to just the method being swapped instead of widening the whole
      // client to `any`.
      (fake.redis as unknown as { incr: () => Promise<number> }).incr =
        async (): Promise<number> => {
          throw new Error('redis down');
        };
      const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));

      const res = await svc.recordFailedAttempt('SHARED');
      expect(res.overCap).toBe(false);
    });
  });

  describe('P2.1 — verification phrase (mutual confirmation)', () => {
    const PHRASE_KEY = 'devphrase:device-1';

    it('stashVerificationPhrase writes under devphrase:<deviceId> with the code TTL', async () => {
      const fake = makeRedis();
      const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));

      await svc.stashVerificationPhrase('device-1', 'PURPLE-TIGER-42');

      const set = fake.setCalls.find((c) => c.key === PHRASE_KEY);
      expect(set).toBeDefined();
      expect(set?.value).toBe('PURPLE-TIGER-42');
      // TTL == code TTL => self-cleaning, no unbounded Redis growth.
      expect(set?.exSeconds).toBe(120);
      // Phase 1 never sets NX — a fresh phase-1 supersedes a stale phrase.
      expect(set?.nx).toBe(false);
    });

    it('peekVerificationPhrase is a repeatable PEEK (GET, not getdel)', async () => {
      const fake = makeRedis();
      const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));

      await svc.stashVerificationPhrase('device-1', 'AZURE-OTTER-07');
      const first = await svc.peekVerificationPhrase('device-1');
      const second = await svc.peekVerificationPhrase('device-1');

      // Returned on every poll until confirmed/expired — the phrase survives.
      expect(first).toBe('AZURE-OTTER-07');
      expect(second).toBe('AZURE-OTTER-07');
      expect(fake.store.has(PHRASE_KEY)).toBe(true);
      // It used GET, never getdel.
      expect(fake.getCalls).toEqual([PHRASE_KEY, PHRASE_KEY]);
      expect(fake.getdelCalls).not.toContain(PHRASE_KEY);
    });

    it('peekVerificationPhrase returns null when no phrase is live', async () => {
      const fake = makeRedis();
      const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));

      expect(await svc.peekVerificationPhrase('device-unknown')).toBeNull();
    });

    it('consumeVerificationPhrase is single-use (getdel) and reports presence', async () => {
      const fake = makeRedis();
      const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));

      await svc.stashVerificationPhrase('device-1', 'EMERALD-FALCON-31');
      const first = await svc.consumeVerificationPhrase('device-1');
      const second = await svc.consumeVerificationPhrase('device-1');

      expect(first).toBe(true); // a live phrase existed
      expect(second).toBe(false); // already consumed — confirm is single-use
      expect(fake.store.has(PHRASE_KEY)).toBe(false);
      expect(fake.getdelCalls).toContain(PHRASE_KEY);
    });

    it('consumeVerificationPhrase returns false when nothing is live (gates a bad confirm)', async () => {
      const fake = makeRedis();
      const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));

      expect(await svc.consumeVerificationPhrase('device-never')).toBe(false);
    });
  });

  describe('P2.4 — per-screen disconnect-PIN attempt cap', () => {
    const KEY = 'disconnectpin:screen-1';

    it('records an attempt keyed by SCREEN id and sets the window TTL on the first attempt only', async () => {
      const fake = makeRedis();
      const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));

      const first = await svc.recordDisconnectPinAttempt('screen-1');
      const second = await svc.recordDisconnectPinAttempt('screen-1');

      expect(first.attempts).toBe(1);
      expect(first.overCap).toBe(false);
      expect(second.attempts).toBe(2);
      // Key is the screen id — no IP component anywhere.
      expect(fake.incrCalls).toEqual([KEY, KEY]);
      // EXPIRE set ONCE (on the first INCR) → fixed window, not sliding.
      expect(fake.expireCalls).toEqual([{ key: KEY, seconds: 60 }]);
    });

    it('trips overCap on the 6th attempt (default cap = 5)', async () => {
      const fake = makeRedis();
      const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));

      const results = [];
      for (let i = 0; i < 6; i += 1) {
        results.push(await svc.recordDisconnectPinAttempt('screen-1'));
      }

      expect(results.slice(0, 5).every((r) => r.overCap === false)).toBe(true);
      expect(results[5]?.attempts).toBe(6);
      expect(results[5]?.overCap).toBe(true);
    });

    it('clearDisconnectPinAttempts deletes the per-screen counter', async () => {
      const fake = makeRedis();
      const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));

      await svc.recordDisconnectPinAttempt('screen-1');
      await svc.clearDisconnectPinAttempts('screen-1');

      expect(fake.delCalls).toContainEqual([KEY]);
    });

    it('fails OPEN on a Redis error (never throws)', async () => {
      const fake = makeRedis();
      // Narrow to just the method being swapped instead of widening the whole
      // client to `any`.
      (fake.redis as unknown as { incr: () => Promise<number> }).incr =
        async (): Promise<number> => {
          throw new Error('redis down');
        };
      const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));

      const res = await svc.recordDisconnectPinAttempt('screen-1');
      expect(res.overCap).toBe(false);
    });
  });
});

describe('PairingService — target kind (video-wall full fork Phase 3)', () => {
  it('round-trips a tile code: issue(kind=tile) then consume() reports kind tile', async () => {
    const fake = makeRedis();
    const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));

    const { code } = await svc.issue('tile-7', 'org-1', 'user-9', 'tile');
    const consumed = await svc.consume(code);

    expect(consumed).not.toBeNull();
    expect(consumed?.kind).toBe('tile');
    // `screenId` carries the target id — the tile id for a tile code.
    expect(consumed?.screenId).toBe('tile-7');
    expect(consumed?.issuedByUserId).toBe('user-9');
  });

  it('a screen code (no kind arg) round-trips as kind screen', async () => {
    const fake = makeRedis();
    const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));

    const { code } = await svc.issue('screen-1', 'org-1', 'user-9');
    const consumed = await svc.consume(code);

    expect(consumed?.kind).toBe('screen');
    expect(consumed?.screenId).toBe('screen-1');
  });

  it('a LEGACY payload with no kind field resolves to screen (backward-compat)', async () => {
    const fake = makeRedis();
    const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));

    // Simulate an in-flight code minted before the fork: payload has no `kind`.
    const code = 'ABC-DEF';
    const key = 'pair:' + hashToken(normalizePairingCode(code));
    fake.store.set(
      key,
      JSON.stringify({
        screenId: 'screen-legacy',
        organizationId: 'org-1',
        issuedAt: new Date().toISOString(),
        issuedByUserId: 'user-9',
      }),
    );

    const consumed = await svc.consume(code);
    expect(consumed?.kind).toBe('screen');
    expect(consumed?.screenId).toBe('screen-legacy');
  });
});

/**
 * H2 follow-on (2026-07-19) — the platform-wide failed-exchange ceiling.
 *
 * The per-code budget above is keyed on the hash of the SUBMITTED code, so it
 * only accumulates when the SAME code is retried. An attacker walking the code
 * space never repeats a guess, never lands in the same bucket twice, and so
 * never registers on it at all — which is precisely why it did not compensate
 * for the throttle bypass. This counter ignores both the code and the source
 * address, and is the only bound that survives distributed guessing.
 */
describe('PairingService.recordGlobalFailure — IP- and code-independent ceiling', () => {
  it('accumulates across DIFFERENT codes (the case the per-code budget misses)', async () => {
    const fake = makeRedis();
    const svc = new PairingService(
      fake.redis,
      makeConfig({ ttl: 120, maxAttempts: 8, maxGlobalFailures: 3 }),
    );

    // Four never-repeated guesses. Against the per-code budget alone every one
    // of these opens a fresh counter and nothing ever trips.
    for (const code of ['AAA-AAA', 'BBB-BBB', 'CCC-CCC']) {
      await svc.recordFailedAttempt(code);
      const result = await svc.recordGlobalFailure();
      expect(result.overCap).toBe(false);
    }
    const tripped = await svc.recordGlobalFailure();
    expect(tripped.overCap).toBe(true);
  });

  it('arms a TTL so the window self-cleans and cannot leak', async () => {
    const fake = makeRedis();
    const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));

    await svc.recordGlobalFailure();

    const armed = fake.expireCalls.filter((c) => c.key.startsWith('pairfail:global:'));
    expect(armed).toHaveLength(1);
    expect(armed[0]?.seconds).toBeGreaterThan(0);
  });

  it('keys on a rolling window bucket, never on a code or an address', async () => {
    const fake = makeRedis();
    const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));

    await svc.recordGlobalFailure();
    await svc.recordGlobalFailure();

    const globalKeys = fake.incrCalls.filter((k) => k.startsWith('pairfail:global:'));
    // Both failures land in ONE counter — that is the whole point.
    expect(globalKeys).toHaveLength(2);
    expect(new Set(globalKeys).size).toBe(1);
  });

  it('fails OPEN on a Redis error rather than taking pairing offline platform-wide', async () => {
    const failing = {
      incr: async (): Promise<number> => {
        throw new Error('redis down');
      },
      expire: async (): Promise<number> => 1,
      // Only incr/expire are reachable on this path.
    } as unknown as Redis;
    const svc = new PairingService(failing, makeConfig({ ttl: 120, maxAttempts: 8 }));

    // A deliberate, documented asymmetry with the 2FA budget: this ceiling is a
    // coarse backstop layered on two controls that stay armed, and failing shut
    // here would be paid by every tenant at once.
    await expect(svc.recordGlobalFailure()).resolves.toEqual({
      attempts: 0,
      overCap: false,
    });
  });
});

describe('PairingService — device-auth choose-on-TV (I-38, single-code flow)', () => {
  it('approveDeviceAuth() consumes the DEVICE pairing code and stages a one-shot session claim', async () => {
    const fake = makeRedis();
    const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));
    const issued = await svc.issueDeviceCode();

    const approved = await svc.approveDeviceAuth(issued.code, 'org-1', 'user-1', 'Acme Signage');
    expect(approved).toEqual({ deviceId: issued.deviceId });

    // Single-use: the SAME code approves only once (and the dashboard-scan
    // path could no longer consume it either — the getdel removed it).
    await expect(
      svc.approveDeviceAuth(issued.code, 'org-2', 'user-2', 'Mallory Org'),
    ).resolves.toBeNull();

    // Both staged keys ride the SESSION TTL (600s), not the code TTL.
    const claimSet = fake.setCalls.find((c) => c.key.startsWith('devauthclaim:'));
    const sessSet = fake.setCalls.find((c) => c.key.startsWith('devauthsess:'));
    expect(claimSet?.key).toBe('devauthclaim:' + issued.deviceId);
    expect(claimSet?.exSeconds).toBe(600);
    expect(sessSet?.exSeconds).toBe(600);
    const sess = JSON.parse(fake.store.get(sessSet!.key)!) as Record<string, unknown>;
    expect(sess.organizationId).toBe('org-1');
    expect(sess.userId).toBe('user-1');
    expect(sess.deviceId).toBe(issued.deviceId);
  });

  it('approveDeviceAuth() returns null for an unknown/expired code', async () => {
    const fake = makeRedis();
    const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));
    await expect(
      svc.approveDeviceAuth('AAA222', 'org-1', 'user-1', 'Acme'),
    ).resolves.toBeNull();
  });

  it('fetchDeviceAuthClaim() delivers the session EXACTLY once', async () => {
    const fake = makeRedis();
    const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));
    const issued = await svc.issueDeviceCode();
    await svc.approveDeviceAuth(issued.code, 'org-1', 'user-1', 'Acme');

    const first = await svc.fetchDeviceAuthClaim(issued.deviceId);
    expect(first).not.toBeNull();
    expect(first!.sessionToken.length).toBeGreaterThan(32);
    expect(first!.organizationName).toBe('Acme');

    // One-shot: a second fetch can never replay the credential.
    await expect(svc.fetchDeviceAuthClaim(issued.deviceId)).resolves.toBeNull();
  });

  it('fetchDeviceAuthClaim() is null while nothing is staged', async () => {
    const fake = makeRedis();
    const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));
    await expect(svc.fetchDeviceAuthClaim('nobody')).resolves.toBeNull();
  });

  it('resolveDeviceAuthSession() resolves the delivered token and revokeDeviceAuthSession() kills it', async () => {
    const fake = makeRedis();
    const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));
    const issued = await svc.issueDeviceCode();
    await svc.approveDeviceAuth(issued.code, 'org-1', 'user-1', 'Acme');
    const delivered = await svc.fetchDeviceAuthClaim(issued.deviceId);
    if (!delivered) throw new Error('expected a staged claim');

    const session = await svc.resolveDeviceAuthSession(delivered.sessionToken);
    expect(session).toEqual({
      deviceId: issued.deviceId,
      organizationId: 'org-1',
      userId: 'user-1',
      organizationName: 'Acme',
    });

    await svc.revokeDeviceAuthSession(delivered.sessionToken, issued.deviceId);
    await expect(
      svc.resolveDeviceAuthSession(delivered.sessionToken),
    ).resolves.toBeNull();
  });

  it('resolveDeviceAuthSession() returns null for an unknown token', async () => {
    const fake = makeRedis();
    const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));
    await expect(svc.resolveDeviceAuthSession('bogus')).resolves.toBeNull();
  });

  it('invalidateCode() burns the live device code so it can no longer be approved', async () => {
    const fake = makeRedis();
    const svc = new PairingService(fake.redis, makeConfig({ ttl: 120, maxAttempts: 8 }));
    const issued = await svc.issueDeviceCode();

    await svc.invalidateCode(issued.code);

    await expect(
      svc.approveDeviceAuth(issued.code, 'org-1', 'user-1', 'Acme'),
    ).resolves.toBeNull();
  });
});
