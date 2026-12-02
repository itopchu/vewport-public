import 'reflect-metadata';
import { EventEmitter } from 'node:events';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import type { EnvConfig } from '../../config/app.config';
import { RedisModule } from '../redis.module';

function fixture(quit: () => Promise<string>, timeout = 1500) {
  const socket = Object.assign(new EventEmitter(), { status: 'ready', quit: jest.fn(quit) });
  const client = Object.assign(socket, { disconnect: jest.fn(() => { socket.status = 'end'; socket.emit('end'); }) });
  const config = { get: (): number => timeout } as unknown as ConfigService<EnvConfig, true>;
  return { client, module: new RedisModule(client as unknown as Redis, config) };
}

describe('shared Redis shutdown', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('joins concurrent/repeated shutdown calls and locally disconnects after QUIT', async () => {
    const f = fixture(async () => 'OK');
    const first = f.module.onApplicationShutdown();
    expect(f.module.onApplicationShutdown()).toBe(first);
    await first;
    await f.module.onApplicationShutdown();
    expect(f.client.quit).toHaveBeenCalledTimes(1);
    expect(f.client.disconnect).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('closes locally at the deadline when QUIT never settles', async () => {
    const f = fixture(() => new Promise<string>(() => undefined));
    const stopped = f.module.onApplicationShutdown();
    await jest.advanceTimersByTimeAsync(1499);
    expect(f.client.disconnect).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await stopped;
    expect(f.client.disconnect).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('closes and logs only private local context when the driver rejects', async () => {
    const f = fixture(async () => { throw new Error('private-redis-user-payload'); });
    await f.module.onApplicationShutdown();
    expect(f.client.disconnect).toHaveBeenCalledTimes(1);
    expect(Logger.prototype.error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(jest.mocked(Logger.prototype.error).mock.calls)).not.toContain('private-redis-user-payload');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('observes a late rejected QUIT after timing out without another close or log', async () => {
    let rejectQuit: ((error: Error) => void) | undefined;
    const f = fixture(() => new Promise<string>((_resolve, reject) => { rejectQuit = reject; }));
    const stopped = f.module.onApplicationShutdown();
    await jest.advanceTimersByTimeAsync(1500);
    await stopped;
    rejectQuit?.(new Error('private-late-rejection'));
    await Promise.resolve();
    expect(f.client.disconnect).toHaveBeenCalledTimes(1);
    expect(Logger.prototype.error).toHaveBeenCalledTimes(1);
  });

  it('fails privately within a second bounded phase if local closure is not confirmed', async () => {
    const f = fixture(async () => 'OK');
    f.client.disconnect.mockImplementation(() => undefined);
    const stopped = f.module.onApplicationShutdown();
    const assertion = expect(stopped).rejects.toThrow('Redis local connection closure was not confirmed');
    await jest.advanceTimersByTimeAsync(1500);
    await assertion;
    expect(f.client.disconnect).toHaveBeenCalledTimes(1);
    expect(f.client.listenerCount('end')).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it.each([0, 99, 10_001, Number.NaN, Number.POSITIVE_INFINITY, 1.5])(
    'rejects an invalid shutdown timeout %s', timeout => {
      expect(() => fixture(async () => 'OK', timeout)).toThrow(RangeError);
    },
  );
});
