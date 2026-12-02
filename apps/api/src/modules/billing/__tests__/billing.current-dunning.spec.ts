import 'reflect-metadata';
import { InternalServerErrorException, Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { OrgPlan } from '@vewport/shared-types';
import { randomUUID } from 'node:crypto';
import type { EntityManager, FindOneOptions, Repository } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import { Organization } from '../../organizations/entities/organization.entity';
import type { Membership } from '../../organizations/entities/membership.entity';
import type { OrganizationsService } from '../../organizations/organizations.service';
import type { UsersService } from '../../users/users.service';
import type { LifecycleService } from '../../lifecycle/lifecycle.service';
import { BillingService } from '../billing.service';
import type { BillingNoticeService } from '../billing-notice.service';
import { BillingEvent } from '../entities/billing-event.entity';
import type { BillingNoticeIntent, BillingNoticeKind } from '../entities/billing-notice-intent.entity';
import type { StripeService, WebhookEventResult, DunningSubscriptionReadResult, DunningSubscriptionSnapshot } from '../stripe.service';

const ORG = '06434163-130a-4438-83dd-851c6652ba76', EPOCH = '559c9990-be24-4818-9c40-c46a4db9659d';
const CUSTOMER = 'cus_synthetic_current', SUB = 'sub_synthetic_current', PRIVATE = 'PRIVATE_PROVIDER_OR_STORAGE_DETAIL';
type Intent = Pick<BillingNoticeIntent, 'organizationId' | 'sourceEventId' | 'kind' | 'episodeAt'>;
interface Options {
  status?: DunningSubscriptionSnapshot['status']; type?: string; clear?: boolean; receiptFault?: boolean; admissionFault?: boolean;
  preprocessed?: boolean; originalPayload?: Record<string, unknown>; providerResult?: DunningSubscriptionReadResult;
  epochRace?: boolean; oldSubscription?: boolean; enabled?: boolean;
}
const cloneOrg = (row: Organization): Organization => Object.assign(new Organization(), row, {
  limits: { ...row.limits }, pastDueSince: row.pastDueSince ? new Date(row.pastDueSince.getTime()) : null,
});
const cloneEvent = (row: BillingEvent): BillingEvent => Object.assign(new BillingEvent(), row, {
  payload: JSON.parse(JSON.stringify(row.payload)) as Record<string, unknown>, receivedAt: new Date(row.receivedAt.getTime()),
  processedAt: row.processedAt ? new Date(row.processedAt.getTime()) : null,
});
function snapshot(status: DunningSubscriptionSnapshot['status'] = 'active'): DunningSubscriptionSnapshot {
  return { subscriptionId: SUB, customerId: CUSTOMER, status, collectionMethod: 'charge_automatically',
    latestInvoice: { id: 'in_synthetic_current', status: 'open', paid: false, paymentIntentStatus: null } };
}

/** Rollback snapshots verify orchestration only; native PostgreSQL verifies SQL/trigger behavior. */
function fixture(options: Options = {}) {
  let org: Organization = Object.assign(new Organization(), { id: ORG, name: 'Owned', stripeCustomerId: CUSTOMER,
    stripeSubscriptionId: options.oldSubscription ? 'sub_synthetic_replacement' : SUB, stripePriceId: 'price_owned',
    billingDunningEpoch: EPOCH, plan: OrgPlan.STARTER, screenAddonQuantity: 2, freeExpiresAt: null, contentPurgeAt: null,
    contentPurgedAt: null, pastDueSince: options.clear ? null : new Date('2026-11-01T00:00:00.000Z'), dunningStage: options.clear ? 0 : 2,
    limits: { maxScreens: 4, maxStorage: 100, maxDesigns: 100, maxPreviewRecordings: 100 } });
  let receipts = new Map<string, BillingEvent>(), intents: Intent[] = [], inside = false, eventLocked = false;
  let receiptFault = options.receiptFault ?? false;
  const trace: string[] = [];
  const event = (id = 'evt_synthetic_current', type = options.type ?? 'invoice.paid'): WebhookEventResult => ({ id, type,
    data: { object: { id: 'in_synthetic_original', customer: CUSTOMER, subscription: SUB } } });
  const initial = event();
  const makeReceipt = (value: Partial<BillingEvent>): BillingEvent => Object.assign(new BillingEvent(), {
    id: randomUUID(), stripeEventId: initial.id, type: initial.type, payload: options.originalPayload ?? initial.data.object,
    receivedAt: new Date('2026-11-05T00:00:00.000Z'), processedAt: null,
  }, value);
  if (options.preprocessed || options.originalPayload) receipts.set(initial.id, makeReceipt({ processedAt: options.preprocessed ? new Date('2026-11-05T00:01:00.000Z') : null }));
  const outsideEventRead = jest.fn(async (query: FindOneOptions<BillingEvent>) => {
    expect(inside).toBe(false); trace.push('receipt-read');
    const where = query.where; if (!where || Array.isArray(where) || typeof where.stripeEventId !== 'string') throw new Error('Unscoped fixture receipt read');
    const found = receipts.get(where.stripeEventId); return found ? cloneEvent(found) : null;
  });
  const outsideEventSave = jest.fn(async (row: BillingEvent): Promise<BillingEvent> => {
    expect(inside).toBe(false); expect(row.processedAt).toBeNull(); trace.push('pending-insert'); receipts.set(row.stripeEventId, cloneEvent(row)); return row;
  });
  const discovery = jest.fn(async (query: FindOneOptions<Organization>) => {
    expect(inside).toBe(false); expect(query).toEqual({ where: { stripeCustomerId: CUSTOMER } }); trace.push('org-discovery'); return cloneOrg(org);
  });
  const eventRead = jest.fn(async (query: FindOneOptions<BillingEvent>) => {
    expect(inside).toBe(true); const where = query.where;
    if (!where || Array.isArray(where) || typeof where.stripeEventId !== 'string') throw new Error('Missing fixture event lock identity');
    const row = receipts.get(where.stripeEventId);
    expect(query).toEqual({ where: { id: row?.id, stripeEventId: row?.stripeEventId }, lock: { mode: 'pessimistic_write' } });
    eventLocked = true; trace.push('event-lock'); return row ? cloneEvent(row) : null;
  });
  const orgRead = jest.fn(async (query: FindOneOptions<Organization>) => {
    expect(inside && eventLocked).toBe(true);
    expect(query).toEqual(query.lock ? { where: { id: ORG, stripeCustomerId: CUSTOMER }, lock: { mode: 'pessimistic_write' } }
      : { where: { stripeCustomerId: CUSTOMER } });
    trace.push(query.lock ? 'org-lock' : 'org-tx-discovery'); return cloneOrg(org);
  });
  const orgSave = jest.fn(async (row: Organization): Promise<Organization> => {
    expect(inside && eventLocked).toBe(true); trace.push('org-save');
    org = cloneOrg(row); org.billingDunningEpoch = randomUUID(); return cloneOrg(org);
  });
  const eventSave = jest.fn(async (row: BillingEvent): Promise<BillingEvent> => {
    expect(inside && eventLocked).toBe(true); expect(row.processedAt).toBeInstanceOf(Date); trace.push('receipt-save');
    if (receiptFault) { receiptFault = false; throw new Error(PRIVATE); }
    receipts.set(row.stripeEventId, cloneEvent(row)); return row;
  });
  const transaction = jest.fn(async (work: (manager: EntityManager) => Promise<unknown>) => {
    const priorOrg = cloneOrg(org), priorReceipts = new Map([...receipts].map(([key, row]) => [key, cloneEvent(row)])), priorIntents = [...intents];
    inside = true; eventLocked = false; trace.push('begin'); const runner = { isTransactionActive: true };
    const manager = { queryRunner: runner, getRepository: (target: typeof Organization | typeof BillingEvent) => {
      if (target === Organization) return { findOne: orgRead, save: orgSave };
      if (target === BillingEvent) return { findOne: eventRead, save: eventSave };
      throw new Error('Unexpected fixture repository');
    } };
    try { const value = await work(manager as unknown as EntityManager); trace.push('commit'); return value; }
    catch (error: unknown) { org = priorOrg; receipts = priorReceipts; intents = priorIntents; trace.push('rollback'); throw error; }
    finally { inside = false; runner.isTransactionActive = false; }
  });
  const current = snapshot(options.status);
  const provider = jest.fn(async (requested: string, bounds: Parameters<StripeService['readDunningSubscription']>[1]): Promise<DunningSubscriptionReadResult> => {
    expect(inside).toBe(false); expect(requested).toBe(SUB); expect(bounds.timeoutMs).toBe(5000); expect(bounds.maxConcurrentReads).toBe(4);
    trace.push('provider-read'); if (options.epochRace) org.billingDunningEpoch = randomUUID();
    return options.providerResult ?? { state: 'received', snapshot: current, closed: true };
  });
  const admit = jest.fn(async (manager: EntityManager, owner: Organization, sourceEventId: string, kind: BillingNoticeKind): Promise<number> => {
    expect(manager.queryRunner?.isTransactionActive).toBe(true); expect(owner.id).toBe(ORG); trace.push('intent-admit');
    if (!owner.pastDueSince) throw new Error('Notice without an episode');
    intents.push({ organizationId: owner.id, sourceEventId, kind, episodeAt: new Date(owner.pastDueSince.getTime()) });
    if (options.admissionFault) throw new Error(PRIVATE); return 1;
  });
  const stripe = { constructWebhookEvent: jest.fn(() => initial), readDunningSubscription: provider, retrieveSubscription: jest.fn() };
  const values: Record<string, unknown> = { APP_URL: 'https://owned.example.invalid', BILLING_DUNNING_GRACE_DAYS: 14,
    BILLING_DUNNING_RECONCILIATION_ENABLED: options.enabled ?? true, BILLING_NOTICE_INTENTS_ENABLED: true,
    BILLING_DUNNING_READ_TIMEOUT_MS: 5000, BILLING_DUNNING_MAX_PROVIDER_READS: 4 };
  const service = new BillingService({ manager: { transaction }, findOne: discovery } as unknown as Repository<Organization>,
    { findOne: outsideEventRead, save: outsideEventSave, create: makeReceipt } as unknown as Repository<BillingEvent>,
    stripe as unknown as StripeService, { get: (key: string): unknown => values[key] } as unknown as ConfigService<EnvConfig, true>,
    {} as OrganizationsService, {} as UsersService, {} as Repository<Membership>, {} as LifecycleService, undefined,
    { isEnabled: () => true, admit } as unknown as BillingNoticeService);
  const directNotice = jest.spyOn(service, 'notifyOwners').mockRejectedValue(new Error('No direct mail in canonical path'));
  return { service, trace, provider, current, discovery, eventRead, orgRead, orgSave, eventSave, transaction, admit, directNotice,
    event, async deliver(value = initial) { stripe.constructWebhookEvent.mockReturnValueOnce(value); return service.handleWebhook(Buffer.from('{}'), 'owned', undefined); },
    get org() { return cloneOrg(org); }, get receipt() { const row = receipts.get(initial.id); return row ? cloneEvent(row) : null; },
    get intents() { return [...intents]; } };
}

afterEach(() => jest.restoreAllMocks());

describe('Current-provider dunning orchestration', () => {
  it('reads the original receipt before provider I/O, then locks Event→Org and atomically saves state/receipt', async () => {
    const f = fixture(); const retained = { plan: f.org.plan, limits: f.org.limits, freeExpiresAt: f.org.freeExpiresAt };
    expect(await f.deliver()).toMatchObject({ processed: true, dedup: false });
    expect(f.trace).toEqual(['receipt-read', 'pending-insert', 'org-discovery', 'provider-read', 'begin', 'event-lock', 'org-lock', 'org-save', 'receipt-save', 'commit']);
    expect(f.org.pastDueSince).toBeNull(); expect(f.org.dunningStage).toBe(0); expect(f.org).toMatchObject(retained);
    expect(f.receipt?.processedAt).toBeInstanceOf(Date); expect(f.directNotice).not.toHaveBeenCalled();
  });

  it.each(['active', 'trialing'] as const)('%s standing overrides old failure and action-required snapshots', async status => {
    for (const type of ['invoice.payment_failed', 'invoice.payment_action_required']) {
      const f = fixture({ status, type }); await f.deliver();
      expect(f.org.pastDueSince).toBeNull(); expect(f.org.dunningStage).toBe(0); expect(f.admit).not.toHaveBeenCalled();
    }
  });

  it('past_due standing overrides an old paid snapshot and preserves the existing episode and stage', async () => {
    const f = fixture({ status: 'past_due' }), before = f.org; await f.deliver();
    expect(f.org.pastDueSince).toEqual(before.pastDueSince); expect(f.org.dunningStage).toBe(2);
    expect(f.admit).toHaveBeenCalledTimes(1); expect(f.intents[0].kind).toBe('failed');
    expect(f.trace.indexOf('intent-admit')).toBeLessThan(f.trace.indexOf('receipt-save'));
  });

  it('requires-action current intent controls the notice kind and opens one original episode', async () => {
    const f = fixture({ status: 'incomplete', clear: true }); f.current.latestInvoice!.paymentIntentStatus = 'requires_action';
    await f.deliver(); expect(f.org.pastDueSince).toBeInstanceOf(Date); expect(f.org.dunningStage).toBe(0);
    expect(f.intents[0].kind).toBe('action-required');
  });

  it('the persisted payload controls retry even when a later body names another customer/subscription', async () => {
    const f = fixture({ originalPayload: { id: 'in_original', customer: CUSTOMER, subscription: SUB } });
    const changed = f.event(); changed.data.object = { customer: 'cus_synthetic_other', subscription: 'sub_synthetic_other' };
    await f.deliver(changed); expect(f.provider.mock.calls[0][0]).toBe(SUB); expect(f.receipt?.payload.customer).toBe(CUSTOMER);
  });

  it.each([
    { state: 'failed', closed: true }, { state: 'failed', closed: false }, { state: 'aborted', closed: true },
    { state: 'received', closed: true, snapshot: { ...snapshot(), customerId: 'cus_synthetic_other' } },
    { state: 'received', closed: true, snapshot: { ...snapshot(), subscriptionId: 'sub_synthetic_other' } },
  ] satisfies DunningSubscriptionReadResult[])('refuses provider failure or foreign identity before acknowledgement %#', async providerResult => {
    const f = fixture({ providerResult }), before = f.org;
    await expect(f.deliver()).rejects.toThrow(InternalServerErrorException);
    expect(f.transaction).not.toHaveBeenCalled(); expect(f.org).toEqual(before); expect(f.receipt?.processedAt).toBeNull();
  });

  it('an epoch changed during the unlocked provider read refuses stale state and keeps the event pending', async () => {
    const f = fixture({ status: 'past_due', clear: true, epochRace: true });
    await expect(f.deliver()).rejects.toThrow(InternalServerErrorException);
    expect(f.org.billingDunningEpoch).not.toBe(EPOCH); expect(f.org.pastDueSince).toBeNull(); expect(f.orgSave).not.toHaveBeenCalled();
    expect(f.receipt?.processedAt).toBeNull(); expect(f.intents).toHaveLength(0);
  });

  it('an already-clear canonical acknowledgement still saves a fresh epoch', async () => {
    const f = fixture({ clear: true }); await f.deliver();
    expect(f.org.billingDunningEpoch).not.toBe(EPOCH); expect(f.orgSave).toHaveBeenCalledTimes(1);
    expect(f.orgSave.mock.calls[0][0].billingDunningEpoch).not.toBe(EPOCH); expect(f.org.pastDueSince).toBeNull();
  });

  it('receipt failure rolls back dunning, epoch and admitted intent; exact retry recomputes current truth', async () => {
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const f = fixture({ status: 'past_due', clear: true, receiptFault: true }), before = f.org;
    await expect(f.deliver()).rejects.toThrow('Failed to persist dunning state');
    expect(f.org).toEqual(before); expect(f.intents).toHaveLength(0); expect(f.receipt?.processedAt).toBeNull();
    expect(await f.deliver()).toMatchObject({ processed: true }); expect(f.provider).toHaveBeenCalledTimes(2);
    expect(f.intents).toHaveLength(1); expect(f.org.billingDunningEpoch).not.toBe(EPOCH); expect(JSON.stringify(log.mock.calls)).not.toContain(PRIVATE);
  });

  it('notice admission failure cannot commit the newly opened episode or processed receipt', async () => {
    const f = fixture({ status: 'past_due', clear: true, admissionFault: true }), before = f.org;
    await expect(f.deliver()).rejects.toThrow(InternalServerErrorException);
    expect(f.org).toEqual(before); expect(f.intents).toHaveLength(0); expect(f.receipt?.processedAt).toBeNull();
  });

  it('processed replay performs no organization lookup or provider read', async () => {
    const f = fixture({ preprocessed: true }); expect(await f.deliver()).toMatchObject({ processed: false, dedup: true });
    expect(f.discovery).not.toHaveBeenCalled(); expect(f.provider).not.toHaveBeenCalled(); expect(f.orgRead).not.toHaveBeenCalled(); expect(f.orgSave).not.toHaveBeenCalled();
  });

  it('old subscription refuses provider I/O and is ignored only after the fresh scoped org lock', async () => {
    const f = fixture({ oldSubscription: true }), before = f.org; expect(await f.deliver()).toMatchObject({ processed: true });
    expect(f.provider).not.toHaveBeenCalled(); expect(f.orgRead).toHaveBeenCalledWith({ where: { id: ORG, stripeCustomerId: CUSTOMER }, lock: { mode: 'pessimistic_write' } });
    expect(f.org).toEqual(before); expect(f.admit).not.toHaveBeenCalled();
  });

  it.each(['unpaid', 'canceled', 'paused', 'incomplete_expired'] as const)('unsupported %s standing stays unprocessed without plan/clock changes', async status => {
    const f = fixture({ status }), before = f.org; await expect(f.deliver()).rejects.toThrow(InternalServerErrorException);
    expect(f.org).toEqual(before); expect(f.orgSave).not.toHaveBeenCalled(); expect(f.receipt?.processedAt).toBeNull();
  });

  it('default-off legacy paid path makes no canonical provider request', async () => {
    const f = fixture({ enabled: false }); await f.deliver(); expect(f.provider).not.toHaveBeenCalled(); expect(f.org.pastDueSince).toBeNull();
  });
});
