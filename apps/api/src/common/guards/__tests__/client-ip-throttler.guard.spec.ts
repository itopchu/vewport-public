import 'reflect-metadata';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerException } from '@nestjs/throttler';
import { ClientIpThrottlerGuard, ipBucketKey } from '../client-ip-throttler.guard';

/**
 * H2 regression (2026-07-19) — the global rate limiter was disabled by one
 * header.
 *
 * `ClientIpThrottlerGuard` is the single global `APP_GUARD`, so it runs BEFORE
 * authentication. It used to bucket any request carrying a `Bearer` value on
 * the sha256 of that value with zero validation, which made the "token" nothing
 * but an attacker-chosen string: a fresh random nonce per request minted a
 * fresh counter every time and no limit ever fired. That silently removed the
 * brake from credential stuffing on `/auth/login`, forgot-password mail
 * bombing, pairing-code guessing, and 2FA brute force.
 *
 * The tests below assert the bucket KEY the guard hands to storage, not just
 * that a 429 eventually appears — the key is where the bug lived, and a test
 * that only counted 429s would pass against an implementation that still let
 * an attacker choose their own bucket on a route with a generous limit.
 */

const TTL = 60_000;
const LIMIT = 5;
/** Must match PLAYER_IP_CEILING_MULTIPLIER in the guard. */
const CEILING_MULTIPLIER = 12;

class FakeStorage {
  readonly hits = new Map<string, number>();
  /** Every key handed to storage, in call order. */
  readonly keys: string[] = [];

  async increment(
    key: string,
    _ttl: number,
  ): Promise<{ totalHits: number; timeToExpire: number }> {
    const totalHits = (this.hits.get(key) ?? 0) + 1;
    this.hits.set(key, totalHits);
    this.keys.push(key);
    return { totalHits, timeToExpire: 60 };
  }
}

interface RequestShape {
  ip?: string;
  headers?: Record<string, unknown>;
  user?: { id: string };
  screen?: { id: string };
  apiKeyId?: string;
}

/**
 * Minimal `ExecutionContext`. The controller/handler NAMES are what the guard's
 * allow-list keys on, so they are the load-bearing part of this fake.
 */
function makeContext(
  controllerName: string,
  handlerName: string,
  req: RequestShape,
): ExecutionContext {
  const controller = { name: controllerName } as unknown as new () => unknown;
  const handler = { name: handlerName } as unknown as (...args: never[]) => unknown;
  const res = { header: (): void => undefined };
  return {
    getClass: () => controller,
    getHandler: () => handler,
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => res,
    }),
  } as unknown as ExecutionContext;
}

async function makeGuard(): Promise<{
  guard: ClientIpThrottlerGuard;
  storage: FakeStorage;
}> {
  const storage = new FakeStorage();
  const guard = new ClientIpThrottlerGuard(
    { throttlers: [{ ttl: TTL, limit: LIMIT }] } as never,
    storage as never,
    new Reflector(),
  );
  await guard.onModuleInit();
  return { guard, storage };
}

/** A request from one IP carrying an attacker-chosen Bearer value. */
function forged(nonce: string): RequestShape {
  return {
    ip: '203.0.113.9',
    headers: { authorization: 'Bearer ' + nonce },
  };
}

describe('ClientIpThrottlerGuard — a forged Bearer must not buy a fresh bucket', () => {
  it('keys UNAUTHENTICATED auth routes on the IP, ignoring the Authorization header', async () => {
    const { guard, storage } = await makeGuard();

    await guard.canActivate(makeContext('AuthController', 'login', forged('nonce-1')));
    await guard.canActivate(makeContext('AuthController', 'login', forged('nonce-2')));
    await guard.canActivate(makeContext('AuthController', 'login', forged('nonce-3')));

    // THE bug, expressed exactly: three different Bearer values from one IP
    // must land in ONE counter. Against the unfixed guard these are three
    // distinct `tok:<sha256>` keys and the limit never fires.
    expect(new Set(storage.keys).size).toBe(1);
    expect(storage.hits.get(storage.keys[0] as string)).toBe(3);
  });

  it('still 429s a login flood that rotates the Bearer value on every request', async () => {
    const { guard } = await makeGuard();

    for (let i = 0; i < LIMIT; i += 1) {
      await expect(
        guard.canActivate(makeContext('AuthController', 'login', forged('nonce-' + String(i)))),
      ).resolves.toBe(true);
    }
    // The (limit+1)th attempt trips, despite a brand-new "token" each time.
    await expect(
      guard.canActivate(makeContext('AuthController', 'login', forged('nonce-final'))),
    ).rejects.toBeInstanceOf(ThrottlerException);
  });

  it.each([
    ['AuthController', 'forgotPassword'],
    ['AuthController', 'resetPassword'],
    ['AuthController', 'verifyTotp'],
    ['PlayerApiController', 'pair'],
    ['AdminAuthController', 'login'],
  ])(
    'forces IP keying on %s.%s (security-critical, must never be token-bucketed)',
    async (controller, handler) => {
      const { guard, storage } = await makeGuard();

      await guard.canActivate(makeContext(controller, handler, forged('a')));
      await guard.canActivate(makeContext(controller, handler, forged('b')));

      expect(new Set(storage.keys).size).toBe(1);
    },
  );

  it('keeps one resolved peer bucket despite rotating CF, XFF and Bearer values', async () => {
    const { guard, storage } = await makeGuard();

    for (const spoof of ['1.1.1.1', '2.2.2.2', '3.3.3.3']) {
      await guard.canActivate(
        makeContext('AuthController', 'login', {
          ip: '203.0.113.9',
          headers: {
            'cf-connecting-ip': spoof,
            'x-forwarded-for': spoof,
            authorization: 'Bearer ' + spoof,
          },
        }),
      );
    }

    expect(new Set(storage.keys).size).toBe(1);
    await guard.canActivate(makeContext('AuthController', 'login', forged('4')));
    await guard.canActivate(makeContext('AuthController', 'login', forged('5')));
    await expect(guard.canActivate(makeContext('AuthController', 'login', {
      ip: '203.0.113.9', headers: { 'cf-connecting-ip': '198.51.100.99' },
    }))).rejects.toBeInstanceOf(ThrottlerException);
  });
});

describe('ClientIpThrottlerGuard — the player hot path keeps per-screen fairness', () => {
  /** Storage keys from the per-principal check (the ceiling uses `ipceil:`). */
  function bucketKeys(storage: FakeStorage): string[] {
    // The ceiling and the principal check produce different tracker suffixes,
    // so they hash to different keys; the ceiling is always the FIRST call of
    // its pair. Compare set sizes instead of guessing which hash is which.
    return storage.keys;
  }

  it('gives each screen token its own bucket on the allow-listed polling routes', async () => {
    const { guard, storage } = await makeGuard();

    // Two screens behind ONE venue router — the live 429 on /player/config that
    // the token exception was originally written for.
    await guard.canActivate(makeContext('PlayerApiController', 'getConfig', forged('screen-a-token')));
    await guard.canActivate(makeContext('PlayerApiController', 'getConfig', forged('screen-b-token')));

    // 2 requests × (1 ceiling key + 1 principal key) = 3 distinct keys:
    // the shared ceiling key plus one bucket per screen.
    expect(new Set(bucketKeys(storage)).size).toBe(3);
  });

  it('bounds nonce rotation on the hot path with the per-IP ceiling', async () => {
    const { guard } = await makeGuard();

    // Each request presents a brand-new "token", so every per-screen bucket is
    // fresh — exactly the residual the ceiling exists to close.
    let thrown: unknown = null;
    for (let i = 0; i <= LIMIT * CEILING_MULTIPLIER + 1; i += 1) {
      try {
        await guard.canActivate(
          makeContext('PlayerApiController', 'getConfig', forged('rotating-' + String(i))),
        );
      } catch (error: unknown) {
        thrown = error;
        break;
      }
    }
    expect(thrown).toBeInstanceOf(ThrottlerException);
  });
});

/**
 * H2 (IPv6 variant, 2026-07-19) — a single attacker is routinely allocated an
 * entire /64, so keying on the FULL IPv6 address let them rotate the low 64
 * bits to mint a brand-new per-IP bucket per request, emptying the throttle the
 * same way a forged Bearer did. `ipBucketKey` collapses a real IPv6 address to
 * its /64 network prefix so the whole prefix shares one counter, while leaving
 * IPv4, IPv4-mapped IPv6, and the `unknown` sentinel untouched.
 */
describe('ipBucketKey — collapses IPv6 to its /64, everything else unchanged', () => {
  it('maps two DIFFERENT addresses in the SAME /64 to the SAME key', () => {
    // Low 64 bits rotated across the whole host range of one prefix.
    const low = ipBucketKey('2001:db8:1:2::1');
    const high = ipBucketKey('2001:db8:1:2:ffff:ffff:ffff:ffff');
    expect(low).toBe('2001:db8:1:2::/64');
    expect(high).toBe('2001:db8:1:2::/64');
    expect(low).toBe(high);
  });

  it('maps addresses in DIFFERENT /64s to DIFFERENT keys', () => {
    expect(ipBucketKey('2001:db8:1:2::1')).not.toBe(ipBucketKey('2001:db8:1:3::1'));
    // A different site prefix as well.
    expect(ipBucketKey('2001:db8:1:2::1')).not.toBe(ipBucketKey('2001:db8:99:2::1'));
  });

  it('canonicalises zero-compression and leading zeros to one prefix key', () => {
    // Same /64 written three ways (full, compressed, leading zeros) → one key.
    const key = '2001:db8:0:1::/64';
    expect(ipBucketKey('2001:0db8:0000:0001:0000:0000:0000:0001')).toBe(key);
    expect(ipBucketKey('2001:db8:0:1::1')).toBe(key);
    expect(ipBucketKey('2001:db8::1:0:0:0:1')).toBe(key);
  });

  it('leaves an IPv4 address unchanged', () => {
    expect(ipBucketKey('203.0.113.9')).toBe('203.0.113.9');
  });

  it('leaves an IPv4-mapped IPv6 address unchanged (single IPv4 host)', () => {
    expect(ipBucketKey('::ffff:203.0.113.5')).toBe('::ffff:203.0.113.5');
  });

  it('leaves the "unknown" sentinel unchanged', () => {
    expect(ipBucketKey('unknown')).toBe('unknown');
  });

  it('strips a zone id and surrounding brackets before collapsing', () => {
    expect(ipBucketKey('fe80:0:0:0::1%eth0')).toBe('fe80:0:0:0::/64');
    expect(ipBucketKey('[2001:db8:1:2::1]')).toBe('2001:db8:1:2::/64');
  });

  it('fails safe (returns the raw value) on an unparseable address', () => {
    // Two '::' runs — ambiguous — must not throw, must fall back to raw.
    expect(ipBucketKey('2001::db8::1')).toBe('2001::db8::1');
    // Too many groups.
    expect(ipBucketKey('1:2:3:4:5:6:7:8:9')).toBe('1:2:3:4:5:6:7:8:9');
  });
});

describe('ClientIpThrottlerGuard — IPv6 rotation cannot split the per-IP bucket', () => {
  it('lands two addresses from one /64 in ONE counter on an unauthenticated route', async () => {
    const { guard, storage } = await makeGuard();

    // Same attacker, same /64, two different full addresses (the rotation lever).
    for (const ip of ['2001:db8:1:2::1', '2001:db8:1:2:ffff:ffff:ffff:ffff']) {
      await guard.canActivate(
        makeContext('AuthController', 'login', {
          ip,
          headers: { authorization: 'Bearer nonce' },
        }),
      );
    }

    // storage keys are the throttler's hashed generateKey output, so assert
    // the OBSERVABLE consequence (one shared counter, two hits) rather than the
    // raw tracker string — the exact 'ip:.../64' key is proven by the direct
    // ipBucketKey unit tests above.
    expect(new Set(storage.keys).size).toBe(1);
    expect(storage.hits.get(storage.keys[0] as string)).toBe(2);
  });

  it('keeps distinct /64s in distinct counters', async () => {
    const { guard, storage } = await makeGuard();

    await guard.canActivate(
      makeContext('AuthController', 'login', { ip: '2001:db8:1:2::1', headers: {} }),
    );
    await guard.canActivate(
      makeContext('AuthController', 'login', { ip: '2001:db8:1:3::1', headers: {} }),
    );

    expect(new Set(storage.keys).size).toBe(2);
  });
});

describe('ClientIpThrottlerGuard — a VERIFIED principal outranks any header', () => {
  it('keys on req.user.id when an upstream guard has populated it', async () => {
    const { guard, storage } = await makeGuard();

    await guard.canActivate(
      makeContext('MediaController', 'list', {
        ip: '203.0.113.9',
        headers: { authorization: 'Bearer nonce-1' },
        user: { id: 'user-1' },
      }),
    );
    await guard.canActivate(
      makeContext('MediaController', 'list', {
        ip: '198.51.100.4',
        headers: { authorization: 'Bearer nonce-2' },
        user: { id: 'user-1' },
      }),
    );
    // Same verified user, different IPs and different raw tokens → one bucket.
    expect(new Set(storage.keys).size).toBe(1);

    await guard.canActivate(
      makeContext('MediaController', 'list', {
        ip: '203.0.113.9',
        headers: { authorization: 'Bearer nonce-1' },
        user: { id: 'user-2' },
      }),
    );
    // A different verified user gets their own bucket (no shared-IP starvation).
    expect(new Set(storage.keys).size).toBe(2);
  });

  it('keys on req.screen.id and req.apiKeyId when those are populated', async () => {
    const { guard, storage } = await makeGuard();

    await guard.canActivate(
      makeContext('ScreensController', 'show', {
        ip: '203.0.113.9',
        headers: { authorization: 'Bearer nonce-1' },
        screen: { id: 'screen-1' },
      }),
    );
    await guard.canActivate(
      makeContext('ScreensController', 'show', {
        ip: '203.0.113.9',
        headers: { authorization: 'Bearer nonce-2' },
        screen: { id: 'screen-1' },
      }),
    );
    expect(new Set(storage.keys).size).toBe(1);

    const agent = await makeGuard();
    await agent.guard.canActivate(
      makeContext('AgentController', 'listMedia', {
        ip: '203.0.113.9',
        headers: { authorization: 'Bearer nonce-1' },
        apiKeyId: 'key-1',
      }),
    );
    await agent.guard.canActivate(
      makeContext('AgentController', 'listMedia', {
        ip: '203.0.113.9',
        headers: { authorization: 'Bearer nonce-2' },
        apiKeyId: 'key-1',
      }),
    );
    expect(new Set(agent.storage.keys).size).toBe(1);
  });
});
