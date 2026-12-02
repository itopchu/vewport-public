import 'reflect-metadata';
import { InternalServerErrorException, Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { OrgPlan } from '@vewport/shared-types';
import { QueryFailedError, type EntityManager, type FindOneOptions, type Repository } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import type { SoftwareRightsService } from '../../../common/limits/software-rights.service';
import { Organization } from '../../organizations/entities/organization.entity';
import type { Membership } from '../../organizations/entities/membership.entity';
import type { OrganizationsService } from '../../organizations/organizations.service';
import type { UsersService } from '../../users/users.service';
import type { LifecycleService } from '../../lifecycle/lifecycle.service';
import { BillingEvent } from '../entities/billing-event.entity';
import type { StripeService, WebhookEventResult } from '../stripe.service';
import { BillingService } from '../billing.service';

const orgId = '06434163-130a-4438-83dd-851c6652ba76';
const rowId = '1c87c8de-2c2a-490c-a13b-5bfe4cbbfe3e';
const eventId = 'evt_owned_cancellation';
const privateDetail = 'PRIVATE_DATABASE_QUERY_AND_RECEIPT';
interface Options { receiptFailures?: number; lostCompletion?: boolean; preprocessed?: boolean;
  collision?: boolean; collisionMissing?: boolean; storedType?: string; storedSubscription?: string }
function cloneOrg(value: Organization): Organization {
  return Object.assign(new Organization(), value, { limits: { ...value.limits },
    freeExpiresAt: value.freeExpiresAt ? new Date(value.freeExpiresAt.getTime()) : null,
    pastDueSince: value.pastDueSince ? new Date(value.pastDueSince.getTime()) : null,
    contentPurgeAt: value.contentPurgeAt ? new Date(value.contentPurgeAt.getTime()) : null });
}
function cloneEvent(value: BillingEvent | null): BillingEvent | null {
  return value ? Object.assign(new BillingEvent(), value, { payload: { ...value.payload },
    processedAt: value.processedAt ? new Date(value.processedAt.getTime()) : null,
    receivedAt: new Date(value.receivedAt.getTime()) }) : null;
}
function collision(): QueryFailedError<Error & { code: string }> {
  return new QueryFailedError('OWNED_PRIVATE_QUERY', [], Object.assign(new Error(privateDetail), { code: '23505' }));
}

/** Unit transaction/mutex models orchestration only; native PG proves locks and COMMIT. */
function fixture(options: Options = {}) {
  let org: Organization = Object.assign(new Organization(), { id: orgId, name: 'Owned', plan: OrgPlan.STARTER,
    stripeCustomerId: 'cus_owned', stripeSubscriptionId: 'sub_owned', stripePriceId: 'price_owned',
    screenAddonQuantity: 2, freeExpiresAt: null, pastDueSince: new Date('2026-11-01T00:00:00.000Z'),
    dunningStage: 1, contentPurgeAt: null, contentPurgedAt: null,
    limits: { maxScreens: 4, maxStorage: 100, maxDesigns: 100, maxPreviewRecordings: 100 },
    createdAt: new Date('2010-01-15T00:00:00.000Z') });
  const makeEvent = (): BillingEvent => Object.assign(new BillingEvent(), { id: rowId, stripeEventId: eventId,
    type: options.storedType ?? 'customer.subscription.deleted', payload: { id: options.storedSubscription ?? 'sub_owned', customer: 'cus_owned' },
    receivedAt: new Date('2026-11-05T00:00:00.000Z'), processedAt: options.preprocessed ? new Date('2026-11-05T00:01:00.000Z') : null });
  let receipt: BillingEvent | null = options.preprocessed || options.storedType || options.storedSubscription ? makeEvent() : null;
  let receiptFailures = options.receiptFailures ?? 0, loseCompletion = options.lostCompletion ?? false, raced = false;
  const trace: string[] = [];
  const outerFind = jest.fn(async (query: FindOneOptions<BillingEvent>) => {
    expect(query).toEqual({ where: { stripeEventId: eventId } }); return cloneEvent(receipt);
  });
  const outerSave = jest.fn(async (value: BillingEvent): Promise<BillingEvent> => {
    expect(value.processedAt).toBeNull();
    if (options.collision && !raced) { raced = true; if (!options.collisionMissing) receipt = makeEvent(); throw collision(); }
    if (receipt) throw collision();
    receipt = makeEvent(); return cloneEvent(receipt)!;
  });
  let eventLocked = false;
  const eventRead = jest.fn(async (query: FindOneOptions<BillingEvent>) => {
    expect(query).toEqual({ where: { id: rowId, stripeEventId: eventId }, lock: { mode: 'pessimistic_write' } });
    trace.push('event-lock'); eventLocked = true; return cloneEvent(receipt);
  });
  const eventSave = jest.fn(async (value: BillingEvent): Promise<BillingEvent> => {
    expect(eventLocked).toBe(true); expect(value.processedAt).toBeInstanceOf(Date); trace.push('receipt-save');
    if (receiptFailures > 0) { receiptFailures--; throw new Error(privateDetail); }
    receipt = cloneEvent(value); return value;
  });
  const orgRead = jest.fn(async (query: FindOneOptions<Organization>) => {
    expect(eventLocked).toBe(true);
    if (query.lock) { expect(query).toEqual({ where: { id: orgId, stripeCustomerId: 'cus_owned' }, lock: { mode: 'pessimistic_write' } }); trace.push('org-lock'); }
    else { expect(query).toEqual({ where: { stripeCustomerId: 'cus_owned' } }); trace.push('org-discovery'); }
    return cloneOrg(org);
  });
  const orgSave = jest.fn(async (value: Organization): Promise<Organization> => {
    expect(eventLocked).toBe(true); trace.push('org-save'); org = cloneOrg(value); return value;
  });
  const eventRepository = { findOne: eventRead, save: eventSave }, orgRepository = { findOne: orgRead, save: orgSave };
  let tail = Promise.resolve();
  const transaction = jest.fn(async (work: (manager: EntityManager) => Promise<unknown>) => {
    const previous = tail; let release: () => void = () => undefined;
    tail = new Promise<void>(resolve => { release = resolve; }); await previous;
    const beforeOrg = cloneOrg(org), beforeReceipt = cloneEvent(receipt);
    const runner = { isTransactionActive: true }; let committed = false; eventLocked = false; trace.push('begin');
    const manager = { queryRunner: runner, getRepository: (entity: typeof Organization | typeof BillingEvent) => {
      if (entity === Organization) return orgRepository;
      if (entity === BillingEvent) return eventRepository;
      throw new Error('Unexpected transaction repository');
    } };
    try {
      const result = await work(manager as unknown as EntityManager); committed = true; trace.push('commit');
      if (loseCompletion) { loseCompletion = false; throw new Error(privateDetail); }
      return result;
    } catch (error: unknown) {
      if (!committed) { org = beforeOrg; receipt = beforeReceipt; trace.push('rollback'); }
      throw error;
    } finally { runner.isTransactionActive = false; release(); }
  });
  const event: WebhookEventResult = { id: eventId, type: 'customer.subscription.deleted', data: { object: { id: 'sub_owned', customer: 'cus_owned' } } };
  const stripe = { constructWebhookEvent: jest.fn(() => event), retrieveSubscription: jest.fn() };
  const config = { get: (key: string): unknown => key === 'APP_URL' ? 'https://owned.example.invalid' : '' };
  const service = new BillingService({ manager: { transaction } } as unknown as Repository<Organization>,
    { findOne: outerFind, save: outerSave, create: (value: Partial<BillingEvent>) => Object.assign(makeEvent(), value) } as unknown as Repository<BillingEvent>,
    stripe as unknown as StripeService, config as unknown as ConfigService<EnvConfig, true>, {} as OrganizationsService,
    {} as UsersService, {} as Repository<Membership>, {} as LifecycleService,
    { protectsLocalContent: () => true } as unknown as SoftwareRightsService);
  return { service, transaction, trace, eventRead, eventSave, orgRead, orgSave, outerFind, outerSave, stripe,
    deliver: () => service.handleWebhook(Buffer.from('{}'), 'owned-signature', undefined),
    get org() { return cloneOrg(org); }, get receipt() { return cloneEvent(receipt); } };
}

afterEach(() => jest.restoreAllMocks());

describe('Cancellation receipt and hosting commit', () => {
  it('uses one Event→Org transaction and saves the processed receipt after the scoped hosting change', async () => {
    const f = fixture(); expect(await f.deliver()).toMatchObject({ processed: true, dedup: false });
    expect(f.trace).toEqual(['begin', 'event-lock', 'org-discovery', 'org-lock', 'org-save', 'receipt-save', 'commit']);
    expect(f.transaction).toHaveBeenCalledTimes(1); expect(f.receipt?.processedAt).toBeInstanceOf(Date);
    expect(f.org.stripeSubscriptionId).toBeNull(); expect(f.stripe.retrieveSubscription).not.toHaveBeenCalled();
  });

  it('a receipt-save fault rejects and rolls back the hosting change together with processedAt', async () => {
    const logger = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const f = fixture({ receiptFailures: 1 }), before = f.org;
    await expect(f.deliver()).rejects.toThrow(InternalServerErrorException);
    expect(f.org).toEqual(before); expect(f.receipt?.processedAt).toBeNull(); expect(f.trace[f.trace.length - 1]).toBe('rollback');
    expect(f.transaction).toHaveBeenCalledTimes(1); expect(JSON.stringify(logger.mock.calls)).not.toContain(privateDetail);
  });

  it('same-event retry after a rolled-back receipt failure can commit once', async () => {
    const f = fixture({ receiptFailures: 1 }); await expect(f.deliver()).rejects.toThrow(InternalServerErrorException);
    expect(await f.deliver()).toMatchObject({ processed: true, dedup: false });
    expect(f.receipt?.processedAt).toBeInstanceOf(Date); expect(f.org.stripeSubscriptionId).toBeNull();
    expect(await f.deliver()).toMatchObject({ processed: false, dedup: true });
    expect(f.orgSave).toHaveBeenCalledTimes(2); // First attempted save was rolled back.
  });

  it('concurrent same-event deliveries join the ledger lock and yield one mutation and one replay', async () => {
    const f = fixture(); const results = await Promise.all([f.deliver(), f.deliver()]);
    expect(results.filter(value => value.processed)).toHaveLength(1); expect(results.filter(value => value.dedup)).toHaveLength(1);
    expect(f.orgSave).toHaveBeenCalledTimes(1); expect(f.eventSave).toHaveBeenCalledTimes(1);
    expect(f.eventRead).toHaveBeenCalledTimes(2); expect(f.orgRead).toHaveBeenCalledTimes(2);
  });

  it('unknown completion failure is not retried; durable receipt replay preserves the original committed dates', async () => {
    const f = fixture({ lostCompletion: true }); await expect(f.deliver()).rejects.toThrow(InternalServerErrorException);
    expect(f.transaction).toHaveBeenCalledTimes(1); expect(f.receipt?.processedAt).toBeInstanceOf(Date);
    const committed = f.org, receipt = f.receipt; f.orgRead.mockClear();
    expect(await f.deliver()).toMatchObject({ processed: false, dedup: true });
    expect(f.org).toEqual(committed); expect(f.receipt).toEqual(receipt);
    expect(f.orgRead).not.toHaveBeenCalled(); expect(f.orgSave).toHaveBeenCalledTimes(1); expect(f.eventSave).toHaveBeenCalledTimes(1);
  });

  it('a preprocessed receipt deduplicates before any organization discovery', async () => {
    const f = fixture({ preprocessed: true }); expect(await f.deliver()).toMatchObject({ processed: false, dedup: true });
    expect(f.orgRead).not.toHaveBeenCalled(); expect(f.orgSave).not.toHaveBeenCalled(); expect(f.outerSave).not.toHaveBeenCalled();
  });

  it('a unique insertion collision reloads pending original work instead of acknowledging it as complete', async () => {
    const f = fixture({ collision: true }); expect(await f.deliver()).toMatchObject({ processed: true, dedup: false });
    expect(f.outerFind).toHaveBeenCalledTimes(2); expect(f.eventSave).toHaveBeenCalledTimes(1);
  });

  it('a collision with no recoverable row fails closed before any transaction or organization change', async () => {
    const f = fixture({ collision: true, collisionMissing: true }), before = f.org;
    await expect(f.deliver()).rejects.toThrow(InternalServerErrorException);
    expect(f.transaction).not.toHaveBeenCalled(); expect(f.org).toEqual(before);
  });

  it('redelivery cannot replace the original pending cancellation payload', async () => {
    const f = fixture({ storedSubscription: 'sub_original_other' }), before = f.org;
    expect(await f.deliver()).toMatchObject({ processed: true, dedup: false });
    expect(f.org).toEqual(before); expect(f.orgSave).not.toHaveBeenCalled(); expect(f.receipt?.payload.id).toBe('sub_original_other');
  });

  it('a receipt with another event type fails closed, even if already processed', async () => {
    const f = fixture({ preprocessed: true, storedType: 'invoice.paid' });
    await expect(f.deliver()).rejects.toThrow(InternalServerErrorException);
    expect(f.orgRead).not.toHaveBeenCalled(); expect(f.eventSave).not.toHaveBeenCalled();
  });
});
