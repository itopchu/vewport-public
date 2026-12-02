import { Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { AgentPublicationOperationResult } from '@vewport/shared-types';
import { FindOperator, type DataSource, type EntityManager, type FindManyOptions } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import { Organization } from '../../organizations/entities/organization.entity';
import { Screen } from '../../screens/entities/screen.entity';
import type { ScreensService } from '../../screens/screens.service';
import { AgentPublicationDeliveryService } from '../agent-publication-delivery.service';
import { AgentOperation } from '../entities/agent-operation.entity';
import { AgentPublicationDelivery } from '../entities/agent-publication-delivery.entity';

const NOW = Date.parse('2030-01-01T12:00:00.000Z');
const ORG = '11111111-1111-4111-8111-111111111111';
const OP = '22222222-2222-4222-8222-222222222222';
const SCREEN = '33333333-3333-4333-8333-333333333333';
const OTHER = '44444444-4444-4444-8444-444444444444';
type Lookup = { where: Record<string, unknown> };

function copy(row: AgentPublicationDelivery): AgentPublicationDelivery {
  return Object.assign(new AgentPublicationDelivery(), row, {
    nextAttemptAt: new Date(row.nextAttemptAt.getTime()), createdAt: new Date(row.createdAt.getTime()),
    notifiedAt: row.notifiedAt ? new Date(row.notifiedAt.getTime()) : null,
  });
}
function matches(row: object, where: Record<string, unknown>): boolean {
  const values = row as Record<string, unknown>;
  return Object.entries(where).every(([key, value]) => values[key] === value);
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(accept => { resolve = accept; });
  return { promise, resolve };
}
async function flush(): Promise<void> {
  for (let turn = 0; turn < 30; turn++) await Promise.resolve();
}

/** Repository snapshots model rollback; real SQL/Redis transport remains an integration gate. */
function fixture() {
  let rows: AgentPublicationDelivery[] = [Object.assign(new AgentPublicationDelivery(), {
    operationId: OP, organizationId: ORG, screenId: SCREEN, state: 'pending', attempts: 0,
    nextAttemptAt: new Date(NOW), attemptToken: null, lastReason: null, notifiedAt: null, createdAt: new Date(NOW),
  })];
  const org: Organization = Object.assign(new Organization(), { id: ORG, suspendedAt: null });
  const publication: AgentPublicationOperationResult = { kind: 'publication', publication: {
    state: 'committed', planId: OTHER, approvedDecisionId: OTHER, screenId: SCREEN,
    playlistId: OTHER, compositionId: OTHER, designId: OTHER, deliveryIntentId: OP, committedAt: new Date(NOW - 1000).toISOString(),
  } };
  const operation: AgentOperation = Object.assign(new AgentOperation(), {
    id: OP, organizationId: ORG, action: 'publish', result: publication, completedAt: new Date(NOW - 1000),
    cancelledAt: null, expiresAt: new Date(0), retainedUntil: new Date(0),
  });
  const operations: AgentOperation[] = [operation];
  const screen: Screen = Object.assign(new Screen(), { id: SCREEN, organizationId: ORG, enabled: true, moderationDisabledAt: null });
  const controls = { skipOrg: false, skipOperation: false, skipDelivery: false, missingTarget: false,
    transaction: 0, activeTransactions: 0, failCommit: 0, saves: 0, failSave: 0 };
  const values: Record<string, number | boolean> = {
    BACKGROUND_SCHEDULERS_ENABLED: false, AGENT_PUBLICATION_DELIVERY_INTERVAL_MS: 1000,
    AGENT_PUBLICATION_DELIVERY_BATCH_SIZE: 2, AGENT_PUBLICATION_DELIVERY_MAX_ATTEMPTS: 3,
    AGENT_PUBLICATION_DELIVERY_IO_TIMEOUT_MS: 250, AGENT_PUBLICATION_DELIVERY_RETRY_BASE_MS: 250,
    AGENT_PUBLICATION_DELIVERY_RETRY_MAX_MS: 1000,
  };
  const trace: string[] = [];
  const repo = {
    find: jest.fn(async (options: FindManyOptions<AgentPublicationDelivery>) => {
      const where = options.where;
      let candidates = rows.map(copy);
      if (where && !Array.isArray(where)) {
        if (typeof where.state === 'string') candidates = candidates.filter(row => row.state === where.state);
        if (where.nextAttemptAt instanceof FindOperator) {
          const deadline: unknown = where.nextAttemptAt.value;
          if (deadline instanceof Date) candidates = candidates.filter(row => row.nextAttemptAt.getTime() <= deadline.getTime());
        }
      }
      candidates.sort((a, b) => a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime() || a.operationId.localeCompare(b.operationId));
      return candidates.slice(0, options.take ?? candidates.length);
    }),
    findOne: jest.fn(async ({ where }: Lookup) => {
      trace.push('delivery');
      const row = rows.find(value => matches(value, where));
      return controls.skipDelivery || !row ? null : copy(row);
    }),
    save: jest.fn(async (value: AgentPublicationDelivery) => {
      trace.push('save'); controls.saves++;
      if (controls.saves === controls.failSave) throw new Error('synthetic-private-save-marker');
      const index = rows.findIndex(row => row.operationId === value.operationId && row.organizationId === value.organizationId);
      if (index < 0) throw new Error('Unexpected delivery insertion');
      rows[index] = copy(value); return copy(value);
    }),
    delete: jest.fn(async (): Promise<never> => { throw new Error('Worker must retain delivery ownership'); }),
  };
  const orgRepo = { findOne: jest.fn(async ({ where }: Lookup) => {
    trace.push('org'); return controls.skipOrg || !matches(org, where) ? null : org;
  }) };
  const operationRepo = { findOne: jest.fn(async ({ where }: Lookup) => {
    trace.push('operation'); return controls.skipOperation ? null : operations.find(value => matches(value, where)) ?? null;
  }) };
  const screenRepo = { findOne: jest.fn(async ({ where }: Lookup) => {
    trace.push('screen'); return controls.missingTarget || !matches(screen, where) ? null : screen;
  }) };
  const accessed: unknown[] = [];
  const repositories = new Map<unknown, unknown>([
    [Organization, orgRepo], [AgentOperation, operationRepo], [AgentPublicationDelivery, repo], [Screen, screenRepo],
  ]);
  const manager = { getRepository: (target: unknown): unknown => {
    accessed.push(target);
    if (!repositories.has(target)) throw new Error('Unexpected plan/authority/assignment repository');
    return repositories.get(target);
  } } as unknown as EntityManager;
  const transaction = jest.fn(async <T>(work: (value: EntityManager) => Promise<T>): Promise<T> => {
    const before = rows.map(copy); controls.transaction++; controls.activeTransactions++; trace.push('begin');
    try {
      const result = await work(manager);
      if (controls.transaction === controls.failCommit) throw new Error('synthetic-private-commit-marker');
      trace.push('commit'); return result;
    } catch (error: unknown) { rows = before; trace.push('rollback'); throw error; }
    finally { controls.activeTransactions--; }
  });
  const notify = jest.fn(async (_orgId: string, _screenId: string, _signal: AbortSignal): Promise<void> => { trace.push('relay'); });
  const source = { getRepository: (target: unknown) => {
    if (target !== AgentPublicationDelivery) throw new Error('Unexpected unscoped discovery'); return repo;
  }, transaction } as unknown as DataSource;
  const config = { get: (key: string) => values[key] } as unknown as ConfigService<EnvConfig, true>;
  const service = new AgentPublicationDeliveryService(source, config, { notifyCommittedPublication: notify } as unknown as ScreensService);
  return { service, source, config, rows: () => rows, org, operation, operations, screen, controls, values,
    trace, repo, orgRepo, operationRepo, screenRepo, accessed, manager, transaction, notify };
}

describe('Agent publication durable delivery', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); jest.restoreAllMocks(); });

  it('commits the scoped org→operation→delivery lease before I/O and retains a truthful notified receipt', async () => {
    const f = fixture();
    const leases: AgentPublicationDelivery[] = [];
    f.notify.mockImplementationOnce(async () => {
      expect(f.controls.activeTransactions).toBe(0);
      leases.push(copy(f.rows()[0]));
      f.trace.push('relay');
    });
    expect(await f.service.sweep()).toBe(1);
    expect(f.trace.slice(0, 7)).toEqual(['begin', 'org', 'operation', 'delivery', 'screen', 'save', 'commit']);
    expect(leases[0]).toMatchObject({ state: 'pending', attempts: 1, attemptToken: expect.stringMatching(/^[a-f0-9-]{36}$/) });
    expect(leases[0]?.nextAttemptAt.getTime()).toBe(NOW + 1500);
    expect(f.rows()[0]).toMatchObject({ state: 'notified', attempts: 1, attemptToken: null, lastReason: null, notifiedAt: new Date(NOW) });
    expect(f.notify).toHaveBeenCalledWith(ORG, SCREEN, expect.any(AbortSignal));
    expect(f.orgRepo.findOne).toHaveBeenCalledWith(expect.objectContaining({ where: { id: ORG } }));
    expect(f.operationRepo.findOne).toHaveBeenCalledWith(expect.objectContaining({ where: { id: OP, organizationId: ORG } }));
    expect(f.repo.findOne).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: ORG, operationId: OP } }));
    expect(f.screenRepo.findOne).toHaveBeenCalledWith({ where: { id: SCREEN, organizationId: ORG }, select: { id: true } });
    expect(f.repo.delete).not.toHaveBeenCalled();
    expect(new Set(f.accessed)).toEqual(new Set([Organization, AgentOperation, AgentPublicationDelivery, Screen]));
    // The committed programme remains deliverable after old plan/action/result dates.
    expect(f.operation.expiresAt.getTime()).toBeLessThan(NOW);
    expect(await f.service.sweep()).toBe(0);
    expect(f.notify).toHaveBeenCalledTimes(1);
  });

  it('discovers only due pending rows within the configured batch and skips contended business rows', async () => {
    const f = fixture();
    f.controls.skipOperation = true;
    expect(await f.service.sweep()).toBe(0);
    expect(f.repo.find).toHaveBeenCalledWith(expect.objectContaining({ where: { state: 'pending', nextAttemptAt: expect.any(FindOperator) }, take: 2 }));
    expect(f.operationRepo.findOne).toHaveBeenCalledWith(expect.objectContaining({ lock: { mode: 'pessimistic_write', onLocked: 'skip_locked' } }));
    expect(f.rows()[0].attempts).toBe(0);
    expect(f.notify).not.toHaveBeenCalled();
    expect(f.repo.save).not.toHaveBeenCalled();
    f.controls.skipOperation = false;
    f.rows()[0].nextAttemptAt = new Date(NOW + 1000);
    expect(await f.service.sweep()).toBe(0);
    f.rows()[0].state = 'blocked'; f.rows()[0].nextAttemptAt = new Date(NOW);
    expect(await f.service.sweep()).toBe(0);
    expect(f.notify).not.toHaveBeenCalled();
  });

  it('defers suspension without spending an attempt, then resumes after restoration', async () => {
    const f = fixture(); f.org.suspendedAt = new Date(NOW);
    expect(await f.service.sweep()).toBe(0);
    expect(f.rows()[0]).toMatchObject({ state: 'pending', attempts: 0, lastReason: 'workspace-unavailable', nextAttemptAt: new Date(NOW + 1000) });
    expect(f.screenRepo.findOne).not.toHaveBeenCalled();
    f.org.suspendedAt = null;
    await jest.advanceTimersByTimeAsync(1000);
    expect(await f.service.sweep()).toBe(1);
    expect(f.rows()[0].state).toBe('notified');
  });

  it('blocks absent targets while still notifying disabled or moderated targets with fresh config', async () => {
    const missing = fixture(); missing.controls.missingTarget = true;
    expect(await missing.service.sweep()).toBe(0);
    expect(missing.rows()[0]).toMatchObject({ state: 'blocked', attempts: 0, lastReason: 'target-unavailable' });
    expect(missing.notify).not.toHaveBeenCalled();
    const blackout = fixture(); blackout.screen.enabled = false; blackout.screen.moderationDisabledAt = new Date(NOW);
    expect(await blackout.service.sweep()).toBe(1);
    expect(blackout.rows()[0].state).toBe('notified');
  });

  it.each(['wrong-result', 'cancelled', 'wrong-target'] as const)('blocks %s operation state without reauthorizing or assigning', async invalid => {
    const f = fixture();
    if (invalid === 'wrong-result') f.operation.result = { kind: 'design', design: { id: OTHER, name: 'Other result' } };
    if (invalid === 'cancelled') f.operation.cancelledAt = new Date(NOW);
    if (invalid === 'wrong-target' && f.operation.result?.kind === 'publication') f.operation.result.publication.screenId = OTHER;
    expect(await f.service.sweep()).toBe(0);
    expect(f.rows()[0]).toMatchObject({ state: 'blocked', attempts: 0, lastReason: 'relay-unavailable' });
    expect(f.notify).not.toHaveBeenCalled();
  });

  it('uses capped exponential retry and retains exhausted ownership as blocked', async () => {
    const f = fixture(); f.values.AGENT_PUBLICATION_DELIVERY_MAX_ATTEMPTS = 4;
    f.notify.mockRejectedValue(new Error('private relay details'));
    for (const [attempt, delay] of [[1, 250], [2, 500], [3, 1000], [4, 1000]]) {
      expect(await f.service.sweep()).toBe(1);
      expect(f.rows()[0].attempts).toBe(attempt);
      expect(f.rows()[0].nextAttemptAt.getTime()).toBe(Date.now() + delay);
      if (attempt < 4) await jest.advanceTimersByTimeAsync(delay);
    }
    expect(f.rows()[0]).toMatchObject({ state: 'blocked', attempts: 4, attemptToken: null, lastReason: 'attempt-limit' });
    await jest.advanceTimersByTimeAsync(1000);
    expect(await f.service.sweep()).toBe(0);
    expect(f.notify).toHaveBeenCalledTimes(4);
    expect(f.repo.delete).not.toHaveBeenCalled();
  });

  it('blocks a target removed after admission and ignores a late ACK for a replacement token', async () => {
    const missing = fixture(); missing.notify.mockRejectedValueOnce(new NotFoundException('Target removed'));
    await missing.service.sweep();
    expect(missing.rows()[0]).toMatchObject({ state: 'blocked', attempts: 1, lastReason: 'target-unavailable' });
    const f = fixture(), release = deferred(); f.notify.mockReturnValueOnce(release.promise);
    const work = f.service.sweep(); await flush(); expect(f.notify).toHaveBeenCalledTimes(1);
    f.rows()[0].attemptToken = OTHER; f.rows()[0].attempts = 2;
    release.resolve(); await work;
    expect(f.rows()[0]).toMatchObject({ state: 'pending', attempts: 2, attemptToken: OTHER, notifiedAt: null });
  });

  it('aborts a timed-out cooperative relay and checkpoints a retry without reporting notification', async () => {
    const f = fixture();
    f.notify.mockImplementationOnce((_org, _screen, signal) => new Promise<void>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('Relay aborted')), { once: true });
    }));
    const work = f.service.sweep(); await flush();
    const signal = f.notify.mock.calls[0][2];
    await jest.advanceTimersByTimeAsync(250); await work;
    expect(signal.aborted).toBe(true);
    expect(f.rows()[0]).toMatchObject({ state: 'pending', attempts: 1, attemptToken: null, notifiedAt: null, lastReason: 'relay-unavailable' });
    expect(f.rows()[0].nextAttemptAt.getTime()).toBe(Date.now() + 250);
    await f.service.onApplicationShutdown();
  });

  it('stops after unconfirmed timeout closure and fences a guarded late continuation', async () => {
    const f = fixture(), release = deferred(), nudges: string[] = [];
    f.notify.mockImplementationOnce(async (_org, _screen, signal) => { await release.promise; if (!signal.aborted) nudges.push('nudge'); });
    const work = f.service.sweep(); await flush();
    await jest.advanceTimersByTimeAsync(500); await work;
    expect(f.notify.mock.calls[0][2].aborted).toBe(true);
    expect(f.rows()[0]).toMatchObject({ state: 'pending', attempts: 1, attemptToken: expect.any(String), notifiedAt: null });
    expect(await f.service.sweep()).toBe(0);
    release.resolve(); await flush();
    expect(nudges).toEqual([]);
    expect(f.rows()[0].state).toBe('pending');
    await f.service.onApplicationShutdown();
  });

  it('aborts and drains active work on shutdown, without another attempt', async () => {
    const f = fixture();
    f.notify.mockImplementationOnce((_org, _screen, signal) => new Promise<void>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('Stopped')), { once: true });
    }));
    const work = f.service.sweep(); await flush();
    const shutdown = f.service.onApplicationShutdown(); await flush();
    await Promise.all([work, shutdown]);
    expect(f.notify.mock.calls[0][2].aborted).toBe(true);
    expect(f.rows()[0]).toMatchObject({ state: 'pending', notifiedAt: null });
    expect(await f.service.sweep()).toBe(0);
    expect(f.notify).toHaveBeenCalledTimes(1);
  });

  it('bounds unconfirmed shutdown and remains stopped until the old relay actually settles', async () => {
    const f = fixture(), release = deferred(); f.notify.mockReturnValueOnce(release.promise);
    const work = f.service.sweep(); await flush();
    const shutdown = f.service.onApplicationShutdown().then(() => null, (error: unknown) => error);
    await jest.advanceTimersByTimeAsync(500);
    expect(await shutdown).toBeInstanceOf(ServiceUnavailableException);
    expect(await f.service.sweep()).toBe(0);
    release.resolve(); await flush(); await work;
    await f.service.onApplicationShutdown();
    expect(f.rows()[0].notifiedAt).toBeNull();
  });

  it('does not start I/O when shutdown arrives during the admission transaction', async () => {
    const f = fixture(), release = deferred();
    f.operationRepo.findOne.mockImplementationOnce(async () => { await release.promise; return f.operation; });
    const work = f.service.sweep(); await flush();
    const shutdown = f.service.onApplicationShutdown();
    release.resolve(); await flush();
    expect(await work).toBe(0); await shutdown;
    expect(f.notify).not.toHaveBeenCalled();
    expect(f.rows()[0].attempts).toBe(0);
  });

  it('retains the claimed token across settlement rollback and recovers it after lease expiry', async () => {
    const f = fixture(); f.controls.failCommit = 2;
    expect(await f.service.sweep()).toBe(1);
    expect(f.rows()[0]).toMatchObject({ state: 'pending', attempts: 1, attemptToken: expect.any(String), notifiedAt: null });
    expect(await f.service.sweep()).toBe(0);
    await jest.advanceTimersByTimeAsync(1500);
    const restarted = new AgentPublicationDeliveryService(f.source, f.config, { notifyCommittedPublication: f.notify } as unknown as ScreensService);
    expect(await restarted.sweep()).toBe(1);
    expect(f.rows()[0]).toMatchObject({ state: 'notified', attempts: 2, attemptToken: null });
  });

  it('isolates a failed candidate, prevents concurrent sweeps, and logs no raw failure details', async () => {
    const f = fixture();
    const result = f.operation.result;
    if (result?.kind !== 'publication') throw new Error('Missing fixture publication');
    f.operations.push(Object.assign(new AgentOperation(), f.operation, {
      id: OTHER, result: { kind: 'publication', publication: { ...result.publication, deliveryIntentId: OTHER } },
    }));
    f.rows().push(Object.assign(copy(f.rows()[0]), { operationId: OTHER }));
    f.operationRepo.findOne.mockRejectedValueOnce(new Error('synthetic-private-password-marker'));
    const first = f.service.sweep();
    expect(await f.service.sweep()).toBe(0); expect(await first).toBe(1);
    expect(f.rows()[0].attempts).toBe(0);
    expect(f.rows()[1].state).toBe('notified');
    expect(await f.service.sweep()).toBe(1);
    const logged = jest.mocked(Logger.prototype.error).mock.calls.flatMap(call => call.map(value =>
      value instanceof Error ? value.stack ?? value.message : typeof value === 'string' ? value : JSON.stringify(value))).join('\n');
    expect(logged).not.toContain('synthetic-private-password-marker');
  });

  it('starts only the configured scheduler and disposes its interval on shutdown', async () => {
    const f = fixture(); f.service.onModuleInit();
    expect(f.repo.find).not.toHaveBeenCalled();
    f.values.BACKGROUND_SCHEDULERS_ENABLED = true;
    f.service.onModuleInit(); await flush();
    await f.service.onApplicationShutdown();
    const scans = f.repo.find.mock.calls.length;
    await jest.advanceTimersByTimeAsync(5000);
    expect(f.repo.find).toHaveBeenCalledTimes(scans);
    expect(jest.getTimerCount()).toBe(0);
  });
});
