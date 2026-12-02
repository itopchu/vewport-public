import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import type { EnvConfig } from '../../config/app.config';
import { gatedQueueWorkerProvider } from '../gated-queue-worker.provider';
import { WebhookDeliveryProcessor } from '../webhook-delivery.processor';
import { WebhookDelivery } from '../../modules/webhooks/entities/webhook-delivery.entity';
import { WebhookEndpoint } from '../../modules/webhooks/entities/webhook-endpoint.entity';

/**
 * Role-gating regression tests (QUEUE_WORKERS_ENABLED): the shared factory
 * must return `null` (Nest no-op provider → worker never attaches) when the
 * flag is off, build the real processor when it is on (the default), and
 * inject ConfigService FIRST so the module wiring stays positional-safe.
 */

function makeConfig(workersEnabled: boolean): ConfigService<EnvConfig, true> {
  return {
    get: jest.fn((key: string): unknown =>
      key === 'QUEUE_WORKERS_ENABLED' ? workersEnabled : undefined,
    ),
  } as unknown as ConfigService<EnvConfig, true>;
}

class FakeProcessor {
  constructor(readonly dep: string) {}
}

const FAKE_DEP_TOKEN = 'FAKE_DEP_TOKEN';

function buildFakeProvider() {
  return gatedQueueWorkerProvider({
    processor: FakeProcessor,
    dependencies: [FAKE_DEP_TOKEN],
    create: (dep: string) => new FakeProcessor(dep),
  });
}

describe('gatedQueueWorkerProvider — provider shape', () => {
  it('provides under the processor class token', () => {
    expect(buildFakeProvider().provide).toBe(FakeProcessor);
  });

  it('injects ConfigService FIRST, then the declared dependencies in order', () => {
    const provider = buildFakeProvider();
    expect(provider.inject?.[0]).toBe(ConfigService);
    expect(provider.inject?.[1]).toBe(FAKE_DEP_TOKEN);
  });
});

describe('gatedQueueWorkerProvider — gating behavior', () => {
  it('builds the processor when QUEUE_WORKERS_ENABLED=true (the default)', () => {
    const provider = buildFakeProvider();
    const instance = provider.useFactory(makeConfig(true), 'the-dep');
    expect(instance).toBeInstanceOf(FakeProcessor);
    expect((instance as FakeProcessor).dep).toBe('the-dep');
  });

  it('returns null (no worker registered) when QUEUE_WORKERS_ENABLED=false', () => {
    const provider = buildFakeProvider();
    expect(provider.useFactory(makeConfig(false), 'the-dep')).toBeNull();
  });
});

describe('gatedQueueWorkerProvider — real processor wiring (webhook delivery)', () => {
  function buildRealProvider() {
    // Mirrors webhooks.module.ts exactly.
    return gatedQueueWorkerProvider({
      processor: WebhookDeliveryProcessor,
      dependencies: [
        getRepositoryToken(WebhookDelivery),
        getRepositoryToken(WebhookEndpoint),
      ],
      create: (
        deliveryRepo: Repository<WebhookDelivery>,
        endpointRepo: Repository<WebhookEndpoint>,
      ) => new WebhookDeliveryProcessor(deliveryRepo, endpointRepo),
    });
  }

  it('is present by default', () => {
    const provider = buildRealProvider();
    const instance = provider.useFactory(
      makeConfig(true),
      {} as Repository<WebhookDelivery>,
      {} as Repository<WebhookEndpoint>,
    );
    expect(instance).toBeInstanceOf(WebhookDeliveryProcessor);
  });

  it('is absent when the shared-workers role is off', () => {
    const provider = buildRealProvider();
    const instance = provider.useFactory(
      makeConfig(false),
      {} as Repository<WebhookDelivery>,
      {} as Repository<WebhookEndpoint>,
    );
    expect(instance).toBeNull();
  });
});
