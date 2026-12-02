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

const orgId = '06434163-130a-4438-83dd-851c6652ba76';
const customer = 'cus_owned_identity';
const privateFailure = 'private-provider-receipt-and-database-detail';
interface DeletionHandler { onSubscriptionDeleted(object: Record<string, unknown>): Promise<void> }
interface Options {
  initial?: Partial<Organization>;
  current?: Partial<Organization> | null;
  selfDeployed?: boolean;
  active?: boolean;
  failure?: 'discovery' | 'save' | 'commit';
}
function copy(row: Organization | null): Organization | null {
  if (!row) return null;
  return Object.assign(new Organization(), row, { limits: { ...row.limits },
    freeExpiresAt: row.freeExpiresAt ? new Date(row.freeExpiresAt.getTime()) : null,
    contentPurgeAt: row.contentPurgeAt ? new Date(row.contentPurgeAt.getTime()) : null,
    contentPurgedAt: row.contentPurgedAt ? new Date(row.contentPurgedAt.getTime()) : null,
    pastDueSince: row.pastDueSince ? new Date(row.pastDueSince.getTime()) : null });
}
function build(options: Options = {}) {
  const base = Object.assign(new Organization(), { id: orgId, name: 'Owned', plan: OrgPlan.PROFESSIONAL,
    stripeCustomerId: customer, stripeSubscriptionId: 'sub_A', stripePriceId: 'price_owned',
    screenAddonQuantity: 3, freeExpiresAt: null, contentPurgeAt: null, contentPurgedAt: null,
    pastDueSince: new Date('2026-11-01T12:00:00.000Z'), dunningStage: 1,
    limits: { maxScreens: 5, maxStorage: 1000, maxDesigns: 100, maxPreviewRecordings: 100 },
    createdAt: new Date('2010-01-15T00:00:00.000Z') });
  const initial = Object.assign(copy(base)!, options.initial);
  let stored = options.current === null ? null : Object.assign(copy(base)!, options.current);
  const discovery = jest.fn(async (query: FindOneOptions<Organization>): Promise<Organization | null> => {
    if (options.failure === 'discovery') throw new Error(privateFailure);
    expect(query).toEqual({ where: { stripeCustomerId: customer } }); return copy(initial);
  });
  const lockedRead = jest.fn(async (query: FindOneOptions<Organization>): Promise<Organization | null> => {
    expect(query).toEqual({ where: { id: initial.id, stripeCustomerId: customer }, lock: { mode: 'pessimistic_write' } });
    if (!stored || stored.id !== initial.id || stored.stripeCustomerId !== customer) return null;
    return copy(stored);
  });
  const save = jest.fn(async (row: Organization): Promise<Organization> => {
    if (options.failure === 'save') throw new Error(privateFailure);
    stored = copy(row); return row;
  });
  const transactional = { findOne: (query: FindOneOptions<Organization>) => query.lock ? lockedRead(query) : discovery(query), save };
  const manager = { queryRunner: { isTransactionActive: true }, getRepository: (entity: typeof Organization) => { expect(entity).toBe(Organization); return transactional; } };
  // A unit-owned rollback snapshot verifies orchestration, not PostgreSQL locks.
  const transaction = jest.fn(async (work: (value: EntityManager) => Promise<unknown>) => {
    const before = copy(stored);
    try {
      const result = await work(manager as unknown as EntityManager);
      if (options.failure === 'commit') throw new Error(privateFailure);
      return result;
    } catch (error: unknown) { stored = before; throw error; }
  });
  const outsideSave = jest.fn(async (_row: Organization): Promise<Organization> => { throw new Error('Nontransaction cancellation write'); });
  const rights = { protectsLocalContent: () => options.selfDeployed === true,
    isSelfDeployed: () => options.selfDeployed === true, hasPurchasedVersion: () => options.active === true };
  const config = { get: (key: string): unknown => key === 'APP_URL' ? 'https://owned.example.invalid' : key === 'BILLING_DUNNING_GRACE_DAYS' ? 14 : '' };
  const service = new BillingService({ findOne: discovery, save: outsideSave, manager: { transaction } } as unknown as Repository<Organization>,
    {} as Repository<BillingEvent>, {} as StripeService, config as unknown as ConfigService<EnvConfig, true>,
    {} as OrganizationsService, {} as UsersService, {} as Repository<Membership>, {} as LifecycleService,
    rights as unknown as SoftwareRightsService);
  return { handler: service as unknown as DeletionHandler, discovery, lockedRead, save, outsideSave, transaction,
    get row() { return copy(stored); } };
}

afterEach(() => jest.restoreAllMocks());

describe('Billing cancellation subscription identity', () => {
  it('cancels the matching current legacy subscription only through the scoped locked repository', async () => {
    const fixture = build();
    await fixture.handler.onSubscriptionDeleted({ id: 'sub_A', customer });
    expect(fixture.transaction).toHaveBeenCalledTimes(1); expect(fixture.lockedRead).toHaveBeenCalledTimes(1);
    expect(fixture.save).toHaveBeenCalledTimes(1); expect(fixture.outsideSave).not.toHaveBeenCalled();
    expect(fixture.row).toMatchObject({ id: orgId, plan: OrgPlan.FREE, stripeCustomerId: customer,
      stripeSubscriptionId: null, stripePriceId: null, screenAddonQuantity: 0, pastDueSince: null, dunningStage: 0 });
    expect(fixture.row?.freeExpiresAt).toBeInstanceOf(Date); expect(fixture.row?.contentPurgeAt).toBeInstanceOf(Date);
  });

  it('uses the fresh lock result when initial discovery saw A but replacement B committed before the locked read', async () => {
    const fixture = build({ initial: { stripeSubscriptionId: 'sub_A' }, current: { stripeSubscriptionId: 'sub_B', stripePriceId: 'price_B' } });
    const before = fixture.row;
    await fixture.handler.onSubscriptionDeleted({ id: 'sub_A', customer });
    expect(fixture.lockedRead).toHaveBeenCalledTimes(1); expect(fixture.save).not.toHaveBeenCalled();
    expect(fixture.row).toEqual(before);
  });

  it('leaves an already-current replacement B unchanged on a delayed A deletion', async () => {
    const fixture = build({ initial: { stripeSubscriptionId: 'sub_B' }, current: { stripeSubscriptionId: 'sub_B' } });
    const before = fixture.row;
    await fixture.handler.onSubscriptionDeleted({ id: 'sub_A', customer });
    expect(fixture.row).toEqual(before); expect(fixture.save).not.toHaveBeenCalled();
  });

  it('keeps both organization and customer in the locked reload when customer ownership changed', async () => {
    const fixture = build({ current: { stripeCustomerId: 'cus_other', stripeSubscriptionId: 'sub_A' } });
    const before = fixture.row;
    await fixture.handler.onSubscriptionDeleted({ id: 'sub_A', customer });
    expect(fixture.lockedRead).toHaveBeenCalledTimes(1); expect(fixture.save).not.toHaveBeenCalled(); expect(fixture.row).toEqual(before);
  });

  it('does not recreate timers when the current subscription has already ended', async () => {
    const fixture = build({ current: { stripeSubscriptionId: null, plan: OrgPlan.FREE,
      freeExpiresAt: new Date('2026-11-01T00:00:00.000Z'), contentPurgeAt: new Date('2027-01-01T00:00:00.000Z') } });
    const before = fixture.row;
    await fixture.handler.onSubscriptionDeleted({ id: 'sub_A', customer });
    expect(fixture.row).toEqual(before); expect(fixture.save).not.toHaveBeenCalled();
  });

  it('a repeated matching deletion cannot renew dates or save the ended binding again', async () => {
    const fixture = build();
    await fixture.handler.onSubscriptionDeleted({ id: 'sub_A', customer }); const first = fixture.row;
    await fixture.handler.onSubscriptionDeleted({ id: 'sub_A', customer });
    expect(fixture.row).toEqual(first); expect(fixture.save).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, '', '  ', 'x'.repeat(256)])('ignores missing or unbounded subscription identity before any organization read (%s)', async id => {
    const fixture = build(); const before = fixture.row;
    await fixture.handler.onSubscriptionDeleted({ id, customer });
    expect(fixture.discovery).not.toHaveBeenCalled(); expect(fixture.transaction).not.toHaveBeenCalled(); expect(fixture.row).toEqual(before);
  });

  it.each([true, false])('preserves local content for explicit self-profile while cancelling matching hosting (active=%s)', async active => {
    const fixture = build({ selfDeployed: true, active });
    await fixture.handler.onSubscriptionDeleted({ id: 'sub_A', customer });
    expect(fixture.row?.stripeSubscriptionId).toBeNull(); expect(fixture.row?.plan).toBe(OrgPlan.FREE);
    expect(fixture.row?.freeExpiresAt).toBeInstanceOf(Date); expect(fixture.row?.contentPurgeAt).toBeNull();
  });

  it('keeps an existing legacy purge deadline when a matching subscription ends', async () => {
    const deadline = new Date('2027-01-01T00:00:00.000Z');
    const fixture = build({ current: { contentPurgeAt: deadline } });
    await fixture.handler.onSubscriptionDeleted({ id: 'sub_A', customer });
    expect(fixture.row?.contentPurgeAt).toEqual(deadline);
  });

  it.each(['discovery', 'save', 'commit'] as const)('returns a typed static storage failure and restores unit transaction state after %s failure', async failure => {
    const logger = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const fixture = build({ failure }), before = fixture.row;
    await expect(fixture.handler.onSubscriptionDeleted({ id: 'sub_A', customer })).rejects.toThrow(InternalServerErrorException);
    expect(fixture.row).toEqual(before); expect(fixture.outsideSave).not.toHaveBeenCalled();
    const logs = JSON.stringify(logger.mock.calls); expect(logs).toContain('Subscription cancellation storage failure');
    expect(logs).not.toContain(privateFailure);
  });
});
