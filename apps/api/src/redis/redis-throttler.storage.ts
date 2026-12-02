import type { ThrottlerStorage } from '@nestjs/throttler';
import type { Redis } from 'ioredis';
import { Logger, ServiceUnavailableException, type OnApplicationShutdown } from '@nestjs/common';

/**
 * Shape `@nestjs/throttler`'s `increment` must resolve to. The package
 * exports the `ThrottlerStorage` interface but not this record type, so
 * it is declared locally — structurally identical, so `implements
 * ThrottlerStorage` still holds.
 */
interface ThrottlerStorageRecord {
  totalHits: number;
  timeToExpire: number;
}

/** Namespace for throttler counters so they never collide with app keys. */
const KEY_PREFIX = 'throttle:';

/** Create/repair the expiry in the same indivisible Redis command as INCR. */
const INCREMENT_WITH_EXPIRY = `
local hits = redis.call('INCR', KEYS[1])
local remaining = redis.call('PTTL', KEYS[1])
if hits == 1 or remaining < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  remaining = tonumber(ARGV[1])
end
return {hits, remaining}
`;

/**
 * Redis-backed {@link ThrottlerStorage}.
 *
 * `@nestjs/throttler`'s default storage is an in-process `Map`, so each
 * API replica counts requests on its own — running N replicas makes the
 * effective rate limit N× the configured one, and every restart wipes
 * the counters. This keeps the per-key hit counter in Redis (shared
 * across replicas, survives restarts) with the standard fixed-window
 * atomic `INCR` + `PEXPIRE` pattern. Separate awaited commands can leave
 * permanent counters if the caller dies after INCR; one-off keys might never
 * be hit again for the old read-time repair to run.
 *
 * Contract (mirrors the in-memory `ThrottlerStorageService`): `ttl`
 * arrives in milliseconds; `timeToExpire` is returned in seconds.
 */
export class RedisThrottlerStorage implements ThrottlerStorage, OnApplicationShutdown {
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private readonly redis: Redis;
  private stopping = false;
  private connectionFailureLogged = false;

  constructor(redis: Redis, options: { commandTimeoutMs: number }) {
    if (!options || !Number.isSafeInteger(options.commandTimeoutMs) || options.commandTimeoutMs < 1) {
      throw new ServiceUnavailableException('Rate-limit connection configuration is unavailable');
    }
    // BullMQ/shared Redis keeps its existing connection policy. Only this HTTP
    // fence owns a bounded duplicate. A command timeout alone does not clear an
    // unresponsive socket's queue: the native socket timeout also closes it.
    this.redis = redis.duplicate({
      commandTimeout: options.commandTimeoutMs,
      socketTimeout: options.commandTimeoutMs,
      connectTimeout: options.commandTimeoutMs,
      lazyConnect: false,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      autoResendUnfulfilledCommands: false,
      connectionName: 'vewport-rate-limit',
    });
    this.redis.on('error', () => {
      if (this.stopping || this.connectionFailureLogged) return;
      this.connectionFailureLogged = true;
      this.logger.error('Rate-limit Redis connection failed', new Error('Rate-limit Redis connection failed').stack);
    });
    this.redis.on('ready', () => {
      this.connectionFailureLogged = false;
      this.logger.log('Rate-limit Redis connection ready');
    });
  }

  onApplicationShutdown(): void {
    if (this.stopping) return;
    this.stopping = true;
    // QUIT itself could wait behind a stalled server. Disconnect is local and
    // stops reconnecting; uncertain completed increments retain atomic expiry.
    this.redis.disconnect();
    this.logger.log('Rate-limit Redis connection closed');
  }

  async increment(key: string, ttl: number): Promise<ThrottlerStorageRecord> {
    try {
      if (this.stopping) throw new Error('Rate-limit storage is closing');
      // Redis scripts do not roll back earlier writes on a script error. A bad
      // expiry must be refused before it could strand an incremented counter.
      if (!Number.isSafeInteger(ttl) || ttl < 1) throw new Error('Invalid throttle window');
      const raw: unknown = await this.redis.eval(INCREMENT_WITH_EXPIRY, 1, KEY_PREFIX + key, String(ttl));
      if (!Array.isArray(raw) || raw.length !== 2) throw new Error('Invalid throttle response');
      const [totalHits, pttl]: unknown[] = raw;
      if (typeof totalHits !== 'number' || !Number.isSafeInteger(totalHits) || totalHits < 1 ||
          typeof pttl !== 'number' || !Number.isSafeInteger(pttl) || pttl < 0) {
        throw new Error('Invalid throttle response');
      }
      return { totalHits, timeToExpire: Math.ceil(pttl / 1000) };
    } catch {
      this.logger.error('Rate-limit storage check failed', new Error('Rate-limit storage check failed').stack);
      throw new ServiceUnavailableException('Request limiting is temporarily unavailable — please retry');
    }
  }
}
