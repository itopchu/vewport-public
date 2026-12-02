import 'reflect-metadata';
import { exec } from 'child_process';
import { Agent, fetch as currentFetch, Response } from 'undici';
import { StripeService, type DunningSubscriptionReadOptions } from '../stripe.service';

jest.mock('undici', () => ({ ...jest.requireActual<typeof import('undici')>('undici'), Agent: jest.fn(), fetch: jest.fn() }));
jest.mock('child_process', () => ({ ...jest.requireActual<typeof import('child_process')>('child_process'), exec: jest.fn() }));
const fetchMock = currentFetch as jest.MockedFunction<typeof currentFetch>;
const agentMock = Agent as jest.MockedClass<typeof Agent>;
const execMock = exec as jest.MockedFunction<typeof exec>;
type Config = ConstructorParameters<typeof StripeService>[0];
const SUB = 'sub_synthetic_full', CUSTOMER = 'cus_synthetic_full';
const config = (): Config => ({ get: (key: string): unknown => ({ BILLING_STUB_MODE: false,
  STRIPE_SECRET_KEY: 'sk_test_synthetic_full', NODE_ENV: 'test' } as Record<string, unknown>)[key] }) as unknown as Config;
const options = (): DunningSubscriptionReadOptions => ({ signal: new AbortController().signal, timeoutMs: 100, maxConcurrentReads: 1 });
function item(id = 'si_synthetic_one', price = 'price_synthetic_one', quantity: unknown = 2): Record<string, unknown> {
  return { id, object: 'subscription_item', subscription: SUB, quantity, price: { object: 'price', id: price, private_value: 'PRIVATE_PRICE_DETAIL' } };
}
function full(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return { object: 'subscription', id: SUB, customer: CUSTOMER, status: 'active', collection_method: 'charge_automatically',
    current_period_end: 1_800_000_000, cancel_at_period_end: false,
    items: { object: 'list', has_more: false, data: [item(), item('si_synthetic_two', 'legacy-plan-id', 0)] },
    latest_invoice: null, metadata: { private: 'PRIVATE_SUBSCRIPTION_DETAIL' }, ...patch };
}
const response = (payload: unknown): Response => new Response(JSON.stringify(payload), { headers: { 'content-type': 'application/json' } });

describe('Current subscription complete bounded snapshot', () => {
  let destroy: jest.Mock<Promise<void>, []>;
  beforeEach(() => {
    jest.resetAllMocks(); jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick', 'setImmediate'] });
    destroy = jest.fn().mockResolvedValue(undefined);
    agentMock.mockImplementation(() => ({ destroy }) as unknown as Agent);
    execMock.mockImplementation(() => { throw new Error('OS subprocess forbidden'); });
  });
  afterEach(() => { expect(execMock).not.toHaveBeenCalled(); jest.useRealTimers(); });

  it('projects all legacy summary fields from one actual-SDK request and drops private metadata', async () => {
    fetchMock.mockResolvedValue(response(full()));
    const result = await new StripeService(config()).readCurrentSubscription(SUB, options());
    expect(result).toEqual({ state: 'received', closed: true, snapshot: { subscriptionId: SUB, customerId: CUSTOMER,
      status: 'active', collectionMethod: 'charge_automatically', latestInvoice: null,
      subscription: { id: SUB, customerId: CUSTOMER, status: 'active', currentPeriodEnd: 1_800_000_000, cancelAtPeriodEnd: false,
        priceId: 'price_synthetic_one', items: [{ id: 'si_synthetic_one', priceId: 'price_synthetic_one', quantity: 2 },
          { id: 'si_synthetic_two', priceId: 'legacy-plan-id', quantity: 0 }] } } });
    expect(fetchMock).toHaveBeenCalledTimes(1); expect(destroy).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|metadata|private_value/);
  });

  it('keeps minimal dunning reads independent of new summary fields', async () => {
    const payload = full(); delete payload.current_period_end; delete payload.cancel_at_period_end; delete payload.items;
    fetchMock.mockResolvedValue(response(payload)); const service = new StripeService(config());
    const minimal = await service.readDunningSubscription(SUB, options()); expect(minimal.state).toBe('received');
    if (minimal.state === 'received') expect('subscription' in minimal.snapshot).toBe(false);
    await expect(service.readCurrentSubscription(SUB, options())).resolves.toEqual({ state: 'failed', closed: true });
  });

  it('supports every pinned status including non-paying states without a policy/expiry interpretation', async () => {
    const service = new StripeService(config());
    for (const status of ['active', 'trialing', 'past_due', 'incomplete', 'incomplete_expired', 'canceled', 'unpaid', 'paused']) {
      fetchMock.mockResolvedValueOnce(response(full({ status, current_period_end: 0, cancel_at_period_end: true })));
      const result = await service.readCurrentSubscription(SUB, options()); expect(result.state).toBe('received');
      if (result.state === 'received') expect(result.snapshot.subscription).toMatchObject({ status, currentPeriodEnd: 0, cancelAtPeriodEnd: true });
    }
  });

  it.each([true, undefined])('refuses an incomplete/unspecified pagination flag %s rather than granting partial items', async hasMore => {
    fetchMock.mockResolvedValue(response(full({ items: { object: 'list', has_more: hasMore, data: [item()] } })));
    await expect(new StripeService(config()).readCurrentSubscription(SUB, options())).resolves.toEqual({ state: 'failed', closed: true });
  });

  it('accepts a complete empty list with null primary price', async () => {
    fetchMock.mockResolvedValue(response(full({ items: { object: 'list', has_more: false, data: [] } })));
    const result = await new StripeService(config()).readCurrentSubscription(SUB, options()); expect(result.state).toBe('received');
    if (result.state === 'received') expect(result.snapshot.subscription).toMatchObject({ priceId: null, items: [] });
  });

  it('allows at most 100 complete items as a memory bound', async () => {
    const service = new StripeService(config());
    const data = Array.from({ length: 101 }, (_, index) => item('si_synthetic_' + index, 'price_synthetic_' + index));
    fetchMock.mockResolvedValueOnce(response(full({ items: { object: 'list', has_more: false, data: data.slice(0, 100) } })));
    fetchMock.mockResolvedValueOnce(response(full({ items: { object: 'list', has_more: false, data } })));
    const accepted = await service.readCurrentSubscription(SUB, options()); expect(accepted.state).toBe('received');
    if (accepted.state === 'received') expect(accepted.snapshot.subscription.items).toHaveLength(100);
    await expect(service.readCurrentSubscription(SUB, options())).resolves.toEqual({ state: 'failed', closed: true });
  });

  it('rejects duplicate IDs and mixed-subscription item references', async () => {
    const service = new StripeService(config());
    const foreign = item(); foreign.subscription = 'sub_synthetic_foreign';
    for (const data of [[item(), item()], [foreign]]) {
      fetchMock.mockResolvedValueOnce(response(full({ items: { object: 'list', has_more: false, data } })));
      await expect(service.readCurrentSubscription(SUB, options())).resolves.toEqual({ state: 'failed', closed: true });
    }
  });

  it.each([null, '', 'price bad', 'x'.repeat(256)])('rejects missing or malformed price identity %#', async priceId => {
    const line = item(); line.price = priceId === null ? null : { object: 'price', id: priceId };
    fetchMock.mockResolvedValue(response(full({ items: { object: 'list', has_more: false, data: [line] } })));
    await expect(new StripeService(config()).readCurrentSubscription(SUB, options())).resolves.toEqual({ state: 'failed', closed: true });
  });

  it('defaults only a missing quantity to one and preserves zero', async () => {
    const line = item(); delete line.quantity;
    fetchMock.mockResolvedValue(response(full({ items: { object: 'list', has_more: false, data: [line, item('si_synthetic_zero', 'price_zero', 0)] } })));
    const result = await new StripeService(config()).readCurrentSubscription(SUB, options()); expect(result.state).toBe('received');
    if (result.state === 'received') expect(result.snapshot.subscription.items.map(value => value.quantity)).toEqual([1, 0]);
  });

  it.each([null, '1', -1, 1.5, Number.MAX_SAFE_INTEGER + 1])('rejects invalid quantity %s', async quantity => {
    fetchMock.mockResolvedValue(response(full({ items: { object: 'list', has_more: false, data: [item('si_synthetic_one', 'price_synthetic_one', quantity)] } })));
    await expect(new StripeService(config()).readCurrentSubscription(SUB, options())).resolves.toEqual({ state: 'failed', closed: true });
  });

  it.each([-1, 1.5, 8_640_000_000_001, null, '1800000000'])('refuses invalid/out-of-Date-range period %s', async period => {
    fetchMock.mockResolvedValue(response(full({ current_period_end: period })));
    await expect(new StripeService(config()).readCurrentSubscription(SUB, options())).resolves.toEqual({ state: 'failed', closed: true });
  });

  it('requires a boolean cancel flag', async () => {
    fetchMock.mockResolvedValue(response(full({ cancel_at_period_end: 'false' })));
    await expect(new StripeService(config()).readCurrentSubscription(SUB, options())).resolves.toEqual({ state: 'failed', closed: true });
  });

  it('shares admission across full and minimal reads and releases it after settlement', async () => {
    let release: ((value: Response) => void) | undefined;
    fetchMock.mockImplementationOnce(() => new Promise<Response>(resolve => { release = resolve; }));
    const service = new StripeService(config()), pending = service.readCurrentSubscription(SUB, options());
    await jest.advanceTimersByTimeAsync(0);
    await expect(service.readDunningSubscription(SUB, options())).resolves.toEqual({ state: 'failed', closed: true });
    expect(fetchMock).toHaveBeenCalledTimes(1); expect(release).toBeDefined(); release?.(response(full()));
    expect((await pending).state).toBe('received');
    fetchMock.mockResolvedValueOnce(response(full())); expect((await service.readDunningSubscription(SUB, options())).state).toBe('received');
  });

  it('unconfirmed full-read cleanup also stops the minimal seam and fails shutdown', async () => {
    destroy.mockImplementation(() => new Promise<void>(() => undefined)); fetchMock.mockResolvedValue(response(full()));
    const service = new StripeService(config()), pending = service.readCurrentSubscription(SUB, options());
    await jest.advanceTimersByTimeAsync(1100); await expect(pending).resolves.toEqual({ state: 'aborted', closed: false });
    await expect(service.readDunningSubscription(SUB, options())).resolves.toEqual({ state: 'aborted', closed: true });
    await expect(service.onModuleDestroy()).rejects.toThrow('Current-subscription read shutdown closure is unconfirmed');
  });
});
