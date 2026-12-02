import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { DataSourceOptions, Migration } from 'typeorm';
import { SanitizedTypeOrmLogger } from '../logging/sanitized-typeorm.logger';

/** Protect framework retry/CLI sinks as well as TypeORM's own query logger. */
export class SanitizedDataSource extends DataSource {
  private readonly failureLogger = new Logger('Database');

  constructor(options: DataSourceOptions) {
    super({ ...options, logger: options.logger instanceof SanitizedTypeOrmLogger ? options.logger : new SanitizedTypeOrmLogger() });
  }

  override async initialize(): Promise<this> {
    try { return await super.initialize(); }
    catch (_error: unknown) { throw this.failure('initialization'); }
  }

  override async runMigrations(options?: Parameters<DataSource['runMigrations']>[0]): Promise<Migration[]> {
    try { return await super.runMigrations(options); }
    catch (_error: unknown) { throw this.failure('migration apply'); }
  }

  override async undoLastMigration(options?: Parameters<DataSource['undoLastMigration']>[0]): Promise<void> {
    try { await super.undoLastMigration(options); }
    catch (_error: unknown) { throw this.failure('migration rollback'); }
  }

  private failure(stage: 'initialization' | 'migration apply' | 'migration rollback'): Error {
    // No driver exception/cause is attached: Nest retry and TypeORM CLI format
    // the entire error object, including non-enumerable stacks/extra properties.
    const failure = new Error('Database ' + stage + ' failed. Review migration state and sanitized database diagnostics before retrying.');
    this.failureLogger.error('Database ' + stage + ' failed', failure.stack);
    return failure;
  }
}
