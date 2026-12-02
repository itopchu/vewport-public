import 'reflect-metadata';
import { InternalServerErrorException, Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { OrgPlan } from '@vewport/shared-types';
import { randomUUID } from 'node:crypto';
import type { EntityManager, FindOneOptions, Repository } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import { Organization } from '../../organizations/entities/organization.entity';
import type { Membership } from '../../organizations/entities/membership.entity';
import { defaultLimitsFor, effectiveLimitsFor, type OrganizationsService } from '../../organizations/organizations.service';
import type { UsersService } from '../../users/users.service';
import type { LifecycleService } from '../../lifecycle/lifecycle.service';
import { BillingService } from '../billing.service';
import type { BillingNoticeService } from '../billing-notice.service';
import { BillingEvent } from '../entities/billing-event.entity';
import type { StripeService, WebhookEventResult, CurrentSubscriptionReadResult, CurrentSubscriptionSnapshot, SubscriptionSummary } from '../stripe.service';

const ORG = '06434163-130a-4438-83dd-851c6652ba76', EPOCH = '559c9990-be24-4818-9c40-c46a4db9659d';
const CUSTOMER = 'cus_synthetic_upsert', SUB = 'sub_synthetic_upsert', PRIVATE = 'PRIVATE_QUERY_OR_PROVIDER_DETAIL';
const NOW = new Date('2026-11-05T10:00:00.000Z');
interface Options {
  status?: SubscriptionSummary['status']; plan?: OrgPlan; clear?: boolean; binding?: string | null; expiry?: Date | null;
  nextPlan?: OrgPlan; persisted?: boolean; preprocessed?: boolean; receiptFault?: boolean; epochRace?: 'noop' | 'aba';
  lookupFault?: boolean; provider?: CurrentSubscriptionReadResult; enabled?: boolean;
}
const cloneOrg = (value: Organization): Organization => Object.assign(new Organization(), value, { limits: { ...value.limits },
  pastDueSince: value.pastDueSince ? new Date(value.pastDueSince.getTime()) : null, freeExpiresAt: value.freeExpiresAt ? new Date(value.freeExpiresAt.getTime()) : null,
  createdAt: new Date(value.createdAt.getTime()), updatedAt: new Date(value.updatedAt.getTime()) });
const cloneReceipt = (value: BillingEvent): BillingEvent => Object.assign(new BillingEvent(), value, {
  payload: JSON.parse(JSON.stringify(value.payload)) as Record<string, unknown>, receivedAt: new Date(value.receivedAt.getTime()),
  processedAt: value.processedAt ? new Date(value.processedAt.getTime()) : null,
});
function fullSnapshot(options: Options): CurrentSubscriptionSnapshot {
  const status = options.status ?? 'active', priceId = options.nextPlan === OrgPlan.STARTER ? 'price_starter' : 'price_professional';
  return { subscriptionId: SUB, customerId: CUSTOMER, status, collectionMethod: 'charge_automatically', latestInvoice: null,
    subscription: { id: SUB, customerId: CUSTOMER, status, currentPeriodEnd: 1_800_000_000, cancelAtPeriodEnd: false,
      priceId, items: [{ id: 'si_synthetic_upsert', priceId, quantity: 1 }] } };
}

/** Domain orchestration model only; native PostgreSQL proves the actual transaction and epoch trigger. */
function fixture(options: Options = {}) {
  const plan = options.plan ?? OrgPlan.STARTER;
  let org: Organization = Object.assign(new Organization(), { id: ORG, name: 'Owned', stripeCustomerId: CUSTOMER,
    stripeSubscriptionId: options.binding === undefined ? SUB : options.binding, stripePriceId: 'price_starter',
    billingDunningEpoch: EPOCH, plan, screenAddonQuantity: 0, referralStorageBonusMb: 0,
    limits: effectiveLimitsFor({ plan, screenAddonQuantity: 0 }), freeExpiresAt: options.expiry ?? null,
    contentPurgeAt: null, contentPurgedAt: null, pastDueSince: options.clear ? null : new Date('2026-11-01T10:00:00.000Z'),
    dunningStage: options.clear ? 0 : 2, createdAt: new Date('2026-01-03T10:00:00.000Z'), updatedAt: NOW });
  let receipts = new Map<string, BillingEvent>(), inside = false, eventLocked = false, failReceipt = options.receiptFault ?? false;
  const trace: string[] = [];
  const event = (id = 'evt_synthetic_upsert'): WebhookEventResult => ({ id, type: 'customer.subscription.updated', data: { object: { id: SUB, customer: CUSTOMER } } });
  const initial = event();
  const create = (value: Partial<BillingEvent>): BillingEvent => Object.assign(new BillingEvent(), {
    id: randomUUID(), stripeEventId: initial.id, type: initial.type, payload: initial.data.object, receivedAt: NOW, processedAt: null,
  }, value);
  if (options.persisted || options.preprocessed) receipts.set(initial.id, create({ processedAt: options.preprocessed ? NOW : null }));
  const outsideEventRead = jest.fn(async (query: FindOneOptions<BillingEvent>) => {
    expect(inside).toBe(false); const where = query.where;
    if (!where || Array.isArray(where) || typeof where.stripeEventId !== 'string') throw new Error('Missing fixture event identity');
    trace.push('receipt-read'); const value = receipts.get(where.stripeEventId); return value ? cloneReceipt(value) : null;
  });
  const outsideEventSave = jest.fn(async (value: BillingEvent): Promise<BillingEvent> => {
    expect(inside).toBe(false); trace.push(value.processedAt ? 'legacy-receipt-save' : 'pending-insert');
    receipts.set(value.stripeEventId, cloneReceipt(value)); return value;
  });
  const discovery = jest.fn(async (query: FindOneOptions<Organization>) => {
    expect(inside).toBe(false); expect(query).toEqual({ where: { stripeCustomerId: CUSTOMER } }); trace.push('org-discovery');
    if (options.lookupFault) throw new Error(PRIVATE); return cloneOrg(org);
  });
  const orgSave = jest.fn(async (value: Organization): Promise<Organization> => {
    expect(inside && (eventLocked || options.enabled === false)).toBe(true); trace.push('org-save'); org = cloneOrg(value); org.billingDunningEpoch = randomUUID(); return cloneOrg(org);
  });
  const legacyOrgSave = jest.fn(async (value: Organization): Promise<Organization> => {
    expect(inside).toBe(false); trace.push('legacy-org-save'); org = cloneOrg(value); return cloneOrg(org);
  });
  const orgRead = jest.fn(async (query: FindOneOptions<Organization>) => {
    expect(inside && (eventLocked || options.enabled === false)).toBe(true);
    expect(query).toEqual({ where: options.enabled === false ? { id: ORG } : { id: ORG, stripeCustomerId: CUSTOMER }, lock: { mode: 'pessimistic_write' } });
    trace.push('org-lock'); return cloneOrg(org);
  });
  const eventRead = jest.fn(async (query: FindOneOptions<BillingEvent>) => {
    expect(inside).toBe(true); const where = query.where;
    if (!where || Array.isArray(where) || typeof where.stripeEventId !== 'string') throw new Error('Missing locked receipt identity');
    const value = receipts.get(where.stripeEventId);
    expect(query).toEqual({ where: { id: value?.id, stripeEventId: value?.stripeEventId }, lock: { mode: 'pessimistic_write' } });
    eventLocked = true; trace.push('event-lock'); return value ? cloneReceipt(value) : null;
  });
  const eventSave = jest.fn(async (value: BillingEvent): Promise<BillingEvent> => {
    expect(inside && eventLocked).toBe(true); trace.push('receipt-save'); expect(value.processedAt).toBeInstanceOf(Date);
    if (failReceipt) { failReceipt = false; throw new Error(PRIVATE); } receipts.set(value.stripeEventId, cloneReceipt(value)); return value;
  });
  const transaction = jest.fn(async (work: (manager: EntityManager) => Promise<unknown>) => {
    const priorOrg = cloneOrg(org), priorReceipts = new Map([...receipts].map(([key, value]) => [key, cloneReceipt(value)]));
    inside = true; eventLocked = false; trace.push('begin'); const queryRunner = { isTransactionActive: true };
    const manager = { queryRunner, getRepository: (target: typeof Organization | typeof BillingEvent) => {
      if (target === Organization) return { findOne: orgRead, save: orgSave };
      if (target === BillingEvent) return { findOne: eventRead, save: eventSave };
      throw new Error('Unexpected transaction repository');
    } };
    try { const value = await work(manager as unknown as EntityManager); trace.push('commit'); return value; }
    catch (error: unknown) { org = priorOrg; receipts = priorReceipts; trace.push('rollback'); throw error; }
    finally { inside = false; queryRunner.isTransactionActive = false; }
  });
  const snapshot = fullSnapshot(options);
  const provider = jest.fn(async (requested: string): Promise<CurrentSubscriptionReadResult> => {
    expect(inside).toBe(false); expect(requested).toBe(SUB); trace.push('provider-read');
    if (options.epochRace) {
      if (options.epochRace === 'aba') { org.stripeSubscriptionId = 'sub_synthetic_other'; org.stripeSubscriptionId = SUB; }
      org.billingDunningEpoch = randomUUID();
    }
    return options.provider ?? { state: 'received', closed: true, snapshot };
  });
  const legacyProvider = jest.fn(async (): Promise<SubscriptionSummary> => { expect(inside).toBe(false); trace.push('legacy-provider'); return snapshot.subscription; });
  const stripe = { constructWebhookEvent: jest.fn(() => initial), readCurrentSubscription: provider, retrieveSubscription: legacyProvider };
  const values: Record<string, unknown> = { APP_URL: 'https://owned.example.invalid', BILLING_PRICE_STARTER: 'price_starter',
    BILLING_PRICE_PROFESSIONAL: 'price_professional', BILLING_DUNNING_GRACE_DAYS: 14,
    BILLING_DUNNING_RECONCILIATION_ENABLED: options.enabled ?? true, BILLING_NOTICE_INTENTS_ENABLED: true,
    BILLING_DUNNING_READ_TIMEOUT_MS: 5000, BILLING_DUNNING_MAX_PROVIDER_READS: 4 };
  const service = new BillingService({ manager: { transaction }, findOne: discovery, save: legacyOrgSave } as unknown as Repository<Organization>,
    { create, findOne: outsideEventRead, save: outsideEventSave } as unknown as Repository<BillingEvent>, stripe as unknown as StripeService,
    { get: (key: string): unknown => values[key] } as unknown as ConfigService<EnvConfig, true>, {} as OrganizationsService, {} as UsersService,
    {} as Repository<Membership>, {} as LifecycleService, undefined, { isEnabled: () => true } as unknown as BillingNoticeService);
  return { service, trace, provider, legacyProvider, transaction, discovery, orgRead, orgSave, eventSave, legacyOrgSave, snapshot, event,
    async deliver(value = initial) { stripe.constructWebhookEvent.mockReturnValueOnce(value); return service.handleWebhook(Buffer.from('{}'), 'owned', undefined); },
    get org() { return cloneOrg(org); }, get receipt() { const value = receipts.get(initial.id); return value ? cloneReceipt(value) : null; } };
}

beforeEach(() => { jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick', 'setImmediate'] }); jest.setSystemTime(NOW); });
afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

describe('Current-bound subscription reconciliation', () => {
  it('reads full provider state before Event→Org locks and updates configured plan/limits in the same receipt commit', async () => {
    const f = fixture(); expect(await f.deliver()).toMatchObject({ processed: true, dedup: false });
    expect(f.trace).toEqual(['receipt-read', 'pending-insert', 'org-discovery', 'provider-read', 'begin', 'event-lock', 'org-lock', 'org-save', 'receipt-save', 'commit']);
    expect(f.org.plan).toBe(OrgPlan.PROFESSIONAL); expect(f.org.limits).toEqual(effectiveLimitsFor({ plan: OrgPlan.PROFESSIONAL, screenAddonQuantity: 0 }));
    expect(f.org.stripeSubscriptionId).toBe(SUB); expect(f.org.freeExpiresAt).toBeNull(); expect(f.org.pastDueSince).toBeNull(); expect(f.org.billingDunningEpoch).not.toBe(EPOCH);
    expect(f.legacyOrgSave).not.toHaveBeenCalled(); expect(f.legacyProvider).not.toHaveBeenCalled();
  });

  it('the retained original payload controls a changed-body exact retry', async () => {
    const f = fixture({ persisted: true }), changed = f.event(); changed.data.object = { id: 'sub_synthetic_foreign', customer: 'cus_synthetic_foreign' };
    expect(await f.deliver(changed)).toMatchObject({ processed: true }); expect(f.provider.mock.calls[0][0]).toBe(SUB);
    expect(f.receipt?.payload).toEqual({ id: SUB, customer: CUSTOMER });
  });

  it.each(['noop', 'aba'] as const)('refuses an old full result after committed %s epoch change', async epochRace => {
    const f = fixture({ epochRace, status: 'past_due', clear: true }); await expect(f.deliver()).rejects.toThrow(InternalServerErrorException);
    expect(f.org.pastDueSince).toBeNull(); expect(f.org.billingDunningEpoch).not.toBe(EPOCH); expect(f.orgSave).not.toHaveBeenCalled(); expect(f.receipt?.processedAt).toBeNull();
  });

  it('a current active no-op ACK rotates its epoch and past-due refresh preserves the original episode/stage', async () => {
    const noop = fixture({ clear: true, nextPlan: OrgPlan.STARTER }); await noop.deliver(); expect(noop.org.billingDunningEpoch).not.toBe(EPOCH);
    const due = fixture({ status: 'past_due' }), before = due.org; await due.deliver();
    expect(due.org.pastDueSince).toEqual(before.pastDueSince); expect(due.org.dunningStage).toBe(before.dunningStage); expect(due.org.plan).toBe(before.plan);
  });

  it('receipt failure rolls back org and epoch; exact retry fetches fresh state and commits once', async () => {
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const f = fixture({ receiptFault: true }), before = f.org; await expect(f.deliver()).rejects.toThrow('Failed to persist subscription state');
    expect(f.org).toEqual(before); expect(f.receipt?.processedAt).toBeNull(); expect(await f.deliver()).toMatchObject({ processed: true });
    expect(f.provider).toHaveBeenCalledTimes(2); expect(f.org.billingDunningEpoch).not.toBe(EPOCH); expect(JSON.stringify(log.mock.calls)).not.toContain(PRIVATE);
  });

  it('processed replay has no organization lookup, provider read or assignment', async () => {
    const f = fixture({ preprocessed: true }); expect(await f.deliver()).toMatchObject({ processed: false, dedup: true });
    expect(f.provider).not.toHaveBeenCalled(); expect(f.discovery).not.toHaveBeenCalled(); expect(f.orgRead).not.toHaveBeenCalled(); expect(f.orgSave).not.toHaveBeenCalled();
  });

  it('foreign identities and failed or unclosed reads cannot acknowledge', async () => {
    const base = fullSnapshot({});
    const invalid: CurrentSubscriptionReadResult[] = [
      { state: 'failed', closed: true }, { state: 'failed', closed: false },
      { state: 'received', closed: true, snapshot: { ...base, customerId: 'cus_synthetic_foreign' } },
      { state: 'received', closed: true, snapshot: { ...base, subscription: { ...base.subscription, id: 'sub_synthetic_foreign' } } },
      { state: 'received', closed: true, snapshot: { ...base, subscription: { ...base.subscription, customerId: 'cus_synthetic_foreign' } } },
    ];
    for (const provider of invalid) {
      const f = fixture({ provider }); await expect(f.deliver()).rejects.toThrow(InternalServerErrorException);
      expect(f.transaction).not.toHaveBeenCalled(); expect(f.receipt?.processedAt).toBeNull();
    }
  });

  it('missing or other binding is ignored after the fresh lock without adopting the event subscription', async () => {
    for (const binding of [null, 'sub_synthetic_other']) {
      const f = fixture({ binding }), before = f.org; expect(await f.deliver()).toMatchObject({ processed: true });
      expect(f.provider).not.toHaveBeenCalled(); expect(f.orgRead).toHaveBeenCalledTimes(1); expect(f.org).toEqual(before); expect(f.orgSave).not.toHaveBeenCalled();
    }
  });

  it('failed organization discovery preserves the unprocessed receipt without provider I/O', async () => {
    const f = fixture({ lookupFault: true }); await expect(f.deliver()).rejects.toThrow(InternalServerErrorException);
    expect(f.provider).not.toHaveBeenCalled(); expect(f.transaction).not.toHaveBeenCalled(); expect(f.receipt?.processedAt).toBeNull();
  });

  it.each([
    ['expired explicit', new Date('2026-10-01T10:00:00.000Z'), new Date('2026-10-01T10:00:00.000Z')],
    ['future staff extension', new Date('2027-02-01T10:00:00.000Z'), new Date('2027-02-01T10:00:00.000Z')],
    ['creation fallback', null, new Date('2026-02-03T10:00:00.000Z')],
  ] as const)('preserves already-FREE %s deadline across repeated non-paying updates', async (_name, expiry, expected) => {
    const f = fixture({ status: 'unpaid', plan: OrgPlan.FREE, clear: true, expiry });
    await f.deliver(); expect(f.org.freeExpiresAt).toEqual(expected);
    await f.deliver(f.event('evt_synthetic_second')); expect(f.org.freeExpiresAt).toEqual(expected);
    expect(f.org.plan).toBe(OrgPlan.FREE); expect(f.org.limits).toEqual(defaultLimitsFor(OrgPlan.FREE));
  });

  it('resumes the original creation deadline after the first paid→FREE transition', async () => {
    const f = fixture({ status: 'unpaid' }); await f.deliver(); expect(f.org.plan).toBe(OrgPlan.FREE);
    expect(f.org.freeExpiresAt).toEqual(new Date('2026-02-03T10:00:00.000Z')); expect(f.org.pastDueSince).toBeNull();
  });

  it('default-off retains the legacy provider while applying its result to a freshly locked organization', async () => {
    const f = fixture({ enabled: false }); expect(await f.deliver()).toMatchObject({ processed: true });
    expect(f.provider).not.toHaveBeenCalled(); expect(f.legacyProvider).toHaveBeenCalledTimes(1); expect(f.legacyOrgSave).not.toHaveBeenCalled();
    expect(f.transaction).toHaveBeenCalledTimes(1); expect(f.orgSave).toHaveBeenCalledTimes(1);
  });
});
