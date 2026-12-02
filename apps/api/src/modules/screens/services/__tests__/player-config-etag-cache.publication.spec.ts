import { Logger } from '@nestjs/common';
import { EventEmitter } from 'node:events';
import type { Redis } from 'ioredis';
import { CACHE_REDIS_OPERATION_TIMEOUT_MS } from '../../../../redis/bounded-redis.util';
import { orgConfigEpochKey, PlayerConfigEtagCacheService, screenConfigEtagKey } from '../player-config-etag-cache.service';

const ORG = '11111111-1111-4111-8111-111111111111';
const SCREEN = '22222222-2222-4222-8222-222222222222';
class OwnedRedis extends EventEmitter {
  status = 'ready';
  incr = jest.fn(async (_key: string): Promise<unknown> => 1);
  del = jest.fn(async (_key: string): Promise<unknown> => 0);
  disconnect = jest.fn(() => { this.status = 'end'; this.emit('end'); });
}
function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>(accept => { resolve = accept; });
  return { promise, resolve };
}
const live: PlayerConfigEtagCacheService[] = [];
function fixture() {
  const owned = new OwnedRedis();
  const parent = Object.assign(new EventEmitter(), { status: 'ready', disconnect: jest.fn(), duplicate: jest.fn((_options: unknown) => owned) });
  const service = new PlayerConfigEtagCacheService(parent as unknown as Redis); live.push(service);
  return { service, owned, parent };
}
async function flush(): Promise<void> { for (let turn = 0; turn < 12; turn++) await Promise.resolve(); }

describe('Publication cache invalidation requires confirmed acknowledgements', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    for (const service of live.splice(0)) service.onApplicationShutdown();
    jest.clearAllTimers(); jest.useRealTimers(); jest.restoreAllMocks();
  });

  it('awaits INCR before DEL and accepts a zero-key DEL acknowledgement', async () => {
    const f = fixture(), epoch = deferred(); f.owned.incr.mockReturnValueOnce(epoch.promise);
    const work = f.service.invalidateForPublication(ORG, SCREEN);
    expect(f.owned.incr).toHaveBeenCalledWith(orgConfigEpochKey(ORG));
    expect(f.owned.del).not.toHaveBeenCalled();
    epoch.resolve(3); await work;
    expect(f.owned.del).toHaveBeenCalledWith(screenConfigEtagKey(SCREEN));
    expect(f.parent.duplicate).toHaveBeenCalledWith(expect.objectContaining({ enableOfflineQueue: false, maxRetriesPerRequest: 0, autoResendUnfulfilledCommands: false }));
    expect(f.parent.disconnect).not.toHaveBeenCalled();
  });

  it.each([null, undefined, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1'])('refuses invalid epoch ACK %p before deleting', async invalid => {
    const f = fixture(); f.owned.incr.mockResolvedValueOnce(invalid);
    await expect(f.service.invalidateForPublication(ORG, SCREEN)).rejects.toThrow('epoch acknowledgement');
    expect(f.owned.del).not.toHaveBeenCalled();
  });

  it.each([null, undefined, -1, 0.5, Number.MAX_SAFE_INTEGER + 1, '0'])('refuses invalid DEL ACK %p', async invalid => {
    const f = fixture(); f.owned.del.mockResolvedValueOnce(invalid);
    await expect(f.service.invalidateForPublication(ORG, SCREEN)).rejects.toThrow('invalidation acknowledgement');
    expect(f.owned.incr).toHaveBeenCalledTimes(1); expect(f.owned.del).toHaveBeenCalledTimes(1);
  });

  it.each(['not-ready', 'stopped'] as const)('refuses %s cache state without queuing commands', async state => {
    const f = fixture();
    if (state === 'not-ready') f.owned.status = 'wait'; else f.service.onApplicationShutdown();
    await expect(f.service.invalidateForPublication(ORG, SCREEN)).rejects.toThrow('epoch acknowledgement');
    expect(f.owned.incr).not.toHaveBeenCalled(); expect(f.owned.del).not.toHaveBeenCalled();
  });

  it('turns rejected Redis commands into strict failure with sanitized logs', async () => {
    const f = fixture(); f.owned.incr.mockRejectedValueOnce(new Error('PRIVATE_REDIS_PUBLICATION_MARKER'));
    await expect(f.service.invalidateForPublication(ORG, SCREEN)).rejects.toThrow('epoch acknowledgement');
    const logged = jest.mocked(Logger.prototype.error).mock.calls.flatMap(call => call.map(value =>
      value instanceof Error ? value.stack ?? value.message : typeof value === 'string' ? value : JSON.stringify(value))).join('\n');
    expect(logged).not.toContain('PRIVATE_REDIS_PUBLICATION_MARKER'); expect(f.owned.del).not.toHaveBeenCalled();
  });

  it('bounds a missing epoch reply and cannot resume DEL after its late acknowledgement', async () => {
    const f = fixture(), epoch = deferred(); f.owned.incr.mockReturnValueOnce(epoch.promise);
    const outcome = f.service.invalidateForPublication(ORG, SCREEN).then(() => null, (error: unknown) => error);
    await jest.advanceTimersByTimeAsync(CACHE_REDIS_OPERATION_TIMEOUT_MS);
    expect(await outcome).toMatchObject({ message: 'Publication cache epoch acknowledgement is unavailable' });
    epoch.resolve(2); await flush(); expect(f.owned.del).not.toHaveBeenCalled();
  });

  it('rejects shutdown during the epoch await before allowing DEL', async () => {
    const f = fixture(), epoch = deferred(); f.owned.incr.mockReturnValueOnce(epoch.promise);
    const outcome = f.service.invalidateForPublication(ORG, SCREEN).then(() => null, (error: unknown) => error);
    f.service.onApplicationShutdown(); epoch.resolve(2);
    expect(await outcome).toMatchObject({ message: 'Publication cache epoch acknowledgement is unavailable' });
    expect(f.owned.del).not.toHaveBeenCalled(); expect(f.owned.disconnect).toHaveBeenCalledTimes(1);
  });
});
