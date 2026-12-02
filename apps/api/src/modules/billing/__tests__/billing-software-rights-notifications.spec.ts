import 'reflect-metadata';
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

interface InvoiceHandlers {
  onInvoicePaymentFailed(object: Record<string, unknown>): Promise<void>;
  onInvoicePaymentActionRequired(object: Record<string, unknown>): Promise<void>;
}

function build(selfDeployed: boolean, active = false, omitProvider = false) {
  const org = { id: '06434163-130a-4438-83dd-851c6652ba76', name: 'Owned', plan: OrgPlan.STARTER,
    stripeCustomerId: 'cus_owned_notification', stripeSubscriptionId: 'sub_owned_notification',
    pastDueSince: null, dunningStage: 0 } as Organization;
  const save = jest.fn(async (row: Organization) => row);
  const findOne = jest.fn(async (options: FindOneOptions<Organization>) => {
    expect(options).toEqual(options.lock ? { where: { id: org.id, stripeCustomerId: org.stripeCustomerId }, lock: { mode: 'pessimistic_write' } }
      : { where: { stripeCustomerId: org.stripeCustomerId } }); return org;
  });
  const rights = { isSelfDeployed: jest.fn(() => selfDeployed), hasPurchasedVersion: jest.fn(() => active) };
  const config = { get: (key: string): unknown => key === 'APP_URL' ? 'https://owned.example.invalid' : key === 'BILLING_DUNNING_GRACE_DAYS' ? 14 : '' };
  const manager = { queryRunner: { isTransactionActive: true }, getRepository: (entity: typeof Organization) => { expect(entity).toBe(Organization); return { findOne, save }; } };
  const transaction = jest.fn(async (work: (value: EntityManager) => Promise<unknown>) => work(manager as unknown as EntityManager));
  const service = new BillingService({ findOne, save, manager: { transaction } } as unknown as Repository<Organization>, {} as Repository<BillingEvent>,
    {} as StripeService, config as unknown as ConfigService<EnvConfig, true>, {} as OrganizationsService,
    {} as UsersService, {} as Repository<Membership>, {} as LifecycleService,
    omitProvider ? undefined : rights as unknown as SoftwareRightsService);
  const notify = jest.spyOn(service, 'notifyOwners').mockResolvedValue(1);
  return { service, handlers: service as unknown as InvoiceHandlers, org, save, findOne, notify };
}

describe('Billing self-deployed notification boundary', () => {
  it.each([true, false])('keeps failed-payment metadata but suppresses legacy software-loss notice for explicit self-profile (active=%s)', async active => {
    const fixture = build(true, active);
    await fixture.handlers.onInvoicePaymentFailed({ customer: fixture.org.stripeCustomerId, subscription: fixture.org.stripeSubscriptionId });
    expect(fixture.org.pastDueSince).toBeInstanceOf(Date);
    expect(fixture.org.dunningStage).toBe(1);
    expect(fixture.org.plan).toBe(OrgPlan.STARTER);
    expect(fixture.org.stripeSubscriptionId).toBe('sub_owned_notification');
    expect(fixture.save).toHaveBeenCalledWith(fixture.org);
    expect(fixture.notify).not.toHaveBeenCalled();
  });

  it.each([true, false])('keeps action-required metadata but suppresses its legacy local-downgrade notice for explicit self-profile (active=%s)', async active => {
    const fixture = build(true, active);
    await fixture.handlers.onInvoicePaymentActionRequired({ customer: fixture.org.stripeCustomerId, subscription: fixture.org.stripeSubscriptionId });
    const originalDate = fixture.org.pastDueSince;
    expect(originalDate).toBeInstanceOf(Date);
    expect(fixture.org.dunningStage).toBe(0);
    await fixture.handlers.onInvoicePaymentActionRequired({ customer: fixture.org.stripeCustomerId, subscription: fixture.org.stripeSubscriptionId });
    expect(fixture.org.pastDueSince).toBe(originalDate);
    expect(fixture.save).toHaveBeenCalledTimes(1);
    expect(fixture.notify).not.toHaveBeenCalled();
  });

  it.each([false, true])('preserves both legacy invoice notifications and exact episode dates (provider omitted=%s)', async omitted => {
    const fixture = build(false, false, omitted);
    await fixture.handlers.onInvoicePaymentFailed({ customer: fixture.org.stripeCustomerId, subscription: fixture.org.stripeSubscriptionId });
    const originalDate = fixture.org.pastDueSince;
    await fixture.handlers.onInvoicePaymentActionRequired({ customer: fixture.org.stripeCustomerId, subscription: fixture.org.stripeSubscriptionId });
    expect(fixture.org.pastDueSince).toBe(originalDate);
    expect(fixture.notify).toHaveBeenCalledTimes(2);
    expect(fixture.notify.mock.calls[0][1]).toMatch(/^dunning_failed_\d+$/);
    expect(fixture.notify.mock.calls[1][1]).toMatch(/^dunning_action_\d+$/);
    expect(fixture.org.plan).toBe(OrgPlan.STARTER);
  });

  it('propagates metadata persistence failures before a notice or success is possible', async () => {
    const fixture = build(true);
    fixture.save.mockRejectedValueOnce(new Error('Owned database failure'));
    await expect(fixture.handlers.onInvoicePaymentFailed({ customer: fixture.org.stripeCustomerId, subscription: fixture.org.stripeSubscriptionId })).rejects.toThrow('Failed to persist dunning state');
    expect(fixture.notify).not.toHaveBeenCalled();
  });
});
