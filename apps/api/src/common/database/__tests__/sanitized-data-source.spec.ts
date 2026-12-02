import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { inspect } from 'node:util';
import { DataSource, QueryFailedError } from 'typeorm';
import { SanitizedDataSource } from '../sanitized-data-source.util';
import { SanitizedTypeOrmLogger } from '../../logging/sanitized-typeorm.logger';

describe('Database initialization and migration error boundary', () => {
  const secret = 'SYNTHETIC_CUSTOMER_CONTENT_PARAMETER_AND_DRIVER_DETAIL';
  const failure = () => new QueryFailedError('SELECT ' + secret, [secret], Object.assign(new Error(secret), { detail: secret, code: '22P02' }));

  it.each(['initialize', 'runMigrations', 'undoLastMigration'] as const)('sanitizes %s before a framework/CLI can format the complete exception', async method => {
    const original = jest.spyOn(DataSource.prototype, method).mockRejectedValueOnce(failure());
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const source = new SanitizedDataSource({ type: 'postgres' });
      expect(source.logger).toBeInstanceOf(SanitizedTypeOrmLogger);
      let thrown: unknown;
      try { await source[method](); } catch (error: unknown) { thrown = error; }
      expect(thrown).toBeInstanceOf(Error); expect(thrown).not.toBeInstanceOf(QueryFailedError);
      expect(thrown).not.toHaveProperty('query'); expect(thrown).not.toHaveProperty('parameters');
      expect(thrown).not.toHaveProperty('driverError'); expect(thrown).not.toHaveProperty('cause');
      expect(inspect(thrown, { showHidden: true })).not.toContain(secret);
      expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
      expect(log).toHaveBeenCalledTimes(1);
    } finally { original.mockRestore(); log.mockRestore(); }
  });

  it('keeps Nest TypeORM automatic-startup retry diagnostics free of the original failure', async () => {
    const original = jest.spyOn(DataSource.prototype, 'initialize').mockRejectedValue(failure());
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      await expect(Test.createTestingModule({ imports: [TypeOrmModule.forRootAsync({
        useFactory: () => ({ type: 'postgres' as const, autoLoadEntities: true, migrationsRun: true, retryAttempts: 1, retryDelay: 0 }),
        dataSourceFactory: async options => { if (!options) throw new Error('Missing synthetic options'); return new SanitizedDataSource(options); },
      })] }).compile()).rejects.toThrow('Database initialization failed.');
      expect(log.mock.calls.some(call => String(call[0]).includes('Unable to connect to the database'))).toBe(true);
      expect(inspect(log.mock.calls, { depth: 8, showHidden: true })).not.toContain(secret);
    } finally { original.mockRestore(); log.mockRestore(); }
  });
});
