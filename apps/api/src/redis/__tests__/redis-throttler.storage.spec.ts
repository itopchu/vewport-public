import { Logger, ServiceUnavailableException } from '@nestjs/common';
import type Redis from 'ioredis';
import { RedisThrottlerStorage } from '../redis-throttler.storage';

function fixture(result: unknown = [1, 60_000], error?: unknown) {
  const evalCommand = jest.fn(async (..._args: unknown[]): Promise<unknown> => {
    if (error) throw error;
    return result;
  });
  const listeners = new Map<string, (error?: unknown) => void>();
  const disconnect = jest.fn();
  const client = { eval: evalCommand, on: (event: string, listener: (error?: unknown) => void) => listeners.set(event, listener), disconnect };
  const duplicate = jest.fn(() => client);
  const storage = new RedisThrottlerStorage({ duplicate } as unknown as Redis, { commandTimeoutMs: 1500 });
  return { storage, evalCommand, duplicate, disconnect, listeners };
}

describe('RedisThrottlerStorage atomic command boundary', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => { jest.restoreAllMocks(); });

  it('sends one namespaced Lua command and returns the current fixed-window count', async () => {
    const f = fixture([4, 12_345]);
    expect(await f.storage.increment('ip-hash', 60_000)).toEqual({ totalHits: 4, timeToExpire: 13 });
    expect(f.evalCommand).toHaveBeenCalledTimes(1);
    expect(f.evalCommand).toHaveBeenCalledWith(expect.any(String), 1, 'throttle:ip-hash', '60000');
    // Lua behavior and concurrency are exercised against real Redis separately;
    // this mock deliberately does not implement the production script in JS.
  });

  it('owns a bounded duplicate without changing the supplied job/shared client policy', async () => {
    const f = fixture();
    expect(f.duplicate).toHaveBeenCalledWith({
      commandTimeout: 1500, socketTimeout: 1500, connectTimeout: 1500,
      lazyConnect: false,
      enableOfflineQueue: false, maxRetriesPerRequest: 0,
      autoResendUnfulfilledCommands: false, connectionName: 'vewport-rate-limit',
    });
    expect(await f.storage.increment('healthy', 60_000)).toEqual({ totalHits: 1, timeToExpire: 60 });
    f.storage.onApplicationShutdown();
    f.storage.onApplicationShutdown();
    expect(f.disconnect).toHaveBeenCalledTimes(1);
    await expect(f.storage.increment('closed', 60_000)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(f.evalCommand).toHaveBeenCalledTimes(1);
  });

  it('logs a private connection failure once until ready, without throwing in the event handler', () => {
    const f = fixture();
    f.listeners.get('error')?.(new Error('private-redis-endpoint'));
    f.listeners.get('error')?.(new Error('private-redis-endpoint'));
    expect(Logger.prototype.error).toHaveBeenCalledTimes(1);
    f.listeners.get('ready')?.();
    f.listeners.get('error')?.(new Error('private-redis-endpoint'));
    expect(Logger.prototype.error).toHaveBeenCalledTimes(2);
    f.storage.onApplicationShutdown();
    f.listeners.get('error')?.(new Error('private-redis-endpoint'));
    expect(Logger.prototype.error).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(jest.mocked(Logger.prototype.error).mock.calls)).not.toContain('private-redis-endpoint');
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'refuses invalid TTL %s before a counter can be created', async ttl => {
      const f = fixture();
      await expect(f.storage.increment('ip-hash', ttl)).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(f.evalCommand).not.toHaveBeenCalled();
    },
  );

  it.each([null, '1', [], [1], [1, 1000, 3], [0, 1000], [1, -1], [1.1, 1000], [1, Number.NaN], ['1', 1000], [Number.MAX_SAFE_INTEGER + 1, 1000]].map(result => [result]))(
    'fails closed on an invalid Redis result %#', async result => {
      const f = fixture(result);
      await expect(f.storage.increment('ip-hash', 60_000)).rejects.toBeInstanceOf(ServiceUnavailableException);
    },
  );

  it('accepts a near-expiry zero TTL without extending the window', async () => {
    const f = fixture([2, 0]);
    expect(await f.storage.increment('ip-hash', 60_000)).toEqual({ totalHits: 2, timeToExpire: 0 });
    expect(f.evalCommand).toHaveBeenCalledTimes(1);
  });

  it('returns a private retryable503 when Redis fails rather than admitting the request', async () => {
    const f = fixture(undefined, new Error('synthetic-private-redis-key-and-credential'));
    await expect(f.storage.increment('private-tracker', 60_000)).rejects.toBeInstanceOf(ServiceUnavailableException);
    const events = JSON.stringify(jest.mocked(Logger.prototype.error).mock.calls);
    expect(events).not.toContain('synthetic-private');
    expect(events).not.toContain('private-tracker');
    expect(Logger.prototype.error).toHaveBeenCalledWith('Rate-limit storage check failed', expect.any(String));
  });
});
