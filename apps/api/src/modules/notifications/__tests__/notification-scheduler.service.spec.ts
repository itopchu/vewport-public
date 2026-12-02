import 'reflect-metadata';
import { FindOperator } from 'typeorm';
import { NotificationRuleKind } from '@vewport/shared-types';
import { NotificationSchedulerService } from '../notification-scheduler.service';
import type { NotificationEvent } from '../entities/notification-event.entity';
import type { NotificationRule } from '../entities/notification-rule.entity';
import type {
  AlertingSubject,
  NotificationEvaluatorService,
} from '../notification-evaluator.service';
import type { MailService } from '../../../mail/mail.service';
import type { ConfigService } from '@nestjs/config';
import type { SweepCoordinatorService } from '../../../common/sweeps/sweep-coordinator.service';
import type { EnvConfig } from '../../../config/app.config';

/**
 * Unit tests for {@link NotificationSchedulerService}.
 *
 * Focus: the fire-once-per-transition contract. The scheduler must
 *  - email exactly once when a subject first enters the alerting state,
 *  - suppress re-fires on subsequent ticks while it stays alerting,
 *  - resolve the open event when the condition clears,
 *  - and fire again on the NEXT transition (clear → re-breach).
 *
 * The evaluator, both repositories, and the mail service are stubbed.
 */

interface EventStore {
  rows: NotificationEvent[];
  seq: number;
}

/** Sweep-coordinator stub: always leader (specs drive `tick()` directly). */
function makeSweeps(): SweepCoordinatorService {
  return {
    tryAcquire: jest.fn(async () => true),
    withLeaderLock: jest.fn(
      async (_name: string, _intervalMs: number, run: () => Promise<unknown>) => {
        await run();
      },
    ),
  } as unknown as SweepCoordinatorService;
}

/** In-memory `Repository<NotificationEvent>` — find(open) / create / save. */
function makeEventRepo(store: EventStore) {
  return {
    find: jest.fn(
      async (args: {
        where: { ruleId: string; resolvedAt?: unknown };
      }): Promise<NotificationEvent[]> => {
        return store.rows.filter((row) => {
          if (row.ruleId !== args.where.ruleId) return false;
          const expected = args.where.resolvedAt;
          if (expected instanceof FindOperator) {
            // IsNull() → match only un-resolved (open) events.
            if (expected.type === 'isNull') {
              return row.resolvedAt === null;
            }
            throw new Error('unsupported operator: ' + expected.type);
          }
          return true;
        });
      },
    ),
    create: jest.fn(
      (input: Partial<NotificationEvent>): NotificationEvent =>
        ({
          id: '',
          ruleId: input.ruleId ?? '',
          subjectId: input.subjectId ?? '',
          firedAt: input.firedAt ?? new Date(),
          resolvedAt: input.resolvedAt ?? null,
        }) as NotificationEvent,
    ),
    save: jest.fn(
      async (entity: NotificationEvent): Promise<NotificationEvent> => {
        if (!entity.id) {
          store.seq += 1;
          entity.id = 'event-' + String(store.seq);
          store.rows.push(entity);
        }
        return entity;
      },
    ),
  };
}

function makeRuleRepo(rules: NotificationRule[]) {
  return {
    find: jest.fn(
      async (args: {
        where: { enabled: boolean };
      }): Promise<NotificationRule[]> =>
        rules.filter((r) => r.enabled === args.where.enabled),
    ),
  };
}

/**
 * Evaluator stub returning a scripted sequence of breach snapshots —
 * one entry per tick, so a test can model a transition over time.
 */
function makeEvaluator(snapshots: AlertingSubject[][]) {
  let call = 0;
  const evaluate = jest.fn(async (): Promise<AlertingSubject[]> => {
    const snapshot = snapshots[Math.min(call, snapshots.length - 1)];
    call += 1;
    return snapshot ?? [];
  });
  return { evaluate };
}

function makeMail() {
  return { send: jest.fn(async (): Promise<void> => undefined) };
}

/** Config stub — only BACKGROUND_SCHEDULERS_ENABLED is consulted. */
function makeConfig(schedulersEnabled = true): ConfigService<EnvConfig, true> {
  return {
    get: jest.fn((key: string): unknown =>
      key === 'BACKGROUND_SCHEDULERS_ENABLED' ? schedulersEnabled : undefined,
    ),
  } as unknown as ConfigService<EnvConfig, true>;
}

function makeRule(overrides: Partial<NotificationRule> = {}): NotificationRule {
  return {
    id: overrides.id ?? 'rule-1',
    organizationId: overrides.organizationId ?? 'org-1',
    kind: overrides.kind ?? NotificationRuleKind.SCREEN_OFFLINE,
    enabled: overrides.enabled ?? true,
    conditions: overrides.conditions ?? { minutes: 15 },
    channels: overrides.channels ?? [
      { type: 'email', address: 'ops@example.com' },
    ],
    createdAt: overrides.createdAt ?? new Date(),
    updatedAt: overrides.updatedAt ?? new Date(),
  } as NotificationRule;
}

const SUBJECT: AlertingSubject = {
  subjectId: 'screen-1',
  label: 'Lobby screen',
  detail: 'Screen "Lobby screen" has been offline for more than 15 minutes.',
};

function build(rules: NotificationRule[], snapshots: AlertingSubject[][]) {
  const store: EventStore = { rows: [], seq: 0 };
  const ruleRepo = makeRuleRepo(rules);
  const eventRepo = makeEventRepo(store);
  const evaluator = makeEvaluator(snapshots);
  const mail = makeMail();
  const svc = new NotificationSchedulerService(
    ruleRepo as unknown as ConstructorParameters<
      typeof NotificationSchedulerService
    >[0],
    eventRepo as unknown as ConstructorParameters<
      typeof NotificationSchedulerService
    >[1],
    evaluator as unknown as NotificationEvaluatorService,
    mail as unknown as MailService,
    makeConfig(),
    makeSweeps(),
  );
  return { svc, store, ruleRepo, eventRepo, evaluator, mail };
}

describe('NotificationSchedulerService — fire once per transition', () => {
  it('emails on the first tick a subject breaches and opens an event', async () => {
    const { svc, store, mail } = build([makeRule()], [[SUBJECT]]);

    const result = await svc.tick(new Date('2026-05-21T12:00:00.000Z'));

    expect(result.alertsFired).toBe(1);
    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]!.resolvedAt).toBeNull();
  });

  it('does NOT re-email while the subject stays breaching', async () => {
    // Three consecutive ticks, all breaching the same subject.
    const { svc, mail, store } = build(
      [makeRule()],
      [[SUBJECT], [SUBJECT], [SUBJECT]],
    );

    await svc.tick(new Date('2026-05-21T12:00:00.000Z'));
    await svc.tick(new Date('2026-05-21T12:01:00.000Z'));
    const third = await svc.tick(new Date('2026-05-21T12:02:00.000Z'));

    // Email sent exactly once — on the initial transition only.
    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(third.alertsFired).toBe(0);
    // Still exactly one (open) event row — never duplicated.
    expect(store.rows).toHaveLength(1);
    expect(store.rows.filter((r) => r.resolvedAt === null)).toHaveLength(1);
  });

  it('resolves the open event when the condition clears', async () => {
    // Tick 1 breaches, tick 2 is clear.
    const { svc, store, mail } = build(
      [makeRule()],
      [[SUBJECT], []],
    );

    await svc.tick(new Date('2026-05-21T12:00:00.000Z'));
    const clearTick = await svc.tick(new Date('2026-05-21T12:05:00.000Z'));

    expect(clearTick.alertsResolved).toBe(1);
    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]!.resolvedAt).not.toBeNull();
  });

  it('fires AGAIN on the next transition after a clear (re-arm)', async () => {
    // breach → clear → breach again across three ticks.
    const { svc, store, mail } = build(
      [makeRule()],
      [[SUBJECT], [], [SUBJECT]],
    );

    await svc.tick(new Date('2026-05-21T12:00:00.000Z'));
    await svc.tick(new Date('2026-05-21T12:05:00.000Z'));
    const reBreach = await svc.tick(new Date('2026-05-21T12:10:00.000Z'));

    // Two distinct transitions → two emails, two event rows (one
    // resolved, one fresh open).
    expect(mail.send).toHaveBeenCalledTimes(2);
    expect(reBreach.alertsFired).toBe(1);
    expect(store.rows).toHaveLength(2);
    expect(store.rows.filter((r) => r.resolvedAt === null)).toHaveLength(1);
    expect(store.rows.filter((r) => r.resolvedAt !== null)).toHaveLength(1);
  });

  it('emails every channel on a rule with multiple email channels', async () => {
    const rule = makeRule({
      channels: [
        { type: 'email', address: 'a@example.com' },
        { type: 'email', address: 'b@example.com' },
      ],
    });
    const { svc, mail } = build([rule], [[SUBJECT]]);

    await svc.tick(new Date('2026-05-21T12:00:00.000Z'));

    expect(mail.send).toHaveBeenCalledTimes(2);
  });

  it('still records the event when an email send throws (no retry storm)', async () => {
    const { svc, store, mail } = build([makeRule()], [[SUBJECT], [SUBJECT]]);
    (mail.send as jest.Mock).mockRejectedValueOnce(
      new Error('SMTP unavailable'),
    );

    const first = await svc.tick(new Date('2026-05-21T12:00:00.000Z'));
    const second = await svc.tick(new Date('2026-05-21T12:01:00.000Z'));

    // Failed send still counts as a fired transition + an open event,
    // so the next tick suppresses instead of re-sending every minute.
    expect(first.alertsFired).toBe(1);
    expect(store.rows).toHaveLength(1);
    expect(second.alertsFired).toBe(0);
    expect(mail.send).toHaveBeenCalledTimes(1);
  });

  it('isolates a failing rule so sibling rules still run', async () => {
    const goodRule = makeRule({ id: 'rule-good' });
    const badRule = makeRule({ id: 'rule-bad' });
    const store: EventStore = { rows: [], seq: 0 };
    const ruleRepo = makeRuleRepo([badRule, goodRule]);
    const eventRepo = makeEventRepo(store);
    const mail = makeMail();
    // Evaluator throws for the bad rule, breaches for the good one.
    const evaluate = jest.fn(async (rule: NotificationRule) => {
      if (rule.id === 'rule-bad') {
        throw new Error('evaluator blew up');
      }
      return [SUBJECT];
    });
    const svc = new NotificationSchedulerService(
      ruleRepo as unknown as ConstructorParameters<
        typeof NotificationSchedulerService
      >[0],
      eventRepo as unknown as ConstructorParameters<
        typeof NotificationSchedulerService
      >[1],
      { evaluate } as unknown as NotificationEvaluatorService,
      mail as unknown as MailService,
      makeConfig(),
      makeSweeps(),
    );

    const result = await svc.tick(new Date('2026-05-21T12:00:00.000Z'));

    expect(result.ruleErrors).toBe(1);
    expect(result.rulesEvaluated).toBe(1);
    expect(result.alertsFired).toBe(1);
    expect(mail.send).toHaveBeenCalledTimes(1);
  });
});

describe('NotificationSchedulerService — role gating', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('does not arm any timer (and never touches the DB) when BACKGROUND_SCHEDULERS_ENABLED=false', () => {
    jest.useFakeTimers();
    const store: EventStore = { rows: [], seq: 0 };
    const ruleRepo = makeRuleRepo([makeRule()]);
    const eventRepo = makeEventRepo(store);
    const mail = makeMail();
    const svc = new NotificationSchedulerService(
      ruleRepo as unknown as ConstructorParameters<
        typeof NotificationSchedulerService
      >[0],
      eventRepo as unknown as ConstructorParameters<
        typeof NotificationSchedulerService
      >[1],
      makeEvaluator([[SUBJECT]]) as unknown as NotificationEvaluatorService,
      mail as unknown as MailService,
      makeConfig(false),
      makeSweeps(),
    );

    svc.onModuleInit();
    // Well past FIRST_TICK_DELAY_MS (30s) + several TICK_INTERVAL_MS (60s).
    jest.advanceTimersByTime(10 * 60 * 1000);

    expect(ruleRepo.find).not.toHaveBeenCalled();
    expect(mail.send).not.toHaveBeenCalled();
    // Idempotent teardown must not throw with nothing armed.
    svc.onApplicationShutdown();
  });

  it('arms normally by default (flag true)', () => {
    jest.useFakeTimers();
    const { svc, ruleRepo } = build([makeRule()], [[SUBJECT], [SUBJECT]]);

    svc.onModuleInit();
    jest.advanceTimersByTime(31_000); // past FIRST_TICK_DELAY_MS

    expect(ruleRepo.find).toHaveBeenCalled();
    svc.onApplicationShutdown();
  });
});
