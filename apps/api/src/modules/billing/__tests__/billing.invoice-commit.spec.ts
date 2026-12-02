import 'reflect-metadata';
import { InternalServerErrorException, Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { OrgPlan } from '@vewport/shared-types';
import { QueryFailedError, type EntityManager, type FindOneOptions, type Repository } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import { Organization } from '../../organizations/entities/organization.entity';
import type { Membership } from '../../organizations/entities/membership.entity';
import type { OrganizationsService } from '../../organizations/organizations.service';
import type { UsersService } from '../../users/users.service';
import type { LifecycleService } from '../../lifecycle/lifecycle.service';
import { BillingEvent } from '../entities/billing-event.entity';
import type { StripeService, WebhookEventResult } from '../stripe.service';
import { BillingService } from '../billing.service';

const orgId = '06434163-130a-4438-83dd-851c6652ba76', receiptId = 'e9e2c188-2a86-43db-8875-1d1d2d8c4dfb';
const eventId = 'evt_owned_paid', customer = 'cus_owned_paid', privateDetail = 'PRIVATE_QUERY_AND_PROVIDER_DETAIL';
interface Options { receiptFault?: boolean; lostCompletion?: boolean; preprocessed?: boolean;
  collision?: boolean; originalSubscription?: string; storedType?: string; type?: string }
interface InvoiceHandlers {
  onInvoicePaymentFailed(object: Record<string, unknown>): Promise<void>;
  onInvoicePaymentActionRequired(object: Record<string, unknown>): Promise<void>;
}
const cloneOrg = (row: Organization): Organization => Object.assign(new Organization(), row, { limits: { ...row.limits },
  pastDueSince: row.pastDueSince ? new Date(row.pastDueSince.getTime()) : null });
const cloneReceipt = (row: BillingEvent | null): BillingEvent | null => row ? Object.assign(new BillingEvent(), row,
  { payload: { ...row.payload }, receivedAt: new Date(row.receivedAt.getTime()), processedAt: row.processedAt ? new Date(row.processedAt.getTime()) : null }) : null;
const duplicate = (): QueryFailedError<Error & { code: string }> => new QueryFailedError('OWNED_SQL', [], Object.assign(new Error(privateDetail), { code: '23505' }));

/** Unit mutex and rollback snapshots model orchestration; native PostgreSQL proves the real commit. */
function fixture(options: Options = {}) {
  let org: Organization = Object.assign(new Organization(), { id: orgId, name: 'Owned', plan: OrgPlan.STARTER,
    stripeCustomerId: customer, stripeSubscriptionId: 'sub_B', stripePriceId: 'price_owned', screenAddonQuantity: 2,
    pastDueSince: new Date('2026-11-01T00:00:00.000Z'), dunningStage: 2, freeExpiresAt: null,
    contentPurgeAt: null, contentPurgedAt: null, limits: { maxScreens: 4, maxStorage: 100, maxDesigns: 100, maxPreviewRecordings: 100 } });
  const type = options.type ?? 'invoice.paid';
  const initialReceipt = (): BillingEvent => Object.assign(new BillingEvent(), { id: receiptId, stripeEventId: eventId,
    type: options.storedType ?? type, payload: { id: 'in_owned', customer, subscription: options.originalSubscription ?? 'sub_B' },
    receivedAt: new Date('2026-11-05T00:00:00.000Z'), processedAt: options.preprocessed ? new Date('2026-11-05T00:01:00.000Z') : null });
  let receipt: BillingEvent | null = options.preprocessed || options.originalSubscription || options.storedType ? initialReceipt() : null;
  let receiptFault = options.receiptFault ?? false, lostCompletion = options.lostCompletion ?? false, collisionInjected = false;
  const trace: string[] = [];
  const outsideFind = jest.fn(async (query: FindOneOptions<BillingEvent>) => {
    expect(query).toEqual({ where: { stripeEventId: eventId } }); return cloneReceipt(receipt);
  });
  const outsideSave = jest.fn(async (value: BillingEvent): Promise<BillingEvent> => {
    if (value.processedAt) { trace.push('generic-receipt-save'); receipt = cloneReceipt(value); return value; }
    if (options.collision && !collisionInjected) { collisionInjected = true; receipt = initialReceipt(); throw duplicate(); }
    if (receipt) throw duplicate();
    receipt = initialReceipt(); return cloneReceipt(receipt)!;
  });
  let eventLocked = false;
  const eventRead = jest.fn(async (query: FindOneOptions<BillingEvent>) => {
    expect(query).toEqual({ where: { id: receiptId, stripeEventId: eventId }, lock: { mode: 'pessimistic_write' } });
    eventLocked = true; trace.push('event-lock'); return cloneReceipt(receipt);
  });
  const eventSave = jest.fn(async (value: BillingEvent): Promise<BillingEvent> => {
    expect(eventLocked).toBe(true); expect(value.processedAt).toBeInstanceOf(Date); trace.push('receipt-save');
    if (receiptFault) { receiptFault = false; throw new Error(privateDetail); }
    receipt = cloneReceipt(value); return value;
  });
  const orgRead = jest.fn(async (query: FindOneOptions<Organization>) => {
    expect(eventLocked).toBe(true);
    expect(query).toEqual(query.lock ? { where: { id: orgId, stripeCustomerId: customer }, lock: { mode: 'pessimistic_write' } }
      : { where: { stripeCustomerId: customer } });
    trace.push(query.lock ? 'org-lock' : 'org-discovery'); return cloneOrg(org);
  });
  const orgSave = jest.fn(async (value: Organization): Promise<Organization> => { expect(eventLocked).toBe(true); trace.push('org-save'); org = cloneOrg(value); return value; });
  let tail = Promise.resolve();
  const transaction = jest.fn(async (work: (manager: EntityManager) => Promise<unknown>) => {
    const previous = tail; let release: () => void = () => undefined;
    tail = new Promise<void>(resolve => { release = resolve; }); await previous;
    const beforeOrg = cloneOrg(org), beforeReceipt = cloneReceipt(receipt); let committed = false;
    const runner = { isTransactionActive: true }; eventLocked = false; trace.push('begin');
    const manager = { queryRunner: runner, getRepository: (entity: typeof Organization | typeof BillingEvent) => {
      if (entity === Organization) return { findOne: orgRead, save: orgSave };
      if (entity === BillingEvent) return { findOne: eventRead, save: eventSave };
      throw new Error('Unexpected transaction repository');
    } };
    try {
      const result = await work(manager as unknown as EntityManager); committed = true; trace.push('commit');
      if (lostCompletion) { lostCompletion = false; throw new Error(privateDetail); }
      return result;
    } catch (error: unknown) {
      if (!committed) { org = beforeOrg; receipt = beforeReceipt; trace.push('rollback'); }
      throw error;
    } finally { runner.isTransactionActive = false; release(); }
  });
  const event: WebhookEventResult = { id: eventId, type, data: { object: { id: 'in_owned', customer, subscription: 'sub_B' } } };
  const stripe = { constructWebhookEvent: jest.fn(() => event), retrieveSubscription: jest.fn() };
  const config = { get: (key: string): unknown => key === 'APP_URL' ? 'https://owned.example.invalid' : '' };
  const service = new BillingService({ manager: { transaction } } as unknown as Repository<Organization>,
    { findOne: outsideFind, save: outsideSave, create: (value: Partial<BillingEvent>) => Object.assign(initialReceipt(), value) } as unknown as Repository<BillingEvent>,
    stripe as unknown as StripeService, config as unknown as ConfigService<EnvConfig, true>, {} as OrganizationsService,
    {} as UsersService, {} as Repository<Membership>, {} as LifecycleService);
  const notice = jest.spyOn(service, 'notifyOwners').mockRejectedValue(new Error('Paid invoices must not notify'));
  return { service, handlers: service as unknown as InvoiceHandlers, transaction, trace, eventRead, eventSave, orgRead, orgSave,
    outsideFind, notice, stripe, deliver: () => service.handleWebhook(Buffer.from('{}'), 'owned-signature', undefined),
    get org() { return cloneOrg(org); }, get receipt() { return cloneReceipt(receipt); } };
}

afterEach(() => jest.restoreAllMocks());

describe('Paid invoice SQL receipt commit', () => {
  it('commits receipt and paid dunning together under Event→Org locks while retaining the current subscription', async () => {
    const f = fixture(); expect(await f.deliver()).toMatchObject({ processed: true, dedup: false });
    expect(f.trace).toEqual(['begin', 'event-lock', 'org-discovery', 'org-lock', 'org-save', 'receipt-save', 'commit']);
    expect(f.transaction).toHaveBeenCalledTimes(1); expect(f.org.stripeSubscriptionId).toBe('sub_B');
    expect(f.org.pastDueSince).toBeNull(); expect(f.org.dunningStage).toBe(0); expect(f.receipt?.processedAt).toBeInstanceOf(Date);
    expect(f.notice).not.toHaveBeenCalled(); expect(f.stripe.retrieveSubscription).not.toHaveBeenCalled();
  });

  it('receipt failure rolls back dunning, refuses success, and exact retry commits the pending original event', async () => {
    const logger = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const f = fixture({ receiptFault: true }), before = f.org;
    await expect(f.deliver()).rejects.toThrow('Failed to persist dunning state');
    expect(f.org).toEqual(before); expect(f.receipt?.processedAt).toBeNull(); expect(f.notice).not.toHaveBeenCalled();
    expect(JSON.stringify(logger.mock.calls)).not.toContain(privateDetail);
    expect(await f.deliver()).toMatchObject({ processed: true, dedup: false });
    expect(f.org.pastDueSince).toBeNull(); expect(f.org.stripeSubscriptionId).toBe('sub_B');
  });

  it('simultaneous same-event paid deliveries yield one mutation and one processed replay', async () => {
    const f = fixture(), results = await Promise.all([f.deliver(), f.deliver()]);
    expect(results.filter(result => result.processed)).toHaveLength(1); expect(results.filter(result => result.dedup)).toHaveLength(1);
    expect(f.orgSave).toHaveBeenCalledTimes(1); expect(f.eventSave).toHaveBeenCalledTimes(1);
  });

  it('unknown post-commit completion is not retried and processed replay preserves committed state without org reads', async () => {
    const f = fixture({ lostCompletion: true }); await expect(f.deliver()).rejects.toThrow(InternalServerErrorException);
    expect(f.transaction).toHaveBeenCalledTimes(1); const committed = f.org, receipt = f.receipt;
    expect(receipt?.processedAt).toBeInstanceOf(Date); f.orgRead.mockClear();
    expect(await f.deliver()).toMatchObject({ processed: false, dedup: true });
    expect(f.orgRead).not.toHaveBeenCalled(); expect(f.org).toEqual(committed); expect(f.receipt).toEqual(receipt);
  });

  it('a pending insert collision joins transactional work rather than falsely deduplicating it', async () => {
    const f = fixture({ collision: true }); expect(await f.deliver()).toMatchObject({ processed: true, dedup: false });
    expect(f.outsideFind).toHaveBeenCalledTimes(2); expect(f.eventSave).toHaveBeenCalledTimes(1);
  });

  it('an already processed paid receipt performs no org query, mutation or notice', async () => {
    const f = fixture({ preprocessed: true }); expect(await f.deliver()).toMatchObject({ processed: false, dedup: true });
    expect(f.orgRead).not.toHaveBeenCalled(); expect(f.eventSave).not.toHaveBeenCalled(); expect(f.notice).not.toHaveBeenCalled();
  });

  it('the persisted original invoice subscription controls replay, not a later body', async () => {
    const f = fixture({ originalSubscription: 'sub_A' }), before = f.org;
    expect(await f.deliver()).toMatchObject({ processed: true, dedup: false });
    expect(f.org).toEqual(before); expect(f.orgSave).not.toHaveBeenCalled(); expect(f.receipt?.payload.subscription).toBe('sub_A');
  });

  it('a different stored event type cannot be interpreted as a paid invoice receipt', async () => {
    const f = fixture({ storedType: 'invoice.payment_failed', preprocessed: true });
    await expect(f.deliver()).rejects.toThrow(InternalServerErrorException); expect(f.orgRead).not.toHaveBeenCalled();
  });

  it.each(['invoice.payment_failed', 'invoice.payment_action_required'])('%s retains its generic handler/receipt route pending durable notices', async type => {
    const f = fixture({ type });
    const handler = type === 'invoice.payment_failed' ? 'onInvoicePaymentFailed' : 'onInvoicePaymentActionRequired';
    const dispatch = jest.spyOn(f.handlers, handler).mockResolvedValue(undefined);
    expect(await f.deliver()).toMatchObject({ processed: true, dedup: false });
    expect(dispatch).toHaveBeenCalledTimes(1); expect(f.transaction).not.toHaveBeenCalled(); expect(f.eventRead).not.toHaveBeenCalled();
    expect(f.trace).toEqual(['generic-receipt-save']);
  });
});
