import 'reflect-metadata';
import { InternalServerErrorException, Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { OrgPlan } from '@vewport/shared-types';
import type { EntityManager, FindOneOptions, Repository } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import type { SoftwareRightsService } from '../../../common/limits/software-rights.service';
import { Organization } from '../../organizations/entities/organization.entity';
import type { Membership } from '../../organizations/entities/membership.entity';
import type { OrganizationsService } from '../../organizations/organizations.service';
import type { UsersService } from '../../users/users.service';
import type { LifecycleService } from '../../lifecycle/lifecycle.service';
import type { BillingEvent } from '../entities/billing-event.entity';
import type { StripeService } from '../stripe.service';
import { BillingService } from '../billing.service';

type Action = 'paid' | 'failed' | 'action-required';
interface Handlers {
  onInvoicePaid(object: Record<string, unknown>): Promise<void>;
  onInvoicePaymentFailed(object: Record<string, unknown>): Promise<void>;
  onInvoicePaymentActionRequired(object: Record<string, unknown>): Promise<void>;
}
interface Options { initial?: Partial<Organization>; current?: Partial<Organization>; failure?: 'discovery' | 'save' | 'commit' }
const orgId = '06434163-130a-4438-83dd-851c6652ba76', customer = 'cus_owned_invoice';
const privateDetail = 'PRIVATE_SQL_QUERY_AND_PROVIDER_DATA';
function copy(value: Organization): Organization {
  return Object.assign(new Organization(), value, { limits: { ...value.limits },
    pastDueSince: value.pastDueSince ? new Date(value.pastDueSince.getTime()) : null,
    freeExpiresAt: value.freeExpiresAt ? new Date(value.freeExpiresAt.getTime()) : null,
    contentPurgeAt: value.contentPurgeAt ? new Date(value.contentPurgeAt.getTime()) : null });
}
/** Snapshot rollback models service orchestration; real native PG proves row locks. */
function fixture(options: Options = {}) {
  const base: Organization = Object.assign(new Organization(), { id: orgId, name: 'Owned', plan: OrgPlan.PROFESSIONAL,
    stripeCustomerId: customer, stripeSubscriptionId: 'sub_B', stripePriceId: 'price_owned', screenAddonQuantity: 2,
    pastDueSince: new Date('2026-11-01T00:00:00.000Z'), dunningStage: 2,
    freeExpiresAt: null, contentPurgeAt: null, contentPurgedAt: null,
    limits: { maxScreens: 5, maxStorage: 100, maxDesigns: 100, maxPreviewRecordings: 100 } });
  const initial: Organization = Object.assign(copy(base), options.initial);
  let row: Organization = Object.assign(copy(base), options.current), active = false;
  const trace: string[] = [];
  const findOne = jest.fn(async (query: FindOneOptions<Organization>): Promise<Organization | null> => {
    expect(active).toBe(true);
    if (options.failure === 'discovery' && !query.lock) throw new Error(privateDetail);
    if (!query.lock) {
      trace.push('discovery');
      const where = query.where as { stripeCustomerId?: string };
      return where.stripeCustomerId === initial.stripeCustomerId ? copy(initial) : null;
    }
    expect(query).toEqual({ where: { id: initial.id, stripeCustomerId: customer }, lock: { mode: 'pessimistic_write' } });
    trace.push('org-lock'); return row.id === initial.id && row.stripeCustomerId === customer ? copy(row) : null;
  });
  const save = jest.fn(async (value: Organization): Promise<Organization> => {
    expect(active).toBe(true); trace.push('save');
    if (options.failure === 'save') throw new Error(privateDetail);
    row = copy(value); return value;
  });
  const transaction = jest.fn(async (work: (manager: EntityManager) => Promise<unknown>) => {
    const before = copy(row); active = true; trace.push('begin');
    const runner = { isTransactionActive: true };
    const manager = { queryRunner: runner, getRepository: (entity: typeof Organization) => { expect(entity).toBe(Organization); return { findOne, save }; } };
    try {
      const result = await work(manager as unknown as EntityManager);
      if (options.failure === 'commit') throw new Error(privateDetail);
      trace.push('commit'); return result;
    } catch (error: unknown) { row = before; trace.push('rollback'); throw error; }
    finally { active = false; runner.isTransactionActive = false; }
  });
  const outsideRead = jest.fn(async (): Promise<Organization | null> => { throw new Error('Invoice read escaped transaction'); });
  const outsideSave = jest.fn(async (_value: Organization): Promise<Organization> => { throw new Error('Invoice write escaped transaction'); });
  const config = { get: (key: string): unknown => key === 'APP_URL' ? 'https://owned.example.invalid' : key === 'BILLING_DUNNING_GRACE_DAYS' ? 14 : '' };
  const service = new BillingService({ findOne: outsideRead, save: outsideSave, manager: { transaction } } as unknown as Repository<Organization>,
    {} as Repository<BillingEvent>, {} as StripeService, config as unknown as ConfigService<EnvConfig, true>,
    {} as OrganizationsService, {} as UsersService, {} as Repository<Membership>, {} as LifecycleService,
    { isSelfDeployed: () => false } as unknown as SoftwareRightsService);
  const notify = jest.spyOn(service, 'notifyOwners').mockImplementation(async () => {
    expect(active).toBe(false); expect(trace[trace.length - 1]).toBe('commit'); trace.push('notice'); return 1;
  });
  const handlers = service as unknown as Handlers;
  const deliver = (action: Action, subscription: unknown = 'sub_B', invoiceCustomer = customer) => {
    const object = { id: 'in_owned', customer: invoiceCustomer, subscription };
    return action === 'paid' ? handlers.onInvoicePaid(object)
      : action === 'failed' ? handlers.onInvoicePaymentFailed(object) : handlers.onInvoicePaymentActionRequired(object);
  };
  return { deliver, handlers, trace, findOne, save, transaction, notify, outsideRead, outsideSave, get row() { return copy(row); } };
}

afterEach(() => jest.restoreAllMocks());

describe('Invoice current-subscription identity fence', () => {
  it.each(['paid', 'failed', 'action-required'] as const)('old subscription A cannot change current B on %s', async action => {
    const f = fixture(), before = f.row; await f.deliver(action, 'sub_A');
    expect(f.row).toEqual(before); expect(f.save).not.toHaveBeenCalled(); expect(f.notify).not.toHaveBeenCalled();
    expect(f.transaction).toHaveBeenCalledTimes(1); expect(f.outsideRead).not.toHaveBeenCalled();
  });

  it.each([null, '', '  ', 'x'.repeat(256), { id: '' }])('missing/null/unbounded/non-subscription identity cannot mutate hosting (%p)', async subscription => {
    const f = fixture(), before = f.row; await f.deliver('paid', subscription);
    expect(f.row).toEqual(before); expect(f.transaction).not.toHaveBeenCalled(); expect(f.notify).not.toHaveBeenCalled();
  });

  it('an invoice with no subscription field cannot clear a subscription dunning episode', async () => {
    const f = fixture(), before = f.row;
    await f.handlers.onInvoicePaid({ id: 'in_non_subscription', customer });
    expect(f.row).toEqual(before); expect(f.transaction).not.toHaveBeenCalled(); expect(f.save).not.toHaveBeenCalled();
  });

  it('accepts the pinned scalar/expanded contract and matching expanded B clears only dunning fields', async () => {
    const f = fixture(), before = f.row; await f.deliver('paid', { id: 'sub_B', object: 'subscription' });
    expect(f.row).toEqual(Object.assign(copy(before), { pastDueSince: null, dunningStage: 0 }));
    expect(f.save).toHaveBeenCalledTimes(1); expect(f.notify).not.toHaveBeenCalled();
  });

  it('matching failed invoice preserves an existing episode and later stage, then notifies after commit', async () => {
    const f = fixture(), before = f.row; await f.deliver('failed');
    expect(f.row.pastDueSince).toEqual(before.pastDueSince); expect(f.row.dunningStage).toBe(2);
    expect(f.notify).toHaveBeenCalledTimes(1); expect(f.trace.slice(-2)).toEqual(['commit', 'notice']);
  });

  it('matching SCA opens one episode without advancing stage and repeated SCA does not renew or save it', async () => {
    const f = fixture({ current: { pastDueSince: null, dunningStage: 0 } });
    await f.deliver('action-required'); const opened = f.row.pastDueSince;
    expect(opened).toBeInstanceOf(Date); expect(f.row.dunningStage).toBe(0);
    // The real fresh query's result, not discovery's older metadata, controls it.
    await f.deliver('action-required'); expect(f.row.pastDueSince).toEqual(opened);
    expect(f.save).toHaveBeenCalledTimes(1); expect(f.notify).toHaveBeenCalledTimes(2);
  });

  it('fresh locked B wins when discovery observed A before replacement committed', async () => {
    const f = fixture({ initial: { stripeSubscriptionId: 'sub_A' }, current: { stripeSubscriptionId: 'sub_B' } }), before = f.row;
    await f.deliver('paid', 'sub_A'); expect(f.row).toEqual(before); expect(f.save).not.toHaveBeenCalled();
    expect(f.trace).toEqual(['begin', 'discovery', 'org-lock', 'commit']);
  });

  it('unknown customer cannot reach a scoped mutation', async () => {
    const f = fixture(), before = f.row; await f.deliver('failed', 'sub_B', 'cus_foreign');
    expect(f.row).toEqual(before); expect(f.save).not.toHaveBeenCalled(); expect(f.notify).not.toHaveBeenCalled();
  });

  it('customer movement after discovery makes the scoped locked row ineligible', async () => {
    const f = fixture({ current: { stripeCustomerId: 'cus_moved' } }), before = f.row;
    await f.deliver('paid'); expect(f.row).toEqual(before); expect(f.save).not.toHaveBeenCalled();
  });

  it('matching paid invoice is a no-op when the current episode is already clear', async () => {
    const f = fixture({ current: { pastDueSince: null, dunningStage: 0 } }); await f.deliver('paid');
    expect(f.save).not.toHaveBeenCalled(); expect(f.notify).not.toHaveBeenCalled();
  });

  it.each(['discovery', 'save', 'commit'] as const)('storage %s failure rolls back, keeps the existing public error and sends no notice', async failure => {
    const logger = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const f = fixture({ failure }), before = f.row;
    await expect(f.deliver('failed')).rejects.toThrow(InternalServerErrorException);
    expect(f.row).toEqual(before); expect(f.notify).not.toHaveBeenCalled(); expect(f.outsideSave).not.toHaveBeenCalled();
    expect(JSON.stringify(logger.mock.calls)).toContain('Invoice dunning storage failure');
    expect(JSON.stringify(logger.mock.calls)).not.toContain(privateDetail);
  });
});
