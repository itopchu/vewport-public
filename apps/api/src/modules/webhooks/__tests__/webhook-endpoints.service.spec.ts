import 'reflect-metadata';
import { ConflictException, NotFoundException } from '@nestjs/common';
import {
  WEBHOOK_ENDPOINT_MAX_PER_ORG,
  WEBHOOK_SECRET_PREFIX,
  WebhookEventType,
} from '@vewport/shared-types';
import { WebhookEndpoint } from '../entities/webhook-endpoint.entity';
import { WebhookEndpointsService } from '../webhook-endpoints.service';

/**
 * Unit tests for {@link WebhookEndpointsService}.
 *
 * Focus areas:
 *  - server-side secret generation (format, uniqueness);
 *  - tenant isolation on read / update / delete;
 *  - the per-org endpoint cap;
 *  - secret rotation issues a fresh secret.
 */

interface Store {
  rows: WebhookEndpoint[];
}

function makeRepo(store: Store) {
  return {
    find: jest.fn(
      async (args: {
        where: { organizationId: string };
      }): Promise<WebhookEndpoint[]> =>
        store.rows.filter(
          (r) => r.organizationId === args.where.organizationId,
        ),
    ),
    findOne: jest.fn(
      async (args: {
        where: { id: string; organizationId: string };
      }): Promise<WebhookEndpoint | null> =>
        store.rows.find(
          (r) =>
            r.id === args.where.id &&
            r.organizationId === args.where.organizationId,
        ) ?? null,
    ),
    count: jest.fn(
      async (args: {
        where: { organizationId: string };
      }): Promise<number> =>
        store.rows.filter(
          (r) => r.organizationId === args.where.organizationId,
        ).length,
    ),
    create: jest.fn(
      (input: Partial<WebhookEndpoint>): WebhookEndpoint =>
        ({
          createdAt: new Date(),
          updatedAt: new Date(),
          ...input,
        }) as WebhookEndpoint,
    ),
    save: jest.fn(async (entity: WebhookEndpoint): Promise<WebhookEndpoint> => {
      if (!entity.id) {
        entity.id = 'ep-' + (store.rows.length + 1);
      }
      const idx = store.rows.findIndex((r) => r.id === entity.id);
      if (idx >= 0) {
        store.rows[idx] = entity;
      } else {
        store.rows.push(entity);
      }
      return entity;
    }),
    remove: jest.fn(async (entity: WebhookEndpoint): Promise<WebhookEndpoint> => {
      store.rows = store.rows.filter((r) => r.id !== entity.id);
      return entity;
    }),
  };
}

describe('WebhookEndpointsService.generateSecret', () => {
  it('produces a whsec_-prefixed secret', () => {
    expect(
      WebhookEndpointsService.generateSecret().startsWith(
        WEBHOOK_SECRET_PREFIX,
      ),
    ).toBe(true);
  });

  it('produces a unique secret on each call', () => {
    const a = WebhookEndpointsService.generateSecret();
    const b = WebhookEndpointsService.generateSecret();
    expect(a).not.toBe(b);
  });

  it('is long enough to carry meaningful entropy', () => {
    const secret = WebhookEndpointsService.generateSecret();
    // whsec_ (6) + 48 base64url chars.
    expect(secret.length).toBe(WEBHOOK_SECRET_PREFIX.length + 48);
  });
});

describe('WebhookEndpointsService.create', () => {
  it('generates a secret server-side and persists the endpoint', async () => {
    const store: Store = { rows: [] };
    const service = new WebhookEndpointsService(makeRepo(store) as never);
    const endpoint = await service.create('org-1', {
      url: 'https://example.com/hook',
      eventTypes: [WebhookEventType.SCREEN_OFFLINE],
    });
    expect(endpoint.secret.startsWith(WEBHOOK_SECRET_PREFIX)).toBe(true);
    expect(store.rows).toHaveLength(1);
    expect(endpoint.enabled).toBe(true);
  });

  it('rejects creation past the per-org endpoint cap', async () => {
    const store: Store = {
      rows: Array.from({ length: WEBHOOK_ENDPOINT_MAX_PER_ORG }, (_, i) => ({
        id: 'ep-' + i,
        organizationId: 'org-1',
      })) as WebhookEndpoint[],
    };
    const service = new WebhookEndpointsService(makeRepo(store) as never);
    await expect(
      service.create('org-1', {
        url: 'https://example.com/hook',
        eventTypes: [WebhookEventType.PING],
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('WebhookEndpointsService tenant isolation', () => {
  it('findOne throws NotFound for another org', async () => {
    const store: Store = {
      rows: [{ id: 'ep-1', organizationId: 'org-1' } as WebhookEndpoint],
    };
    const service = new WebhookEndpointsService(makeRepo(store) as never);
    await expect(service.findOne('org-2', 'ep-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.findOne('org-1', 'ep-1')).resolves.toBeDefined();
  });

  it('update only touches an endpoint in the caller org', async () => {
    const store: Store = {
      rows: [
        {
          id: 'ep-1',
          organizationId: 'org-1',
          url: 'https://old.example.com',
          eventTypes: [WebhookEventType.SCREEN_OFFLINE],
          enabled: true,
          description: null,
        } as WebhookEndpoint,
      ],
    };
    const service = new WebhookEndpointsService(makeRepo(store) as never);
    await expect(
      service.update('org-2', 'ep-1', { url: 'https://new.example.com' }),
    ).rejects.toBeInstanceOf(NotFoundException);

    const updated = await service.update('org-1', 'ep-1', {
      url: 'https://new.example.com',
    });
    expect(updated.url).toBe('https://new.example.com');
  });
});

describe('WebhookEndpointsService.rotateSecret', () => {
  it('replaces the secret with a fresh one', async () => {
    const store: Store = {
      rows: [
        {
          id: 'ep-1',
          organizationId: 'org-1',
          secret: 'whsec_old',
        } as WebhookEndpoint,
      ],
    };
    const service = new WebhookEndpointsService(makeRepo(store) as never);
    const rotated = await service.rotateSecret('org-1', 'ep-1');
    expect(rotated.secret).not.toBe('whsec_old');
    expect(rotated.secret.startsWith(WEBHOOK_SECRET_PREFIX)).toBe(true);
  });
});
