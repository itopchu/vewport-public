import 'reflect-metadata';
import { resolve } from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { validateEnv } from './app.config';
import { SanitizedTypeOrmLogger } from '../common/logging/sanitized-typeorm.logger';
import { SanitizedDataSource } from '../common/database/sanitized-data-source.util';

// Repo-root .env is the single source of truth for local dev. When this
// file is imported by the api service, the working directory varies:
//   - `pnpm seed:demo` from repo root  -> cwd is repo root
//   - `pnpm --filter @vewport/api seed` -> cwd is apps/api
//   - api running in Docker -> env vars are set directly by docker-compose
//     and dotenv is essentially a no-op
// Load the repo-root .env explicitly so all three cases work without a
// stale apps/api/.env shadowing the canonical config.
loadDotenv({ path: resolve(__dirname, '../../../../.env') });
loadDotenv(); // backwards-compat: also try cwd
loadDotenv({ path: '.env.local', override: false });

const env = validateEnv(process.env);

export const AppDataSource = new SanitizedDataSource({
  type: 'postgres',
  host: env.DB_HOST,
  port: env.DB_PORT,
  database: env.DB_NAME,
  username: env.DB_USER,
  password: env.DB_PASSWORD,
  ssl: env.DB_SSL ? { rejectUnauthorized: false } : false,
  entities: [__dirname + '/../**/*.entity.{ts,js}'],
  migrations: [__dirname + '/../migrations/*.{ts,js}'],
  migrationsTableName: 'migrations',
  // Keep CLI and boot migration semantics identical (PostgreSQL enum visibility).
  migrationsTransactionMode: 'each',
  synchronize: false,
  logging: env.DB_LOGGING ? ['error', 'warn', 'migration'] : ['error'],
  logger: new SanitizedTypeOrmLogger(env.DB_LOGGING),
});
