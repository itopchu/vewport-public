import 'reflect-metadata';
import { FindOperator } from 'typeorm';
import {
  NotificationRuleKind,
  ScreenStatus,
  type StorageUsage,
} from '@vewport/shared-types';
import { NotificationEvaluatorService } from '../notification-evaluator.service';
import type { NotificationRule } from '../entities/notification-rule.entity';
import type { Screen } from '../../screens/entities/screen.entity';

/**
 * Unit tests for {@link NotificationEvaluatorService}.
 *
 * The evaluator is stateless — it answers "which subjects breach this
 * rule right now?". The TypeORM `Screen` repository and `MediaService`
 * are stubbed; no live Postgres / S3.
 */

/** Minimal Screen factory — only the fields the evaluator reads. */
function makeScreen(overrides: Partial<Screen> = {}): Screen {
  return {
    id: overrides.id ?? 'screen-1',
    organizationId: overrides.organizationId ?? 'org-1',
    name: overrides.name ?? 'Lobby screen',
    enabled: overrides.enabled ?? true,
    status: overrides.status ?? ScreenStatus.ONLINE,
    lastSeenAt: overrides.lastSeenAt ?? null,
    createdAt: overrides.createdAt ?? new Date('2026-05-21T00:00:00.000Z'),
  } as Screen;
}

/**
 * Applies a `find({ where })` clause to an in-memory screen array.
 * Plain values match by equality; `FindOperator`s (`LessThan`) match by
 * their `type` + `value`.
 */
function matchesWhere(
  screen: Screen,
  where: Record<string, unknown>,
): boolean {
  for (const [key, expected] of Object.entries(where)) {
    const actual = (screen as unknown as Record<string, unknown>)[key];
    if (expected instanceof FindOperator) {
      if (expected.type === 'lessThan') {
        const bound = expected.value as Date;
        if (!(actual instanceof Date) || actual.getTime() >= bound.getTime()) {
          return false;
        }
      } else {
        throw new Error('unsupported operator in test: ' + expected.type);
      }
    } else if (actual !== expected) {
      return false;
    }
  }
  return true;
}

function makeScreenRepo(screens: Screen[]) {
  return {
    find: jest.fn(
      async (args: { where: Record<string, unknown> }): Promise<Screen[]> =>
        screens.filter((s) => matchesWhere(s, args.where)),
    ),
  };
}

function makeMediaService(usage: StorageUsage) {
  return {
    getUsage: jest.fn(async (): Promise<StorageUsage> => usage),
  };
}

function makeRule(overrides: Partial<NotificationRule>): NotificationRule {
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

function build(screens: Screen[], usage?: StorageUsage) {
  const screenRepo = makeScreenRepo(screens);
  const media = makeMediaService(
    usage ?? { usedBytes: 0, limitBytes: 100, percentUsed: 0 },
  );
  const svc = new NotificationEvaluatorService(
    screenRepo as unknown as ConstructorParameters<
      typeof NotificationEvaluatorService
    >[0],
    media as unknown as ConstructorParameters<
      typeof NotificationEvaluatorService
    >[1],
  );
  return { svc, screenRepo, media };
}

const NOW = new Date('2026-05-21T12:00:00.000Z');

describe('NotificationEvaluatorService — SCREEN_OFFLINE', () => {
  it('flags an enabled screen unseen longer than the threshold', async () => {
    const stale = makeScreen({
      id: 'screen-stale',
      // 30 minutes before NOW — older than the 15-minute threshold.
      lastSeenAt: new Date(NOW.getTime() - 30 * 60_000),
    });
    const { svc } = build([stale]);

    const result = await svc.evaluate(
      makeRule({ kind: NotificationRuleKind.SCREEN_OFFLINE, conditions: { minutes: 15 } }),
      NOW,
    );

    expect(result.map((s) => s.subjectId)).toEqual(['screen-stale']);
  });

  it('does not flag a screen seen within the threshold', async () => {
    const fresh = makeScreen({
      id: 'screen-fresh',
      lastSeenAt: new Date(NOW.getTime() - 5 * 60_000),
    });
    const { svc } = build([fresh]);

    const result = await svc.evaluate(
      makeRule({ kind: NotificationRuleKind.SCREEN_OFFLINE, conditions: { minutes: 15 } }),
      NOW,
    );

    expect(result).toHaveLength(0);
  });

  it('skips disabled screens even when stale', async () => {
    const disabled = makeScreen({
      id: 'screen-off',
      enabled: false,
      lastSeenAt: new Date(NOW.getTime() - 60 * 60_000),
    });
    const { svc } = build([disabled]);

    const result = await svc.evaluate(
      makeRule({ kind: NotificationRuleKind.SCREEN_OFFLINE, conditions: { minutes: 15 } }),
      NOW,
    );

    expect(result).toHaveLength(0);
  });

  it('skips a screen that has never reported (null lastSeenAt)', async () => {
    const never = makeScreen({ id: 'screen-new', lastSeenAt: null });
    const { svc } = build([never]);

    const result = await svc.evaluate(
      makeRule({ kind: NotificationRuleKind.SCREEN_OFFLINE, conditions: { minutes: 15 } }),
      NOW,
    );

    expect(result).toHaveLength(0);
  });
});

describe('NotificationEvaluatorService — STORAGE_THRESHOLD', () => {
  it('fires for the org when usage is at or above the threshold', async () => {
    const { svc } = build([], {
      usedBytes: 90,
      limitBytes: 100,
      percentUsed: 90,
    });

    const result = await svc.evaluate(
      makeRule({
        kind: NotificationRuleKind.STORAGE_THRESHOLD,
        conditions: { percent: 90 },
        organizationId: 'org-1',
      }),
      NOW,
    );

    expect(result).toHaveLength(1);
    expect(result[0]!.subjectId).toBe('org-1');
  });

  it('does not fire when usage is below the threshold', async () => {
    const { svc } = build([], {
      usedBytes: 80,
      limitBytes: 100,
      percentUsed: 80,
    });

    const result = await svc.evaluate(
      makeRule({
        kind: NotificationRuleKind.STORAGE_THRESHOLD,
        conditions: { percent: 90 },
      }),
      NOW,
    );

    expect(result).toHaveLength(0);
  });
});

describe('NotificationEvaluatorService — PAIRING_CODE_EXPIRED', () => {
  it('flags an unpaired screen older than the pairing TTL', async () => {
    const expired = makeScreen({
      id: 'screen-unpaired',
      status: ScreenStatus.PAIRING,
      // 20 minutes old — past the 10-minute pairing TTL.
      createdAt: new Date(NOW.getTime() - 20 * 60_000),
    });
    const { svc } = build([expired]);

    const result = await svc.evaluate(
      makeRule({ kind: NotificationRuleKind.PAIRING_CODE_EXPIRED, conditions: {} }),
      NOW,
    );

    expect(result.map((s) => s.subjectId)).toEqual(['screen-unpaired']);
  });

  it('does not flag a freshly-created unpaired screen', async () => {
    const fresh = makeScreen({
      id: 'screen-fresh-pairing',
      status: ScreenStatus.PAIRING,
      createdAt: new Date(NOW.getTime() - 2 * 60_000),
    });
    const { svc } = build([fresh]);

    const result = await svc.evaluate(
      makeRule({ kind: NotificationRuleKind.PAIRING_CODE_EXPIRED, conditions: {} }),
      NOW,
    );

    expect(result).toHaveLength(0);
  });

  it('does not flag an already-paired screen', async () => {
    const paired = makeScreen({
      id: 'screen-online',
      status: ScreenStatus.ONLINE,
      createdAt: new Date(NOW.getTime() - 60 * 60_000),
    });
    const { svc } = build([paired]);

    const result = await svc.evaluate(
      makeRule({ kind: NotificationRuleKind.PAIRING_CODE_EXPIRED, conditions: {} }),
      NOW,
    );

    expect(result).toHaveLength(0);
  });
});
