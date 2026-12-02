import 'reflect-metadata';
import {
  WebhookDeliveryStatus,
  WebhookEventType,
} from '@vewport/shared-types';
import { WebhookDelivery } from '../entities/webhook-delivery.entity';
import { WebhookEndpoint } from '../entities/webhook-endpoint.entity';
import {
  WebhookDeliveryService,
  buildWebhookBody,
} from '../webhook-delivery.service';
import { hashWebhookPayload } from '../webhook-signature.util';

/**
 * Unit tests for {@link WebhookDeliveryService} — the dispatch fan-out.
 *
 * Focus areas:
 *  - subscribed-endpoint filtering (org isolation, `enabled`,
 *    `eventTypes` membership);
 *  - one `pending` delivery row + one queue job per matched endpoint;
 *  - best-effort contract: dispatch never throws, even when a
 *    dependency fails;
 *  - body / hash consistency.
 */

interface EndpointStore {
  rows: WebhookEndpoint[];
}
interface DeliveryStore {
  rows: WebhookDelivery[];
}

function makeEndpointRepo(store: EndpointStore) {
  return {
    find: jest.fn(
      async (args: {
        where: { organizationId?: string; enabled?: boolean };
      }): Promise<WebhookEndpoint[]> => {
        return store.rows.filter((row) => {
          if (
            args.where.organizationId !== undefined &&
            row.organizationId !== args.where.organizationId
          ) {
            return false;
          }
          if (
            args.where.enabled !== undefined &&
            row.enabled !== args.where.enabled
          ) {
            return false;
          }
          return true;
        });
      },
    ),
  };
}

function makeDeliveryRepo(store: DeliveryStore) {
  return {
    create: jest.fn(
      (input: Partial<WebhookDelivery>): WebhookDelivery =>
        ({
          createdAt: new Date(),
          ...input,
        }) as WebhookDelivery,
    ),
    save: jest.fn(async (entity: WebhookDelivery): Promise<WebhookDelivery> => {
      store.rows.push(entity);
      return entity;
    }),
    count: jest.fn(
      async (args: { where: { endpointId: string } }): Promise<number> =>
        store.rows.filter((r) => r.endpointId === args.where.endpointId).length,
    ),
    find: jest.fn(async (): Promise<WebhookDelivery[]> => []),
    delete: jest.fn(async (): Promise<{ affected: number }> => ({
      affected: 0,
    })),
    createQueryBuilder: jest.fn(() => ({
      delete: () => ({
        from: () => ({
          where: () => ({ execute: async (): Promise<void> => undefined }),
        }),
      }),
    })),
  };
}

function makeQueue() {
  return { add: jest.fn(async (): Promise<void> => undefined) };
}

function endpoint(over: Partial<WebhookEndpoint>): WebhookEndpoint {
  return {
    id: 'ep-' + Math.random().toString(36).slice(2, 8),
    organizationId: 'org-1',
    url: 'https://example.com/hook',
    secret: 'whsec_abc',
    enabled: true,
    eventTypes: [WebhookEventType.SCREEN_OFFLINE],
    description: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    organization: undefined as never,
    ...over,
  };
}

describe('WebhookDeliveryService.dispatch', () => {
  it('fans out to every enabled endpoint subscribed to the event', async () => {
    const epStore: EndpointStore = {
      rows: [
        endpoint({ id: 'a', eventTypes: [WebhookEventType.SCREEN_OFFLINE] }),
        endpoint({ id: 'b', eventTypes: [WebhookEventType.SCREEN_OFFLINE] }),
      ],
    };
    const delStore: DeliveryStore = { rows: [] };
    const queue = makeQueue();
    const service = new WebhookDeliveryService(
      makeEndpointRepo(epStore) as never,
      makeDeliveryRepo(delStore) as never,
      queue as never,
    );

    const ids = await service.dispatch('org-1', WebhookEventType.SCREEN_OFFLINE, {
      screenId: 's1',
    });

    expect(ids).toHaveLength(2);
    // One pending delivery row + one queue job per endpoint.
    expect(delStore.rows).toHaveLength(2);
    expect(queue.add).toHaveBeenCalledTimes(2);
    for (const row of delStore.rows) {
      expect(row.status).toBe(WebhookDeliveryStatus.PENDING);
      expect(row.attempts).toBe(0);
    }
  });

  it('skips endpoints not subscribed to the fired event', async () => {
    const epStore: EndpointStore = {
      rows: [
        endpoint({ id: 'a', eventTypes: [WebhookEventType.SCREEN_OFFLINE] }),
        endpoint({ id: 'b', eventTypes: [WebhookEventType.MEMBER_INVITED] }),
      ],
    };
    const delStore: DeliveryStore = { rows: [] };
    const queue = makeQueue();
    const service = new WebhookDeliveryService(
      makeEndpointRepo(epStore) as never,
      makeDeliveryRepo(delStore) as never,
      queue as never,
    );

    const ids = await service.dispatch('org-1', WebhookEventType.SCREEN_OFFLINE, {});

    expect(ids).toHaveLength(1);
    expect(delStore.rows[0].endpointId).toBe('a');
  });

  it('skips disabled endpoints', async () => {
    const epStore: EndpointStore = {
      rows: [
        endpoint({ id: 'a', enabled: false }),
        endpoint({ id: 'b', enabled: true }),
      ],
    };
    const delStore: DeliveryStore = { rows: [] };
    const service = new WebhookDeliveryService(
      makeEndpointRepo(epStore) as never,
      makeDeliveryRepo(delStore) as never,
      makeQueue() as never,
    );

    const ids = await service.dispatch('org-1', WebhookEventType.SCREEN_OFFLINE, {});
    expect(ids).toHaveLength(1);
    expect(delStore.rows[0].endpointId).toBe('b');
  });

  it('never delivers to another org (tenant isolation)', async () => {
    const epStore: EndpointStore = {
      rows: [
        endpoint({ id: 'a', organizationId: 'org-1' }),
        endpoint({ id: 'b', organizationId: 'org-2' }),
      ],
    };
    const delStore: DeliveryStore = { rows: [] };
    const service = new WebhookDeliveryService(
      makeEndpointRepo(epStore) as never,
      makeDeliveryRepo(delStore) as never,
      makeQueue() as never,
    );

    const ids = await service.dispatch('org-2', WebhookEventType.SCREEN_OFFLINE, {});
    expect(ids).toHaveLength(1);
    expect(delStore.rows[0].endpointId).toBe('b');
  });

  it('returns an empty list when no endpoint subscribes', async () => {
    const epStore: EndpointStore = { rows: [] };
    const delStore: DeliveryStore = { rows: [] };
    const queue = makeQueue();
    const service = new WebhookDeliveryService(
      makeEndpointRepo(epStore) as never,
      makeDeliveryRepo(delStore) as never,
      queue as never,
    );

    const ids = await service.dispatch('org-1', WebhookEventType.SCREEN_OFFLINE, {});
    expect(ids).toEqual([]);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('is best-effort — never throws even if the endpoint repo fails', async () => {
    const brokenRepo = {
      find: jest.fn(async () => {
        throw new Error('db down');
      }),
    };
    const delStore: DeliveryStore = { rows: [] };
    const service = new WebhookDeliveryService(
      brokenRepo as never,
      makeDeliveryRepo(delStore) as never,
      makeQueue() as never,
    );

    // Must resolve, not reject — dispatch is on the business path.
    await expect(
      service.dispatch('org-1', WebhookEventType.SCREEN_OFFLINE, {}),
    ).resolves.toEqual([]);
  });

  it('records a delivery row even when the queue is unbound', async () => {
    const epStore: EndpointStore = { rows: [endpoint({ id: 'a' })] };
    const delStore: DeliveryStore = { rows: [] };
    // No queue passed — the @Optional() path.
    const service = new WebhookDeliveryService(
      makeEndpointRepo(epStore) as never,
      makeDeliveryRepo(delStore) as never,
      undefined,
    );

    const ids = await service.dispatch('org-1', WebhookEventType.SCREEN_OFFLINE, {});
    expect(ids).toHaveLength(1);
    expect(delStore.rows).toHaveLength(1);
  });

  it('persists a payloadHash matching the rebuilt body', async () => {
    const epStore: EndpointStore = { rows: [endpoint({ id: 'a' })] };
    const delStore: DeliveryStore = { rows: [] };
    const service = new WebhookDeliveryService(
      makeEndpointRepo(epStore) as never,
      makeDeliveryRepo(delStore) as never,
      makeQueue() as never,
    );

    const data = { screenId: 's1' };
    await service.dispatch('org-1', WebhookEventType.SCREEN_OFFLINE, data);

    const row = delStore.rows[0];
    // The worker rebuilds the body from the stored row — the rebuilt
    // body must hash to exactly the persisted payloadHash.
    const rebuilt = buildWebhookBody(
      row.id,
      'org-1',
      row.eventType,
      row.createdAt.toISOString(),
      row.eventData,
    );
    expect(hashWebhookPayload(rebuilt)).toBe(row.payloadHash);
  });
});

describe('WebhookDeliveryService.sendTest', () => {
  it('enqueues a synthetic ping regardless of the endpoint subscriptions', async () => {
    const epStore: EndpointStore = { rows: [] };
    const delStore: DeliveryStore = { rows: [] };
    const queue = makeQueue();
    const service = new WebhookDeliveryService(
      makeEndpointRepo(epStore) as never,
      makeDeliveryRepo(delStore) as never,
      queue as never,
    );

    // An endpoint subscribed to nothing — ping still delivers.
    const ep = endpoint({ id: 'a', eventTypes: [] });
    const deliveryId = await service.sendTest(ep);

    expect(deliveryId).toBeTruthy();
    expect(delStore.rows).toHaveLength(1);
    expect(delStore.rows[0].eventType).toBe(WebhookEventType.PING);
    expect(queue.add).toHaveBeenCalledTimes(1);
  });
});

describe('buildWebhookBody', () => {
  it('produces a stable JSON envelope keyed by delivery id', () => {
    const body = buildWebhookBody(
      'd1',
      'org-1',
      WebhookEventType.PING,
      '2026-05-21T09:00:00.000Z',
      { hello: 'world' },
    );
    const parsed = JSON.parse(body) as Record<string, unknown>;
    expect(parsed).toEqual({
      event: WebhookEventType.PING,
      deliveryId: 'd1',
      organizationId: 'org-1',
      occurredAt: '2026-05-21T09:00:00.000Z',
      data: { hello: 'world' },
    });
  });

  it('is byte-identical for identical inputs (retry-safe)', () => {
    const args = [
      'd1',
      'org-1',
      WebhookEventType.SCREEN_ONLINE,
      '2026-05-21T09:00:00.000Z',
      { a: 1 },
    ] as const;
    expect(buildWebhookBody(...args)).toBe(buildWebhookBody(...args));
  });
});
