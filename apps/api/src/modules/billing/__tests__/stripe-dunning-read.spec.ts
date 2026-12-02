import 'reflect-metadata';
import { exec } from 'child_process';
import { ReadableStream, type ReadableStreamDefaultController } from 'node:stream/web';
import { Agent, fetch as dunningFetch, Response } from 'undici';
import { StripeService, type DunningSubscriptionReadOptions } from '../stripe.service';

jest.mock('undici', () => {
  const actual = jest.requireActual<typeof import('undici')>('undici');
  return { ...actual, Agent: jest.fn(), fetch: jest.fn() };
});
jest.mock('child_process', () => ({ ...jest.requireActual<typeof import('child_process')>('child_process'), exec: jest.fn() }));

const fetchMock = dunningFetch as jest.MockedFunction<typeof dunningFetch>;
const agentMock = Agent as jest.MockedClass<typeof Agent>;
const execMock = exec as jest.MockedFunction<typeof exec>;
type Config = ConstructorParameters<typeof StripeService>[0];
const SUB = 'sub_synthetic_123', CUSTOMER = 'cus_synthetic_123';
const config = (stub = false): Config => ({ get: (key: string): unknown => ({
  BILLING_STUB_MODE: stub, STRIPE_SECRET_KEY: 'sk_test_synthetic_read', STRIPE_WEBHOOK_SECRET: 'synthetic', NODE_ENV: 'test',
} as Record<string, unknown>)[key] }) as unknown as Config;
function options(signal = new AbortController().signal): DunningSubscriptionReadOptions {
  return { signal, timeoutMs: 100, maxConcurrentReads: 1 };
}
function subscription(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return { object: 'subscription', id: SUB, customer: CUSTOMER, status: 'past_due', collection_method: 'charge_automatically',
    latest_invoice: { object: 'invoice', id: 'in_synthetic_123', customer: CUSTOMER, subscription: SUB, status: 'open', paid: false,
      payment_intent: { object: 'payment_intent', id: 'pi_synthetic_123', status: 'requires_action' } }, ...patch };
}
const reply = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('StripeService bounded canonical dunning read through real SDK', () => {
  let closeTransport: () => void;
  let destroy: jest.Mock<Promise<void>, []>;
  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick', 'setImmediate'] });
    closeTransport = () => undefined;
    destroy = jest.fn(async () => closeTransport());
    agentMock.mockImplementation(() => ({ destroy }) as unknown as Agent);
    execMock.mockImplementation(() => { throw new Error('Subprocess forbidden in canonical read'); });
  });
  afterEach(() => { expect(execMock).not.toHaveBeenCalled(); jest.useRealTimers(); });

  it('reads a bounded expanded snapshot with the actual SDK and no OS subprocess', async () => {
    fetchMock.mockResolvedValue(reply(subscription()));
    const result = await new StripeService(config()).readDunningSubscription(SUB, options());
    expect(result).toEqual({ state: 'received', closed: true, snapshot: { subscriptionId: SUB, customerId: CUSTOMER,
      status: 'past_due', collectionMethod: 'charge_automatically', latestInvoice: { id: 'in_synthetic_123', status: 'open', paid: false, paymentIntentStatus: 'requires_action' } } });
    expect(fetchMock).toHaveBeenCalledTimes(1); expect(destroy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    const destination = new URL(String(url)); expect(destination.origin).toBe('https://api.stripe.com');
    expect(destination.pathname).toBe('/v1/subscriptions/' + SUB); expect([...destination.searchParams.values()]).toContain('latest_invoice.payment_intent');
    expect(init).toEqual(expect.objectContaining({ method: 'GET', redirect: 'error', signal: expect.anything(), dispatcher: expect.anything() }));
    const headers = init?.headers as Record<string, string>;
    expect(headers['Stripe-Version']).toBe('2023-10-16');
    expect(JSON.parse(headers['X-Stripe-Client-User-Agent'])).toEqual({ sdk: 'stripe-node', version: '14.25.0', integration: 'vewport-dunning-read' });
  });

  it('returns a different well-formed customer for the root caller to match, without private fields', async () => {
    fetchMock.mockResolvedValue(reply(subscription({ customer: { id: 'cus_synthetic_foreign', email: 'private@example.invalid' }, latest_invoice: null, metadata: { secret: 'private' } })));
    const result = await new StripeService(config()).readDunningSubscription(SUB, options());
    expect(result.state).toBe('received');
    if (result.state === 'received') expect(result.snapshot.customerId).toBe('cus_synthetic_foreign');
    expect(JSON.stringify(result)).not.toMatch(/private|metadata|email/);
  });

  it('accepts expanded identity references and preserves null invoice/payment intent states', async () => {
    const payload = subscription(); const invoice = payload.latest_invoice as Record<string, unknown>;
    invoice.customer = { id: CUSTOMER }; invoice.subscription = { id: SUB }; invoice.payment_intent = null; invoice.status = null;
    fetchMock.mockResolvedValue(reply(payload));
    const result = await new StripeService(config()).readDunningSubscription(SUB, options());
    expect(result.state).toBe('received');
    if (result.state === 'received') expect(result.snapshot.latestInvoice).toEqual({ id: 'in_synthetic_123', status: null, paid: false, paymentIntentStatus: null });
  });

  it('reports send-invoice and unexpanded payment-intent state without inventing payment health', async () => {
    const payload = subscription({ status: 'active', collection_method: 'send_invoice' });
    (payload.latest_invoice as Record<string, unknown>).payment_intent = 'pi_synthetic_unexpanded';
    fetchMock.mockResolvedValue(reply(payload));
    const result = await new StripeService(config()).readDunningSubscription(SUB, options());
    expect(result.state).toBe('received');
    if (result.state === 'received') {
      expect(result.snapshot.collectionMethod).toBe('send_invoice'); expect(result.snapshot.status).toBe('active');
      expect(result.snapshot.latestInvoice).toEqual({ id: 'in_synthetic_123', status: 'open', paid: false, paymentIntentStatus: null });
    }
  });

  it.each([
    { id: 'sub_synthetic_other' }, { customer: 'invalid' }, { status: 'unknown' }, { collection_method: 'unknown' }, { latest_invoice: 'in_synthetic_123' },
  ])('rejects malformed or mismatched subscription metadata %j', async patch => {
    fetchMock.mockResolvedValue(reply(subscription(patch)));
    await expect(new StripeService(config()).readDunningSubscription(SUB, options())).resolves.toEqual({ state: 'failed', closed: true });
  });

  it.each([
    { customer: 'cus_synthetic_foreign' }, { subscription: 'sub_synthetic_foreign' }, { status: 'unknown' }, { paid: 'false' },
    { payment_intent: { object: 'payment_intent', id: 'pi_synthetic_123', status: 'unknown' } },
  ])('refuses incoherent expanded invoice identity/status %j', async patch => {
    const payload = subscription(); Object.assign(payload.latest_invoice as Record<string, unknown>, patch);
    fetchMock.mockResolvedValue(reply(payload));
    await expect(new StripeService(config()).readDunningSubscription(SUB, options())).resolves.toEqual({ state: 'failed', closed: true });
  });

  it('stub mode, invalid settings and pre-abort allocate no dispatcher or request', async () => {
    await expect(new StripeService(config(true)).readDunningSubscription(SUB, options())).resolves.toEqual({ state: 'failed', closed: true });
    const service = new StripeService(config());
    for (const value of [{ ...options(), timeoutMs: 99 }, { ...options(), timeoutMs: 30_001 }, { ...options(), maxConcurrentReads: 0 }, { ...options(), maxConcurrentReads: 17 }]) {
      await expect(service.readDunningSubscription(SUB, value)).resolves.toEqual({ state: 'failed', closed: true });
    }
    await expect(service.readDunningSubscription('sub_synthetic_../secret', options())).resolves.toEqual({ state: 'failed', closed: true });
    const controller = new AbortController(); controller.abort();
    await expect(service.readDunningSubscription(SUB, options(controller.signal))).resolves.toEqual({ state: 'aborted', closed: true });
    expect(fetchMock).not.toHaveBeenCalled(); expect(agentMock).not.toHaveBeenCalled();
  });

  it('caps in-flight reads and releases admission after settlement', async () => {
    let resolve: ((value: Response) => void) | undefined;
    fetchMock.mockImplementationOnce(() => new Promise<Response>(done => { resolve = done; }));
    const service = new StripeService(config()), first = service.readDunningSubscription(SUB, options());
    await jest.advanceTimersByTimeAsync(0);
    await expect(service.readDunningSubscription(SUB, options())).resolves.toEqual({ state: 'failed', closed: true });
    expect(fetchMock).toHaveBeenCalledTimes(1); expect(resolve).toBeDefined(); resolve?.(reply(subscription()));
    expect((await first).state).toBe('received');
    fetchMock.mockResolvedValueOnce(reply(subscription())); expect((await service.readDunningSubscription(SUB, options())).state).toBe('received');
  });

  it('enforces a full-body deadline after headers and destroys only its owned transport', async () => {
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
    fetchMock.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({ start(controller) {
      stream = controller; controller.enqueue(Buffer.from('{"object":'));
    } })));
    closeTransport = () => stream?.error(new Error('Owned transport closed'));
    const pending = new StripeService(config()).readDunningSubscription(SUB, options());
    await jest.advanceTimersByTimeAsync(100);
    await expect(pending).resolves.toEqual({ state: 'aborted', closed: true });
    expect(fetchMock).toHaveBeenCalledTimes(1); expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('rejects oversized and malformed JSON bodies without exposing them', async () => {
    fetchMock.mockResolvedValueOnce(new Response('x'.repeat(128 * 1024 + 1)));
    fetchMock.mockResolvedValueOnce(new Response('secret-not-json'));
    const service = new StripeService(config());
    for (let count = 0; count < 2; count++) await expect(service.readDunningSubscription(SUB, options())).resolves.toEqual({ state: 'failed', closed: true });
  });

  it('suppresses SDK network retries for connection failures and provider error responses', async () => {
    fetchMock.mockRejectedValueOnce(Object.assign(new Error('private-network-detail'), { code: 'ECONNRESET' }));
    fetchMock.mockResolvedValueOnce(reply({ error: { message: 'private-provider-detail' } }, 500));
    const service = new StripeService(config());
    for (let count = 0; count < 2; count++) {
      await expect(service.readDunningSubscription(SUB, options())).resolves.toEqual({ state: 'failed', closed: true });
      expect(fetchMock).toHaveBeenCalledTimes(count + 1);
    }
  });

  it('shutdown aborts an active read and blocks future allocations', async () => {
    fetchMock.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }));
    const service = new StripeService(config()), pending = service.readDunningSubscription(SUB, { ...options(), timeoutMs: 5_000 });
    await jest.advanceTimersByTimeAsync(0); await service.onModuleDestroy();
    await expect(pending).resolves.toEqual({ state: 'aborted', closed: true });
    await expect(service.readDunningSubscription(SUB, options())).resolves.toEqual({ state: 'aborted', closed: true });
  });

  it('caller cancellation closes an in-flight read without stopping unrelated later reads', async () => {
    fetchMock.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }));
    const controller = new AbortController(), service = new StripeService(config());
    const pending = service.readDunningSubscription(SUB, options(controller.signal));
    await jest.advanceTimersByTimeAsync(0); controller.abort();
    await expect(pending).resolves.toEqual({ state: 'aborted', closed: true });
    fetchMock.mockResolvedValueOnce(reply(subscription()));
    expect((await service.readDunningSubscription(SUB, options())).state).toBe('received');
  });

  it('unconfirmed closure refuses a received snapshot and latches the seam stopped', async () => {
    destroy.mockImplementation(() => new Promise<void>(() => undefined));
    fetchMock.mockResolvedValue(reply(subscription()));
    const service = new StripeService(config()), pending = service.readDunningSubscription(SUB, options());
    await jest.advanceTimersByTimeAsync(1_100);
    await expect(pending).resolves.toEqual({ state: 'aborted', closed: false });
    await expect(service.readDunningSubscription(SUB, options())).resolves.toEqual({ state: 'aborted', closed: true });
    await expect(service.onModuleDestroy()).rejects.toThrow('Current-subscription read shutdown closure is unconfirmed');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
