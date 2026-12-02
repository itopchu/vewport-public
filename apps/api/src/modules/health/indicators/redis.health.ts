import { Inject, Injectable, Logger } from '@nestjs/common';
import { HealthCheckError, HealthIndicator, HealthIndicatorResult } from '@nestjs/terminus';
import { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../../../redis/redis.constants';

@Injectable()
export class RedisHealthIndicator extends HealthIndicator {
  private readonly logger = new Logger(RedisHealthIndicator.name);

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {
    super();
  }

  async pingCheck(key: string): Promise<HealthIndicatorResult> {
    try {
      const pong = await this.redis.ping();
      if (pong !== 'PONG') {
        this.logger.error('Redis ping returned unexpected response: ' + pong);
        throw new HealthCheckError('Redis ping failed', this.getStatus(key, false));
      }
      // Public /health carries liveness ONLY — never the ping response or the
      // raw ioredis error (which leaks the internal host/port). The real cause
      // is written to the server log for operators.
      return this.getStatus(key, true);
    } catch (error: unknown) {
      if (error instanceof HealthCheckError) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error('Redis ping failed: ' + message);
      throw new HealthCheckError('Redis ping failed', this.getStatus(key, false));
    }
  }
}
