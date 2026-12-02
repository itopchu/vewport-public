import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { QueryRunner } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import { buildTypeOrmOptions } from '../../../config/database.config';
import { SanitizedTypeOrmLogger } from '../sanitized-typeorm.logger';

describe('TypeORM diagnostic privacy', () => {
  const secret = 'CUSTOMER_PRIVATE_CONTENT_AND_CREDENTIAL';
  let error: jest.SpyInstance; let warn: jest.SpyInstance; let log: jest.SpyInstance;
  beforeEach(() => {
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => { error.mockRestore(); warn.mockRestore(); log.mockRestore(); });

  it.each([false, true])('never emits SQL/parameters/driver/runner content (diagnostics=%s)', diagnostics => {
    const logger = new SanitizedTypeOrmLogger(diagnostics);
    const runner = { data: { request: secret } } as unknown as QueryRunner;
    const failure = Object.assign(new Error(secret), { code: '23505', detail: secret });
    logger.logQuery('SELECT ' + secret, [secret], runner);
    logger.logQueryError(failure, '  INSERT ' + secret, [secret], runner);
    logger.logQueryError(secret, '/* ' + secret + ' */ SELECT 1', [secret], runner);
    logger.logQueryError(Object.assign(new Error(secret), { code: secret }), 'DELETE ' + secret, [secret], runner);
    logger.logQuerySlow(12.6, 'UPDATE ' + secret, [secret], runner);
    logger.logQuerySlow(Number.NaN, secret, [secret], runner);
    logger.logSchemaBuild(secret, runner); logger.logMigration(secret, runner);
    logger.log('warn', { secret }, runner); logger.log('info', secret, runner); logger.log('log', secret, runner);
    expect(error).toHaveBeenCalledTimes(3);
    expect(error.mock.calls[0][0]).toBe('Database query failed; kind=INSERT; code=23505');
    expect(error.mock.calls[1][0]).toBe('Database query failed; kind=OTHER; code=unclassified');
    expect(error.mock.calls[2][0]).toBe('Database query failed; kind=DELETE; code=unclassified');
    expect(error.mock.calls[0][1]).toContain('Sanitized database query failure');
    expect(warn.mock.calls[0][0]).toBe('Slow database query; kind=UPDATE; duration_ms=13');
    expect(warn.mock.calls[1][0]).toBe('Slow database query; kind=OTHER; duration_ms=unknown');
    expect(log).toHaveBeenCalledTimes(diagnostics ? 4 : 0);
    expect(JSON.stringify([error.mock.calls, warn.mock.calls, log.mock.calls])).not.toContain(secret);
  });

  it('keeps successful queries silent even in diagnostics to avoid poll log growth', () => {
    const logger = new SanitizedTypeOrmLogger(true);
    for (let index = 0; index < 100; index++) logger.logQuery('SELECT ' + secret, [secret]);
    expect(error).not.toHaveBeenCalled(); expect(warn).not.toHaveBeenCalled(); expect(log).not.toHaveBeenCalled();
  });

  it.each([false, true])('wires the safe runtime logger with synchronize disabled (DB_LOGGING=%s)', diagnostics => {
    const values: Record<string, unknown> = { NODE_ENV: 'production', DB_LOGGING: diagnostics, DB_SSL: false };
    const options = buildTypeOrmOptions({ get: (key: string) => values[key] } as unknown as ConfigService<EnvConfig, true>);
    expect(options.logger).toBeInstanceOf(SanitizedTypeOrmLogger);
    expect(options.migrationsTransactionMode).toBe('each');
    expect(options.synchronize).toBe(false); expect(options.migrationsRun).toBe(false);
    (options.logger as SanitizedTypeOrmLogger).logQueryError(new Error(secret), 'SELECT ' + secret, [secret]);
    expect(JSON.stringify(error.mock.calls)).not.toContain(secret);
  });
});
