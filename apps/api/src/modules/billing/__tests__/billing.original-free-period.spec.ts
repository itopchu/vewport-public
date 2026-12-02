import 'reflect-metadata';
import { ConflictException, InternalServerErrorException, Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { OrgPlan } from '@vewport/shared-types';
import type { EntityManager, FindOneOptions, Repository } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import { Organization } from '../../organizations/entities/organization.entity';
import type { Membership } from '../../organizations/entities/membership.entity';
import { defaultLimitsFor, isFreeExpired, resolveFreeExpiresAt, type OrganizationsService } from '../../organizations/organizations.service';
import type { UsersService } from '../../users/users.service';
import type { LifecycleService } from '../../lifecycle/lifecycle.service';
import { BillingService } from '../billing.service';
import type { BillingEvent } from '../entities/billing-event.entity';
import type { StripeService, SubscriptionSummary } from '../stripe.service';

const ORG = '06434163-130a-4438-83dd-851c6652ba76';
const CUSTOMER = 'cus_original_period', SUB = 'sub_original_period';
const CREATED = new Date('2010-01-15T12:30:00.000Z');
const FALLBACK = new Date('2010-02-15T12:30:00.000Z');
const EXPIRED = new Date('2011-03-10T12:30:00.000Z');
const STAFF = new Date('2030-03-10T12:30:00.000Z');
const EPISODE = new Date('2026-10-01T12:30:00.000Z');

interface PrivateBilling {
  applySubscriptionToOrg(org: Organization, subscription: SubscriptionSummary, manager?: EntityManager): Promise<void>;
  onSubscriptionDeleted(payload: Record<string, unknown>): Promise<void>;
  onCheckoutCompleted(payload: Record<string, unknown>): Promise<void>;
}
function clone(value: Organization): Organization {
  return Object.assign(new Organization(), value, { limits: { ...value.limits },
    freeExpiresAt: value.freeExpiresAt ? new Date(value.freeExpiresAt.getTime()) : null,
    pastDueSince: value.pastDueSince ? new Date(value.pastDueSince.getTime()) : null,
    createdAt: new Date(value.createdAt.getTime()) });
}
function subscription(status: SubscriptionSummary['status'] = 'unpaid', custom = false): SubscriptionSummary {
  const priceId = custom ? 'price_custom' : 'price_starter';
  return { id: SUB, customerId: CUSTOMER, status, priceId, cancelAtPeriodEnd: false,
    currentPeriodEnd: 1_900_000_000, items: [{ id: 'si_original_period', priceId, quantity: custom ? 4 : 1 }] };
}

/** A rollback model tests service orchestration; real PostgreSQL verification owns lock/commit proof. */
function fixture(expiry: Date | null, fresh: Partial<Organization> = {}) {
  const candidate: Organization = Object.assign(new Organization(), { id: ORG, name: 'Owned', plan: OrgPlan.PROFESSIONAL,
    stripeCustomerId: CUSTOMER, stripeSubscriptionId: SUB, stripePriceId: 'price_professional',
    screenAddonQuantity: 0, limits: defaultLimitsFor(OrgPlan.PROFESSIONAL), freeExpiresAt: expiry,
    createdAt: CREATED, pastDueSince: EPISODE, dunningStage: 2, contentPurgeAt: null, contentPurgedAt: null });
  let stored = Object.assign(clone(candidate), fresh), inside = false, failSave = false;
  const trace: string[] = [];
  const lockedRead = jest.fn(async (query: FindOneOptions<Organization>): Promise<Organization | null> => {
    expect(inside).toBe(true);
    if (query.lock) {
      expect(query.lock).toEqual({ mode: 'pessimistic_write' });
      const where = query.where;
      if (!where || Array.isArray(where) || where.id !== ORG) throw new Error('Unscoped fixture lock');
      if (where.stripeCustomerId !== undefined && where.stripeCustomerId !== stored.stripeCustomerId) return null;
      trace.push('org-lock');
    } else {
      expect(query).toEqual({ where: { stripeCustomerId: CUSTOMER } }); trace.push('org-discovery');
    }
    return clone(stored);
  });
  const save = jest.fn(async (value: Organization): Promise<Organization> => {
    expect(inside).toBe(true); expect(value.id).toBe(ORG); trace.push('save');
    if (failSave) throw new Error('PRIVATE_STORAGE_DETAIL'); stored = clone(value); return clone(stored);
  });
  const transaction = jest.fn(async <T>(work: (manager: EntityManager) => Promise<T>): Promise<T> => {
    expect(inside).toBe(false); const before = clone(stored); inside = true; trace.push('begin');
    const manager = { queryRunner: { isTransactionActive: true }, getRepository: (target: typeof Organization) => {
      expect(target).toBe(Organization); return { findOne: lockedRead, save };
    } };
    try { const result = await work(manager as unknown as EntityManager); trace.push('commit'); return result; }
    catch (error: unknown) { stored = before; trace.push('rollback'); throw error; }
    finally { inside = false; }
  });
  const outsideRead = jest.fn(async (query: FindOneOptions<Organization>) => {
    expect(inside).toBe(false); expect(query).toEqual({ where: { stripeCustomerId: CUSTOMER } }); return clone(candidate);
  });
  const outsideSave = jest.fn(async (): Promise<Organization> => { throw new Error('Unlocked organization write'); });
  const provider = jest.fn(async (): Promise<SubscriptionSummary> => {
    expect(inside).toBe(false); trace.push('provider'); return subscription('active');
  });
  const values: Record<string, unknown> = { APP_URL: 'https://owned.example.invalid', BILLING_PRICE_STARTER: 'price_starter',
    BILLING_PRICE_PROFESSIONAL: 'price_professional', BILLING_PRICE_CUSTOM_SCREEN: 'price_custom', BILLING_DUNNING_GRACE_DAYS: 14 };
  const service = new BillingService({ findOne: outsideRead, save: outsideSave, manager: { transaction } } as unknown as Repository<Organization>,
    {} as Repository<BillingEvent>, { retrieveSubscription: provider } as unknown as StripeService,
    { get: (key: string): unknown => values[key] } as unknown as ConfigService<EnvConfig, true>,
    {} as OrganizationsService, {} as UsersService, {} as Repository<Membership>, {} as LifecycleService);
  return { service, handler: service as unknown as PrivateBilling, candidate: clone(candidate), trace, transaction, lockedRead, save, outsideSave, provider,
    get row() { return clone(stored); }, setSaveFailure() { failSave = true; } };
}

beforeEach(() => { jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined); jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined); jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined); });
afterEach(() => jest.restoreAllMocks());

describe('Billing original complimentary period', () => {
  it.each([
    ['expired', EXPIRED, EXPIRED], ['staff extended', STAFF, STAFF], ['creation fallback', null, FALLBACK],
  ] as const)('preserves %s deadline in all three downgrade writers', async (_name, expiry, expected) => {
    const cancelled = fixture(expiry);
    await cancelled.handler.onSubscriptionDeleted({ id: SUB, customer: CUSTOMER });
    expect(cancelled.row.freeExpiresAt).toEqual(expected); expect(cancelled.row.plan).toBe(OrgPlan.FREE);
    const nonpaying = fixture(expiry);
    await nonpaying.handler.applySubscriptionToOrg(nonpaying.candidate, subscription());
    expect(nonpaying.row.freeExpiresAt).toEqual(expected); expect(nonpaying.row.plan).toBe(OrgPlan.FREE);
    const dunning = fixture(expiry);
    await dunning.service.downgradeToFreeForDunning(dunning.candidate);
    expect(dunning.row.freeExpiresAt).toEqual(expected); expect(dunning.row.plan).toBe(OrgPlan.FREE);
    expect(dunning.row.stripeSubscriptionId).toBe(SUB); expect(dunning.row.contentPurgeAt).toBeNull();
  });

  it.each([
    { custom: false, expiry: EXPIRED, expected: EXPIRED },
    { custom: true, expiry: EXPIRED, expected: EXPIRED },
    { custom: false, expiry: STAFF, expected: STAFF },
    { custom: true, expiry: STAFF, expected: STAFF },
    { custom: false, expiry: null, expected: FALLBACK },
    { custom: true, expiry: null, expected: FALLBACK },
  ])('retains the original clock through a paid roundtrip: %j', async ({ custom, expiry, expected }) => {
    const f = fixture(expiry);
    await f.handler.applySubscriptionToOrg(f.candidate, subscription('active', custom));
    expect(f.row.plan).toBe(custom ? OrgPlan.CUSTOM : OrgPlan.STARTER); expect(f.row.freeExpiresAt).toEqual(expiry);
    expect(resolveFreeExpiresAt(f.row)).toBeNull(); expect(isFreeExpired(f.row, new Date('2026-11-05T00:00:00.000Z'))).toBe(false);
    await f.handler.applySubscriptionToOrg(f.row, subscription('unpaid', custom));
    expect(f.row.freeExpiresAt).toEqual(expected);
    expect(isFreeExpired(f.row, new Date('2026-11-05T00:00:00.000Z'))).toBe(expected.getTime() <= new Date('2026-11-05T00:00:00.000Z').getTime());
  });

  it('uses the fresh staff deadline after a stale legacy candidate was read and keeps provider I/O outside the transaction', async () => {
    const f = fixture(EXPIRED, { freeExpiresAt: STAFF });
    await f.handler.onCheckoutCompleted({ customer: CUSTOMER, subscription: SUB });
    expect(f.trace).toEqual(['provider', 'begin', 'org-lock', 'save', 'commit']);
    expect(f.row.freeExpiresAt).toEqual(STAFF); expect(f.row.plan).toBe(OrgPlan.STARTER); expect(f.outsideSave).not.toHaveBeenCalled();
    await f.handler.applySubscriptionToOrg(f.candidate, subscription()); expect(f.row.freeExpiresAt).toEqual(STAFF);
  });

  it('uses the fresh staff deadline in cancellation and dunning without saving the stale row', async () => {
    const cancellation = fixture(EXPIRED, { freeExpiresAt: STAFF });
    await cancellation.handler.onSubscriptionDeleted({ id: SUB, customer: CUSTOMER }); expect(cancellation.row.freeExpiresAt).toEqual(STAFF);
    const dunning = fixture(EXPIRED, { freeExpiresAt: STAFF });
    await dunning.service.downgradeToFreeForDunning(dunning.candidate); expect(dunning.row.freeExpiresAt).toEqual(STAFF);
  });

  it('exact cancellation replay has no new write and repeated nonpaying updates cannot renew the deadline', async () => {
    const f = fixture(null);
    await f.handler.onSubscriptionDeleted({ id: SUB, customer: CUSTOMER });
    await f.handler.onSubscriptionDeleted({ id: SUB, customer: CUSTOMER }); expect(f.save).toHaveBeenCalledTimes(1);
    expect(f.row.freeExpiresAt).toEqual(FALLBACK);
    await f.handler.applySubscriptionToOrg(f.row, subscription()); await f.handler.applySubscriptionToOrg(f.row, subscription());
    expect(f.row.freeExpiresAt).toEqual(FALLBACK);
  });

  it.each([
    { pastDueSince: null, dunningStage: 0 },
    { pastDueSince: new Date('2026-10-02T12:30:00.000Z') },
    { stripeSubscriptionId: 'sub_replacement' },
    { stripeCustomerId: 'cus_replacement' },
  ])('refuses a recovered, replaced, or newer dunning episode before any mutation: %j', async current => {
    const f = fixture(EXPIRED, current), before = f.row;
    await expect(f.service.downgradeToFreeForDunning(f.candidate)).rejects.toThrow(ConflictException);
    expect(f.save).not.toHaveBeenCalled(); expect(f.row).toEqual(before);
  });

  it('refuses a legacy customer move instead of writing the former customer response', async () => {
    const f = fixture(EXPIRED, { stripeCustomerId: 'cus_replacement' });
    await expect(f.handler.applySubscriptionToOrg(f.candidate, subscription())).rejects.toThrow(ConflictException);
    expect(f.save).not.toHaveBeenCalled();
  });

  it('requires a supplied transaction to be active', async () => {
    const f = fixture(EXPIRED), manager = { queryRunner: { isTransactionActive: false } };
    await expect(f.handler.applySubscriptionToOrg(f.candidate, subscription(), manager as unknown as EntityManager)).rejects.toThrow(InternalServerErrorException);
    expect(f.save).not.toHaveBeenCalled(); expect(f.transaction).not.toHaveBeenCalled();
  });

  it('does not report a successful downgrade when the transaction fails', async () => {
    const f = fixture(EXPIRED); f.setSaveFailure(); const before = f.row;
    await expect(f.service.downgradeToFreeForDunning(f.candidate)).rejects.toThrow('Failed to downgrade organization');
    expect(f.row).toEqual(before); expect(f.trace.at(-1)).toBe('rollback');
  });
});
