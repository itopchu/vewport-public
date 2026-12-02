import { ConflictException } from '@nestjs/common';
import { QueryFailedError, type DataSource, type EntityManager } from 'typeorm';

/**
 * Only for SQL-only reviewed aggregates: no provider/notification I/O in work.
 * TypeORM rolls back before transaction() rejects. PostgreSQL40001/40P01 mean
 * the entire attempt aborted, so fresh bounded attempts cannot replay a commit.
 * Connection loss and unknown errors retain the caller's uncertain-outcome path.
 */
export async function withAgentTransaction<T>(source: DataSource, work: (manager: EntityManager) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await source.transaction('REPEATABLE READ', work); }
    catch (error: unknown) {
      const driver: unknown = error instanceof QueryFailedError ? error.driverError : null;
      const rolledBackConflict = driver !== null && typeof driver === 'object' && 'code' in driver
        && (driver.code === '40001' || driver.code === '40P01');
      if (!rolledBackConflict) throw error;
      if (attempt >= 2) throw new ConflictException({ code: 'AGENT_TRANSACTION_BUSY',
        message: 'Concurrent workspace activity prevented this transaction. Recover or retry the same operation and request identity.' });
    }
  }
}
