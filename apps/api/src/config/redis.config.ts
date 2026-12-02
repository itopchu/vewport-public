import { ConfigService } from '@nestjs/config';
import { RedisOptions } from 'ioredis';
import type { EnvConfig } from './app.config';

export function buildRedisOptions(
  config: ConfigService<EnvConfig, true>,
): RedisOptions {
  const password = config.get('REDIS_PASSWORD', { infer: true });
  const useTls = config.get('REDIS_TLS', { infer: true });

  return {
    host: config.get('REDIS_HOST', { infer: true }),
    port: config.get('REDIS_PORT', { infer: true }),
    db: config.get('REDIS_DB', { infer: true }),
    password: password && password.length > 0 ? password : undefined,
    tls: useTls ? {} : undefined,
    lazyConnect: false,
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  };
}
