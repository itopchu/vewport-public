import type { Redis } from 'ioredis';

/**
 * Minimal in-memory ioredis stand-in for the AuthService specs.
 *
 * Only the commands the 2FA attempt budget and the challenge single-use marker
 * actually issue are implemented — `INCR`, `EXPIRE`, `DEL`, and `SET … EX … NX`
 * — with `SET NX` returning `null` on an existing key, which is the exact
 * signal `consumeTotpChallenge` relies on to detect a replay. Anything else is
 * deliberately absent so a spec that starts depending on a new command fails
 * loudly rather than silently passing against a permissive mock.
 *
 * TTLs are recorded but not enforced: no spec asserts expiry timing, and a real
 * clock would make them flaky. `expireCalls` is exposed so a spec can still
 * assert that a counter was armed with a TTL (an un-armed counter leaks forever
 * — the bug the assertion guards).
 */
export interface FakeRedis {
  redis: Redis;
  store: Map<string, string>;
  counters: Map<string, number>;
  expireCalls: Array<{ key: string; seconds: number }>;
  /** Every `publish(channel, message)` the service issued, for eviction assertions. */
  publishes: Array<{ channel: string; message: string }>;
  /** Force the next command of this name to reject, to drive the fail-closed paths. */
  failNext: (command: 'incr' | 'set' | 'del') => void;
}

export function makeFakeRedis(): FakeRedis {
  const store = new Map<string, string>();
  const counters = new Map<string, number>();
  const expireCalls: Array<{ key: string; seconds: number }> = [];
  const publishes: Array<{ channel: string; message: string }> = [];
  const failing = new Set<string>();

  function guard(command: string): void {
    if (failing.delete(command)) {
      throw new Error('simulated Redis failure: ' + command);
    }
  }

  const fake = {
    async incr(key: string): Promise<number> {
      guard('incr');
      const next = (counters.get(key) ?? 0) + 1;
      counters.set(key, next);
      return next;
    },
    async expire(key: string, seconds: number): Promise<number> {
      expireCalls.push({ key, seconds });
      return 1;
    },
    /**
     * Stands in for the single Lua script the 2FA attempt budget runs
     * (`INCR` + first-write `EXPIRE`). It guards on `'incr'` so `failNext('incr')`
     * still drives the fail-closed path, increments the same `counters` map, and
     * records the TTL in `expireCalls` on the first write — so the existing
     * counter/expire/fail-closed assertions read identically to the old
     * two-command implementation while proving the atomic path is exercised.
     */
    async eval(
      _script: string,
      _numKeys: number,
      key: string,
      seconds: string,
    ): Promise<number> {
      guard('incr');
      const next = (counters.get(key) ?? 0) + 1;
      counters.set(key, next);
      if (next === 1) expireCalls.push({ key, seconds: Number(seconds) });
      return next;
    },
    async publish(channel: string, message: string): Promise<number> {
      publishes.push({ channel, message });
      return 0;
    },
    async del(...keys: string[]): Promise<number> {
      guard('del');
      let removed = 0;
      for (const key of keys) {
        if (store.delete(key)) removed += 1;
        if (counters.delete(key)) removed += 1;
      }
      return removed;
    },
    async set(
      key: string,
      value: string,
      ...rest: unknown[]
    ): Promise<'OK' | null> {
      guard('set');
      const nx = rest.includes('NX');
      if (nx && store.has(key)) {
        return null; // the replay signal
      }
      store.set(key, value);
      return 'OK';
    },
  };

  return {
    redis: fake as unknown as Redis,
    store,
    counters,
    expireCalls,
    publishes,
    failNext: (command) => {
      failing.add(command);
    },
  };
}
