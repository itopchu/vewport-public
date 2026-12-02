import { ConflictException, ForbiddenException } from '@nestjs/common';
import { QueryFailedError, type DataSource, type EntityManager } from 'typeorm';
import { withAgentTransaction } from '../agent-transaction.util';

function pgFailure(code: string): QueryFailedError<Error & { code: string }> {
  return new QueryFailedError('SYNTHETIC_PRIVATE_QUERY', ['SYNTHETIC_PRIVATE_PARAMETER'],
    Object.assign(new Error('SYNTHETIC_PRIVATE_DRIVER_DETAIL'), { code }));
}

/** Simulated TypeORM transaction lifecycle; this is not PostgreSQL rollback proof. */
function fixture(failures: readonly (unknown | null)[] = []) {
  const managers: EntityManager[] = [], committed: unknown[] = [], trace: string[] = [];
  const transaction = jest.fn(async <T>(isolation: string, run: (manager: EntityManager) => Promise<T>): Promise<T> => {
    expect(isolation).toBe('REPEATABLE READ');
    const number = managers.length + 1, queryRunner = { isTransactionActive: true };
    const manager = { queryRunner } as unknown as EntityManager; managers.push(manager); trace.push('begin:' + number);
    try {
      const value = await run(manager);
      const failure = failures[number - 1];
      // Exercise failures reported after work, including a failed COMMIT.
      if (failure !== null && failure !== undefined) throw failure;
      committed.push(value); trace.push('commit:' + number); return value;
    } catch (error: unknown) {
      await Promise.resolve(); trace.push('rollback:' + number); throw error;
    } finally { queryRunner.isTransactionActive = false; }
  });
  return { source: { transaction } as unknown as DataSource, transaction, managers, committed, trace };
}

describe('Bounded reviewed-agent transaction conflicts', () => {
  it('returns the exact successful result and commits once without another attempt', async () => {
    const f = fixture(), receipt = { operationId: 'same-original-operation', committed: true };
    const work = jest.fn(async (manager: EntityManager) => {
      expect(manager.queryRunner?.isTransactionActive).toBe(true); return receipt;
    });
    expect(await withAgentTransaction(f.source, work)).toBe(receipt);
    expect(f.transaction).toHaveBeenCalledTimes(1); expect(work).toHaveBeenCalledWith(f.managers[0]);
    expect(f.committed).toEqual([receipt]); expect(f.trace).toEqual(['begin:1', 'commit:1']);
  });

  it.each(['40001', '40P01'])('restarts %s only after rollback, using a fresh manager and the same aggregate work', async code => {
    const f = fixture([pgFailure(code)]), receipt = { operationId: 'same-original-operation' };
    const work = jest.fn(async (manager: EntityManager) => {
      const index = f.managers.indexOf(manager) + 1;
      if (index > 1) {
        expect(f.trace).toContain('rollback:' + (index - 1));
        expect(f.managers[index - 2].queryRunner?.isTransactionActive).toBe(false);
      }
      expect(manager.queryRunner?.isTransactionActive).toBe(true); f.trace.push('work:' + index); return receipt;
    });
    expect(await withAgentTransaction(f.source, work)).toBe(receipt);
    expect(work).toHaveBeenCalledTimes(2); expect(f.transaction).toHaveBeenCalledTimes(2);
    expect(f.managers[0]).not.toBe(f.managers[1]);
    expect(f.transaction.mock.calls.map(call => call[1])).toEqual([work, work]);
    expect(f.trace).toEqual(['begin:1', 'work:1', 'rollback:1', 'begin:2', 'work:2', 'commit:2']);
    expect(f.committed).toEqual([receipt]);
  });

  it('allows the third and final fresh attempt to commit once', async () => {
    const f = fixture([pgFailure('40001'), pgFailure('40P01')]), receipt = { operationId: 'same-original-operation' };
    const work = jest.fn(async (_manager: EntityManager) => receipt);
    expect(await withAgentTransaction(f.source, work)).toBe(receipt);
    expect(work).toHaveBeenCalledTimes(3); expect(new Set(f.managers).size).toBe(3);
    expect(f.committed).toEqual([receipt]);
    expect(f.trace).toEqual(['begin:1', 'rollback:1', 'begin:2', 'rollback:2', 'begin:3', 'commit:3']);
  });

  it('caps exhausted conflicts at three attempts and returns a private-safe same-identity recovery conflict', async () => {
    const f = fixture([pgFailure('40001'), pgFailure('40P01'), pgFailure('40001'), null]);
    const work = jest.fn(async (_manager: EntityManager) => ({ operationId: 'same-original-operation' }));
    const error: unknown = await withAgentTransaction(f.source, work).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(ConflictException);
    if (!(error instanceof ConflictException)) throw new Error('Expected bounded transaction conflict');
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toEqual({ code: 'AGENT_TRANSACTION_BUSY',
      message: 'Concurrent workspace activity prevented this transaction. Recover or retry the same operation and request identity.' });
    expect(error).not.toHaveProperty('cause');
    expect(String(error.stack) + JSON.stringify(error.getResponse())).not.toContain('SYNTHETIC_PRIVATE');
    expect(f.transaction).toHaveBeenCalledTimes(3); expect(work).toHaveBeenCalledTimes(3); expect(f.committed).toEqual([]);
    expect(f.trace).toEqual(['begin:1', 'rollback:1', 'begin:2', 'rollback:2', 'begin:3', 'rollback:3']);
  });

  it('preserves non-conflict SQL, connection, HTTP, plain and code-lookalike errors without retry', async () => {
    const topLevelLookalike = pgFailure('23505'); Object.defineProperty(topLevelLookalike, 'code', { value: '40001' });
    const errors: unknown[] = [
      pgFailure('23505'), pgFailure('23514'), pgFailure('08006'), pgFailure('57P01'),
      Object.assign(new Error('Synthetic uncertain native connection'), { code: 'ECONNRESET' }),
      new Error('Synthetic plain failure'), new ForbiddenException('Synthetic fresh authority refusal'),
      new ConflictException({ code: '40001', message: 'Domain conflict is not a PostgreSQL rollback' }),
      Object.assign(new Error('Synthetic non-TypeORM lookalike'), { code: '40001', driverError: { code: '40001' } }),
      topLevelLookalike,
      new QueryFailedError('Synthetic query', undefined, Object.assign(new Error('Numeric code is not SQLSTATE'), { code: 40001 })),
    ];
    for (const original of errors) {
      const f = fixture([original]), work = jest.fn(async (_manager: EntityManager) => 'value before uncertain failure');
      await expect(withAgentTransaction(f.source, work)).rejects.toBe(original);
      expect(f.transaction).toHaveBeenCalledTimes(1); expect(work).toHaveBeenCalledTimes(1);
      expect(f.committed).toEqual([]); expect(f.trace).toEqual(['begin:1', 'rollback:1']);
    }
  });

  it('stops on an uncertain connection failure after an earlier retryable conflict and preserves that exact error', async () => {
    const uncertain = pgFailure('08006'), f = fixture([pgFailure('40001'), uncertain, null]);
    const work = jest.fn(async (_manager: EntityManager) => 'same aggregate');
    await expect(withAgentTransaction(f.source, work)).rejects.toBe(uncertain);
    expect(f.transaction).toHaveBeenCalledTimes(2); expect(work).toHaveBeenCalledTimes(2); expect(f.committed).toEqual([]);
  });

  it('retries a rollback-confirmed conflict thrown inside aggregate work without catching a later business refusal', async () => {
    const f = fixture(), conflict = pgFailure('40001'), refusal = new ForbiddenException('Synthetic changed authority');
    const work = jest.fn(async (_manager: EntityManager): Promise<never> => { throw work.mock.calls.length === 1 ? conflict : refusal; });
    await expect(withAgentTransaction(f.source, work)).rejects.toBe(refusal);
    expect(f.transaction).toHaveBeenCalledTimes(2); expect(work).toHaveBeenCalledTimes(2);
    expect(f.trace).toEqual(['begin:1', 'rollback:1', 'begin:2', 'rollback:2']); expect(f.committed).toEqual([]);
  });
});
