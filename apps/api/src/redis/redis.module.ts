import { Global, Inject, Logger, Module, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { buildRedisOptions } from '../config/redis.config';
import type { EnvConfig } from '../config/app.config';
import { closeRedisConnection } from './close-redis-connection.util';
import { REDIS_CLIENT } from './redis.constants';

@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvConfig, true>): Redis => {
        const logger = new Logger('Redis');
        // QUIT gets its own graceful window below. When disconnect() is called,
        // do not add ioredis's default 2s graceful socket-end wait to shutdown.
        const client = new Redis({ ...buildRedisOptions(config), disconnectTimeout: 0 });
        let failureReported = false;
        client.on('error', (_error: unknown) => {
          if (failureReported) return;
          failureReported = true;
          logger.error('Redis connection failed', new Error('Redis connection context').stack);
        });
        client.on('ready', () => {
          failureReported = false;
          logger.log('Redis ready');
        });
        return client;
      },
    },
  ],
  exports: [REDIS_CLIENT],
})
export class RedisModule implements OnApplicationShutdown {
  private readonly logger = new Logger(RedisModule.name);
  private readonly shutdownTimeoutMs: number;
  private shutdownPromise: Promise<void> | undefined;

  constructor(
    @Inject(REDIS_CLIENT) private readonly client: Redis,
    config: ConfigService<EnvConfig, true>,
  ) {
    const timeout = config.get('REDIS_SHUTDOWN_TIMEOUT_MS', { infer: true });
    if (!Number.isSafeInteger(timeout) || timeout < 100 || timeout > 10_000) {
      throw new RangeError('Redis shutdown timeout is outside the supported range');
    }
    this.shutdownTimeoutMs = timeout;
  }

  onApplicationShutdown(): Promise<void> {
    // Every caller joins one closure attempt; never enqueue another QUIT behind it.
    this.shutdownPromise ??= this.disconnectGracefully();
    return this.shutdownPromise;
  }

  private async disconnectGracefully(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Redis shutdown deadline elapsed')), this.shutdownTimeoutMs);
        timer.unref();
      });
      await Promise.race([this.client.quit(), deadline]);
    } catch (_error: unknown) {
      this.logger.error('Redis graceful shutdown did not complete', new Error('Redis shutdown context').stack);
    } finally {
      if (timer) clearTimeout(timer);
      // A rejected/raced QUIT alone leaves offline/in-flight work and reconnects
      // alive. Local disconnect closes our connection even with a silent server.
      // This neither acknowledges queued work nor closes other clients/queues.
      await this.closeLocalConnection();
      this.logger.log('Redis local connection closed');
    }
  }

  private async closeLocalConnection(): Promise<void> {
    try {
      await closeRedisConnection(this.client, this.shutdownTimeoutMs);
    } catch (_error: unknown) {
      const failure = new Error('Redis local connection closure was not confirmed');
      this.logger.error(failure.message, failure.stack);
      throw failure;
    }
  }
}
