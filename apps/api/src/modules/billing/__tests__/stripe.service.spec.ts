import 'reflect-metadata';
import { BadRequestException, InternalServerErrorException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../../../config/app.config';
import { StripeService } from '../stripe.service';

/**
 * Minimal ConfigService double — returns the configured value per key,
 * ignoring the `{ infer: true }` options argument the service passes.
 */
function makeConfig(
  values: Record<string, unknown>,
): ConfigService<EnvConfig, true> {
  return {
    get: jest.fn((key: string) => values[key]),
  } as unknown as ConfigService<EnvConfig, true>;
}

const BASE: Record<string, unknown> = {
  BILLING_STUB_MODE: true,
  STRIPE_SECRET_KEY: undefined,
  STRIPE_WEBHOOK_SECRET: undefined,
  NODE_ENV: 'development',
  BILLING_ALLOW_STUB_IN_PROD: false,
};

describe('StripeService — stub fail-fast', () => {
  it('runs in stub mode in development without throwing', () => {
    const svc = new StripeService(makeConfig({ ...BASE }));
    expect(svc.stubMode).toBe(true);
  });

  it('refuses to boot when stubbed in production without the opt-in', () => {
    expect(
      () => new StripeService(makeConfig({ ...BASE, NODE_ENV: 'production' })),
    ).toThrow(InternalServerErrorException);
  });

  it('boots stubbed in production when explicitly acknowledged', () => {
    const svc = new StripeService(
      makeConfig({
        ...BASE,
        NODE_ENV: 'production',
        BILLING_ALLOW_STUB_IN_PROD: true,
      }),
    );
    expect(svc.stubMode).toBe(true);
  });

  it('refuses to boot in real mode without a secret key', () => {
    expect(
      () =>
        new StripeService(makeConfig({ ...BASE, BILLING_STUB_MODE: false })),
    ).toThrow(/STRIPE_SECRET_KEY is required/);
  });

  it('constructs a real client when a secret key is present (any env)', () => {
    const svc = new StripeService(
      makeConfig({
        ...BASE,
        NODE_ENV: 'production',
        BILLING_STUB_MODE: false,
        STRIPE_SECRET_KEY: 'sk_test_dummy',
      }),
    );
    expect(svc.stubMode).toBe(false);
  });
});

describe('StripeService — stub webhook is rejected in production', () => {
  const STUB_BODY = Buffer.from(
    JSON.stringify({ data: { object: { id: 'o_1' } } }),
    'utf8',
  );

  it('accepts the X-Stub-Event-Type path in development', () => {
    const svc = new StripeService(makeConfig({ ...BASE }));
    const event = svc.constructWebhookEvent(
      STUB_BODY,
      undefined,
      'customer.subscription.updated',
    );
    expect(event.type).toBe('customer.subscription.updated');
  });

  it('rejects the X-Stub-Event-Type path in production even with BILLING_ALLOW_STUB_IN_PROD=true', () => {
    const svc = new StripeService(
      makeConfig({
        ...BASE,
        NODE_ENV: 'production',
        BILLING_ALLOW_STUB_IN_PROD: true,
      }),
    );
    // The service boots stubbed (no-charge) in prod, but the unsigned stub
    // webhook path must be refused regardless of the allow-stub flag.
    expect(() =>
      svc.constructWebhookEvent(
        STUB_BODY,
        undefined,
        'customer.subscription.updated',
      ),
    ).toThrow(BadRequestException);
  });
});
