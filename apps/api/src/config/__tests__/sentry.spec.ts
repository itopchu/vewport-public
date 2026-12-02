import { Logger } from '@nestjs/common';
import { captureException, initSentry } from '../sentry';

describe('optional API reporting privacy', () => {
  type Sdk = NonNullable<Awaited<ReturnType<NonNullable<Parameters<typeof initSentry>[1]>>>>;
  const secret = 'synthetic_private_event_or_error';
  let configured: Parameters<Sdk['init']>[0] | undefined;
  let sdk: Sdk;
  const config = {
    dsn: 'https://synthetic@example.invalid/1',
    environment: 'test',
    tracesSampleRate: 1,
    release: 'test-25',
  };

  beforeEach(() => {
    configured = undefined;
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    sdk = {
      init: jest.fn((options) => {
        configured = options;
      }),
      captureException: jest.fn(() => 'id'),
    };
  });
  afterEach(async () => {
    await initSentry({ ...config, dsn: undefined });
    jest.restoreAllMocks();
  });

  it('does not load or capture through an absent configuration', async () => {
    const loader = jest.fn(async () => sdk);
    expect(await initSentry({ ...config, dsn: undefined }, loader)).toBe(false);
    await captureException(new Error(secret));
    expect(loader).not.toHaveBeenCalled();
    expect(sdk.captureException).not.toHaveBeenCalled();
  });

  it('disables default integrations, PII, breadcrumbs and performance transactions', async () => {
    expect(await initSentry(config, async () => sdk)).toBe(true);
    expect(configured).toMatchObject({
      defaultIntegrations: false,
      autoSessionTracking: false,
      sendClientReports: false,
      sendDefaultPii: false,
      maxBreadcrumbs: 0,
      tracesSampleRate: 0,
    });
    expect(configured?.beforeBreadcrumb()).toBeNull();
    expect(configured?.beforeSendTransaction()).toBeNull();
  });

  it('constructs a minimal new event, dropping every raw SDK/request/error field', async () => {
    await initSentry(config, async () => sdk);
    const raw = {
      event_id: 'a'.repeat(32),
      timestamp: 123456,
      environment: secret,
      release: secret,
      request: {
        url: '/' + secret,
        headers: { authorization: secret },
        cookies: secret,
        data: secret,
      },
      breadcrumbs: [{ message: secret, data: { sql: secret } }],
      exception: {
        values: [{ type: secret, value: secret, stacktrace: { frames: [{ filename: secret }] } }],
      },
      message: secret,
      user: { email: secret },
      extra: { sql: secret },
      contexts: { trace: { data: secret } },
      tags: { secret },
      future_sdk_field: secret,
    };
    const safe = configured?.beforeSend(raw);
    expect(safe).toEqual({
      platform: 'node',
      level: 'error',
      message: 'Vewport API request failed',
      exception: { values: [{ type: 'VewportApiFailure', value: 'API request failed' }] },
      event_id: 'a'.repeat(32),
      timestamp: 123456,
      environment: 'test',
      release: 'test-25',
    });
    expect(safe).not.toBe(raw);
    expect(JSON.stringify(safe)).not.toContain(secret);
  });

  it('never gives the original error, stack, cause or custom properties to the SDK', async () => {
    await initSentry(config, async () => sdk);
    const original = Object.assign(new Error(secret), {
      cause: new Error(secret),
      parameters: [secret],
    });
    await captureException(original);
    const captured = jest.mocked(sdk.captureException).mock.calls[0]?.[0];
    expect(captured).toBeInstanceOf(Error);
    expect(captured).not.toBe(original);
    expect((captured as Error).stack).not.toContain(secret);
    expect(captured).not.toHaveProperty('cause');
    expect(captured).not.toHaveProperty('parameters');
  });

  it('fails closed without reflecting loader/init errors into logs or enabling capture', async () => {
    expect(
      await initSentry(config, async () => {
        throw new Error(secret);
      }),
    ).toBe(false);
    await captureException(new Error(secret));
    expect(JSON.stringify(jest.mocked(Logger.prototype.warn).mock.calls)).not.toContain(secret);
    expect(sdk.captureException).not.toHaveBeenCalled();
  });
});
