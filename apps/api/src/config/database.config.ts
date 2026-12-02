import { ConfigService } from '@nestjs/config';
import { TypeOrmModuleOptions } from '@nestjs/typeorm';
import { join } from 'path';
import type { EnvConfig } from './app.config';
import { SanitizedTypeOrmLogger } from '../common/logging/sanitized-typeorm.logger';

export function buildTypeOrmOptions(
  config: ConfigService<EnvConfig, true>,
): TypeOrmModuleOptions {
  const isProd = config.get('NODE_ENV', { infer: true }) === 'production';
  // Auto-run pending migrations on boot in dev (so a `git pull` + container
  // restart leaves the schema correct). Production deploys keep migrations
  // explicit per the README runbook. Operators can override either way via
  // DB_AUTO_MIGRATE in .env.
  const autoMigrateEnv = config.get('DB_AUTO_MIGRATE', { infer: true });
  const migrationsRun = autoMigrateEnv === undefined ? !isProd : autoMigrateEnv;

  return {
    type: 'postgres',
    host: config.get('DB_HOST', { infer: true }),
    port: config.get('DB_PORT', { infer: true }),
    database: config.get('DB_NAME', { infer: true }),
    username: config.get('DB_USER', { infer: true }),
    password: config.get('DB_PASSWORD', { infer: true }),
    ssl: config.get('DB_SSL', { infer: true }) ? { rejectUnauthorized: false } : false,
    logging: config.get('DB_LOGGING', { infer: true }) ? ['error', 'warn', 'migration'] : ['error'],
    logger: new SanitizedTypeOrmLogger(config.get('DB_LOGGING', { infer: true })),
    entities: [join(__dirname, '..', '**', '*.entity.{ts,js}')],
    migrations: [join(__dirname, '..', 'migrations', '*.{ts,js}')],
    migrationsTableName: 'migrations',
    // Enum additions must commit before later migrations can use their values.
    // Each migration remains atomic; a later failure resumes after committed files.
    migrationsTransactionMode: 'each',
    migrationsRun,
    synchronize: false,
    autoLoadEntities: true,
    retryAttempts: isProd ? 10 : 3,
    retryDelay: 3000,
  };
}
