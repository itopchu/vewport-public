import { Logger } from '@nestjs/common';
import type { INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { Redis } from 'ioredis';
import type { ServerOptions, Server as SocketServer } from 'socket.io';
import { REDIS_CLIENT } from '../redis/redis.constants';

/**
 * Socket.IO adapter that fans messages out via Redis pub/sub so multiple API
 * instances can broadcast to the same namespace/room. Pub and sub clients are
 * duplicates of the application-wide REDIS_CLIENT — they inherit connection
 * settings but occupy independent TCP sockets (ioredis requires a dedicated
 * connection for subscriber mode). Both are auto-connected by ioredis because
 * the base client uses `lazyConnect: false`.
 */
export class RedisIoAdapter extends IoAdapter {
  private readonly logger = new Logger(RedisIoAdapter.name);
  private pub: Redis | null = null;
  private sub: Redis | null = null;

  constructor(private readonly app: INestApplicationContext) {
    super(app);
  }

  async connectToRedis(): Promise<void> {
    const base = this.app.get<Redis>(REDIS_CLIENT);
    this.pub = base.duplicate();
    this.sub = base.duplicate();

    await Promise.all([waitUntilReady(this.pub), waitUntilReady(this.sub)]);
    this.logger.log('Redis pub/sub clients ready for Socket.IO adapter');
  }

  override createIOServer(port: number, options?: ServerOptions): SocketServer {
    const server = super.createIOServer(port, options) as SocketServer;
    if (!this.pub || !this.sub) {
      throw new Error(
        'RedisIoAdapter.connectToRedis() must be awaited before createIOServer',
      );
    }
    server.adapter(createAdapter(this.pub, this.sub));
    this.logger.log('Socket.IO server wired with Redis adapter');
    return server;
  }

  async dispose(): Promise<void> {
    const tasks: Promise<unknown>[] = [];
    if (this.pub) {
      tasks.push(this.pub.quit().catch(() => undefined));
    }
    if (this.sub) {
      tasks.push(this.sub.quit().catch(() => undefined));
    }
    await Promise.all(tasks);
    this.pub = null;
    this.sub = null;
  }
}

function waitUntilReady(client: Redis): Promise<void> {
  if (client.status === 'ready') {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const onReady = (): void => {
      cleanup();
      resolve();
    };
    const onError = (err: Error): void => {
      cleanup();
      reject(err);
    };
    const cleanup = (): void => {
      client.off('ready', onReady);
      client.off('error', onError);
    };
    client.once('ready', onReady);
    client.once('error', onError);
  });
}
