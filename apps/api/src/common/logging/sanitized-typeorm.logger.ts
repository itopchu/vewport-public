import { Logger } from '@nestjs/common';
import type { Logger as TypeOrmLogger, QueryRunner } from 'typeorm';

/** SQL text, parameters, driver messages and runner context can contain customer secrets/content. */
export class SanitizedTypeOrmLogger implements TypeOrmLogger {
  private readonly logger = new Logger('Database');
  private readonly sqlStates = new Set(['23502', '23503', '23505', '23514', '40001', '40P01', '55P03', '57014', '22003', '22001', '22023', '08000', '08003', '08006', '57P01', '53300', '28P01']);

  constructor(private readonly diagnostics = false) {}

  logQuery(_query: string, _parameters?: unknown[], _runner?: QueryRunner): void {
    // Successful-query logging is deliberately disabled, including in diagnostic
    // mode: high-frequency polls must not create an unbounded metadata log.
    return;
  }

  logQueryError(error: string | Error, query: string, _parameters?: unknown[], _runner?: QueryRunner): void {
    const candidate: unknown = typeof error === 'object' && error !== null && 'code' in error ? error.code : null;
    const code = typeof candidate === 'string' && this.sqlStates.has(candidate) ? candidate : 'unclassified';
    this.logger.error('Database query failed; kind=' + this.queryKind(query) + '; code=' + code,
      new Error('Sanitized database query failure').stack);
  }

  logQuerySlow(time: number, query: string, _parameters?: unknown[], _runner?: QueryRunner): void {
    const duration = Number.isFinite(time) ? String(Math.max(0, Math.round(time))) : 'unknown';
    this.logger.warn('Slow database query; kind=' + this.queryKind(query) + '; duration_ms=' + duration);
  }

  logSchemaBuild(_message: string, _runner?: QueryRunner): void {
    if (this.diagnostics) this.logger.log('Database schema event');
  }

  logMigration(_message: string, _runner?: QueryRunner): void {
    if (this.diagnostics) this.logger.log('Database migration event');
  }

  log(level: 'log' | 'info' | 'warn', _message: unknown, _runner?: QueryRunner): void {
    if (!this.diagnostics) return;
    if (level === 'warn') this.logger.warn('Database driver warning');
    else this.logger.log('Database driver event');
  }

  private queryKind(query: string): string {
    const match = /^\s*(SELECT|INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|WITH)\b/i.exec(query.slice(0, 128));
    return match?.[1]?.toUpperCase() ?? 'OTHER';
  }
}
