import 'reflect-metadata';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { NotificationRuleKind } from '@vewport/shared-types';
import { NotificationRulesService } from '../notification-rules.service';
import type { NotificationRule } from '../entities/notification-rule.entity';
import type { CreateNotificationRuleDto } from '../dto/create-notification-rule.dto';
import type { UpdateNotificationRuleDto } from '../dto/update-notification-rule.dto';

/**
 * Unit tests for {@link NotificationRulesService} — tenant isolation
 * and kind↔conditions coherence on create / update. The TypeORM
 * repository is stubbed.
 */

interface RuleStore {
  rows: NotificationRule[];
  seq: number;
}

function makeRepo(store: RuleStore) {
  return {
    find: jest.fn(
      async (args: {
        where: { organizationId: string };
      }): Promise<NotificationRule[]> =>
        store.rows.filter(
          (r) => r.organizationId === args.where.organizationId,
        ),
    ),
    findOne: jest.fn(
      async (args: {
        where: { id: string; organizationId: string };
      }): Promise<NotificationRule | null> =>
        store.rows.find(
          (r) =>
            r.id === args.where.id &&
            r.organizationId === args.where.organizationId,
        ) ?? null,
    ),
    create: jest.fn(
      (input: Partial<NotificationRule>): NotificationRule =>
        ({
          id: '',
          organizationId: input.organizationId ?? '',
          kind: input.kind ?? NotificationRuleKind.SCREEN_OFFLINE,
          enabled: input.enabled ?? true,
          conditions: input.conditions ?? {},
          channels: input.channels ?? [],
          description: input.description ?? null,
          createdAt: new Date(),
          updatedAt: new Date(),
        }) as NotificationRule,
    ),
    save: jest.fn(
      async (entity: NotificationRule): Promise<NotificationRule> => {
        if (!entity.id) {
          store.seq += 1;
          entity.id = 'rule-' + String(store.seq);
          store.rows.push(entity);
        }
        entity.updatedAt = new Date();
        return entity;
      },
    ),
    remove: jest.fn(async (entity: NotificationRule): Promise<NotificationRule> => {
      store.rows = store.rows.filter((r) => r.id !== entity.id);
      return entity;
    }),
  };
}

function build(initial: NotificationRule[] = []) {
  const store: RuleStore = { rows: [...initial], seq: initial.length };
  const repo = makeRepo(store);
  const svc = new NotificationRulesService(
    repo as unknown as ConstructorParameters<
      typeof NotificationRulesService
    >[0],
  );
  return { svc, repo, store };
}

const OFFLINE_DTO: CreateNotificationRuleDto = {
  kind: NotificationRuleKind.SCREEN_OFFLINE,
  enabled: true,
  conditions: { minutes: 15 },
  channels: [{ type: 'email', address: 'ops@example.com' }],
};

describe('NotificationRulesService.create', () => {
  it('creates a screen-offline rule with normalised conditions', async () => {
    const { svc, store } = build();

    const rule = await svc.create('org-1', OFFLINE_DTO);

    expect(rule.organizationId).toBe('org-1');
    expect(rule.kind).toBe(NotificationRuleKind.SCREEN_OFFLINE);
    expect(rule.conditions).toEqual({ minutes: 15 });
    expect(rule.channels).toEqual([
      { type: 'email', address: 'ops@example.com' },
    ]);
    expect(store.rows).toHaveLength(1);
  });

  it('rejects a screen-offline rule missing minutes', async () => {
    const { svc } = build();

    await expect(
      svc.create('org-1', {
        kind: NotificationRuleKind.SCREEN_OFFLINE,
        conditions: {},
        channels: [{ type: 'email', address: 'ops@example.com' }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a storage rule that carries minutes instead of percent', async () => {
    const { svc } = build();

    await expect(
      svc.create('org-1', {
        kind: NotificationRuleKind.STORAGE_THRESHOLD,
        conditions: { minutes: 15 },
        channels: [{ type: 'email', address: 'ops@example.com' }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('persists a trimmed description; empty input is stored as null', async () => {
    const { svc } = build();

    const withDesc = await svc.create('org-1', {
      ...OFFLINE_DTO,
      description: '  bakery storefront — head office only  ',
    });
    expect(withDesc.description).toBe(
      'bakery storefront — head office only',
    );

    const omitted = await svc.create('org-1', OFFLINE_DTO);
    expect(omitted.description).toBeNull();

    const blank = await svc.create('org-1', {
      ...OFFLINE_DTO,
      description: '   ',
    });
    expect(blank.description).toBeNull();
  });
});

describe('NotificationRulesService — tenant isolation', () => {
  it('findOne does not return another org\'s rule', async () => {
    const { svc } = build();
    const created = await svc.create('org-1', OFFLINE_DTO);

    await expect(svc.findOne('org-2', created.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    // The owning org can still read it.
    await expect(svc.findOne('org-1', created.id)).resolves.toMatchObject({
      id: created.id,
    });
  });

  it('findAll only returns rules for the requested org', async () => {
    const { svc } = build();
    await svc.create('org-1', OFFLINE_DTO);
    await svc.create('org-2', OFFLINE_DTO);

    const org1Rules = await svc.findAll('org-1');
    expect(org1Rules).toHaveLength(1);
    expect(org1Rules[0]!.organizationId).toBe('org-1');
  });
});

describe('NotificationRulesService.update', () => {
  it('re-validates conditions against a changed kind', async () => {
    const { svc } = build();
    const rule = await svc.create('org-1', OFFLINE_DTO);

    // Switching to STORAGE_THRESHOLD while the stored conditions are
    // still { minutes } must be rejected.
    const badUpdate: UpdateNotificationRuleDto = {
      kind: NotificationRuleKind.STORAGE_THRESHOLD,
    };
    await expect(svc.update('org-1', rule.id, badUpdate)).rejects.toBeInstanceOf(
      BadRequestException,
    );

    // Switching kind AND supplying matching conditions succeeds.
    const goodUpdate: UpdateNotificationRuleDto = {
      kind: NotificationRuleKind.STORAGE_THRESHOLD,
      conditions: { percent: 90 },
    };
    const updated = await svc.update('org-1', rule.id, goodUpdate);
    expect(updated.kind).toBe(NotificationRuleKind.STORAGE_THRESHOLD);
    expect(updated.conditions).toEqual({ percent: 90 });
  });

  it('toggles enabled without touching conditions', async () => {
    const { svc } = build();
    const rule = await svc.create('org-1', OFFLINE_DTO);

    const updated = await svc.update('org-1', rule.id, { enabled: false });
    expect(updated.enabled).toBe(false);
    expect(updated.conditions).toEqual({ minutes: 15 });
  });

  it('updates description; explicit blank clears the field back to null', async () => {
    const { svc } = build();
    const rule = await svc.create('org-1', {
      ...OFFLINE_DTO,
      description: 'Original note',
    });
    expect(rule.description).toBe('Original note');

    const renamed = await svc.update('org-1', rule.id, {
      description: 'Lobby — covered by Sam',
    });
    expect(renamed.description).toBe('Lobby — covered by Sam');

    // Omitting description leaves it unchanged.
    const toggled = await svc.update('org-1', rule.id, { enabled: false });
    expect(toggled.description).toBe('Lobby — covered by Sam');

    // Explicit '' clears it.
    const cleared = await svc.update('org-1', rule.id, { description: '' });
    expect(cleared.description).toBeNull();
  });
});
