import 'reflect-metadata';
import { BadRequestException, InternalServerErrorException, Logger } from '@nestjs/common';
import { OrgPlan, BillingPlan } from '@vewport/shared-types';
import type { EntityManager } from 'typeorm';
import { BillingService } from '../billing.service';
import type { StripeService, SubscriptionSummary, WebhookEventResult } from '../stripe.service';
import { BillingEvent } from '../entities/billing-event.entity';
import { Organization } from '../../organizations/entities/organization.entity';

// ---------- Test doubles ----------

interface StubOrgStore {
  orgs: Map<string, Organization>;
}

function makeOrgRepo(store: StubOrgStore, events: ReturnType<typeof makeEventRepo>) {
  const repository = {
    findOne: jest.fn(async (args: { where: Record<string, unknown> }) => {
      if (typeof args.where.id === 'string') {
        const found = store.orgs.get(args.where.id) ?? null;
        return typeof args.where.stripeCustomerId === 'string' && found?.stripeCustomerId !== args.where.stripeCustomerId ? null : found;
      }
      if (typeof args.where.stripeCustomerId === 'string') {
        for (const org of store.orgs.values()) {
          if (org.stripeCustomerId === args.where.stripeCustomerId) return org;
        }
        return null;
      }
      return null;
    }),
    save: jest.fn(async (org: Organization) => {
      store.orgs.set(org.id, org);
      return org;
    }),
  };
  const manager = { queryRunner: { isTransactionActive: true }, getRepository: (entity: typeof Organization | typeof BillingEvent) => {
    if (entity === Organization) return repository;
    if (entity === BillingEvent) return events;
    throw new Error('Unexpected transactional repository');
  } };
  return { ...repository, manager: { transaction: jest.fn(async (work: (value: EntityManager) => Promise<unknown>) => work(manager as unknown as EntityManager)) } };
}

interface EventStore {
  events: Map<string, BillingEvent>;
}

function makeEventRepo(store: EventStore) {
  return {
    findOne: jest.fn(async (args: { where: { stripeEventId: string; id?: string } }) => {
      const row = store.events.get(args.where.stripeEventId) ?? null;
      return args.where.id !== undefined && row?.id !== args.where.id ? null : row;
    }),
    create: jest.fn((input: Partial<BillingEvent>) => ({ ...input } as BillingEvent)),
    save: jest.fn(async (row: BillingEvent) => {
      if (!row.id) {
        (row as BillingEvent).id = 'evt-row-' + row.stripeEventId;
      }
      if (!row.receivedAt) {
        (row as BillingEvent).receivedAt = new Date();
      }
      store.events.set(row.stripeEventId, row);
      return row;
    }),
  };
}

function makeStripeStub(): jest.Mocked<StripeService> & { __sub?: SubscriptionSummary } {
  const stub = {
    stubMode: true,
    createCustomer: jest.fn(async () => ({ id: 'cus_test_' + Math.random().toString(36).slice(2, 8) })),
    createCheckoutSession: jest.fn(async (customerId: string, priceId: string) => ({
      id: 'cs_test',
      url: 'https://stub.checkout/' + priceId,
      priceId,
      customerId,
    })),
    createPortalSession: jest.fn(async (customerId: string) => ({
      id: 'bps_test',
      url: 'https://stub.portal/' + customerId,
    })),
    retrieveSubscription: jest.fn(async (id: string): Promise<SubscriptionSummary> => ({
      id,
      status: 'active',
      currentPeriodEnd: Math.floor(Date.now() / 1000) + 86400,
      cancelAtPeriodEnd: false,
      priceId: 'price_starter_cfg',
      customerId: 'cus_test_default',
      items: [{ id: 'si_1', priceId: 'price_starter_cfg', quantity: 1 }],
    })),
    cancelSubscription: jest.fn(),
    updateSubscription: jest.fn(),
    createOrUpdateAddon: jest.fn(async (subId: string, priceId: string, qty: number) => ({
      id: subId,
      status: 'active',
      currentPeriodEnd: Math.floor(Date.now() / 1000) + 86400,
      cancelAtPeriodEnd: false,
      priceId: 'price_starter_cfg',
      customerId: 'cus_test_default',
      items: [
        { id: 'si_1', priceId: 'price_starter_cfg', quantity: 1 },
        { id: 'si_2', priceId, quantity: qty },
      ],
    })),
    listInvoices: jest.fn(async () => []),
    constructWebhookEvent: jest.fn<WebhookEventResult, [Buffer, string | undefined, string | undefined]>(),
  } as unknown as jest.Mocked<StripeService>;
  return stub;
}

function makeOrg(partial: Partial<Organization> = {}): Organization {
  return {
    id: 'org-1',
    name: 'Acme',
    slug: 'acme',
    branding: null,
    plan: OrgPlan.FREE,
    settings: {},
    limits: { maxScreens: 1, maxStorage: 500, maxDesigns: 5 },
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    stripePriceId: null,
    screenAddonQuantity: 0,
    seatAddonQuantity: 0,
    pastDueSince: null,
    dunningStage: 0,
    screenQuotaExceededSince: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    memberships: [],
    ...partial,
  } as Organization;
}

interface BuildDeps {
  starter?: string;
  professional?: string;
  enterprise?: string;
  /**
   * Annual SKUs. Pass `null` explicitly to simulate an unconfigured annual
   * price; `undefined` (or omitting the key) uses the default test value.
   */
  starterAnnual?: string | null;
  professionalAnnual?: string | null;
  /**
   * Pass `null` explicitly to simulate an unconfigured add-on. `undefined`
   * (or omitting the key) falls back to the default test value.
   */
  addon?: string | null;
}

interface LifecycleStub {
  buildContext: jest.Mock;
  send: jest.Mock;
}

function makeLifecycleStub(): LifecycleStub {
  return {
    buildContext: jest.fn(
      (user: { firstName?: string }, extras: Record<string, unknown> = {}) => ({
        firstName: user.firstName ?? 'there',
        appUrl: 'http://localhost:3000',
        manageUrl: 'http://localhost:3000/settings#alerts',
        unsubscribeUrl: 'http://localhost:3000/unsub',
        ...extras,
      }),
    ),
    send: jest.fn(async () => true),
  };
}

function buildService(orgs: Organization[], deps: BuildDeps = {}) {
  const orgStore: StubOrgStore = { orgs: new Map(orgs.map((o) => [o.id, o])) };
  const eventStore: EventStore = { events: new Map() };
  const eventRepo = makeEventRepo(eventStore);
  const orgRepo = makeOrgRepo(orgStore, eventRepo);
  const stripe = makeStripeStub();

  const resolveAddon = (): string | undefined => {
    if (deps.addon === null) return undefined;
    return deps.addon ?? 'price_screen_addon_cfg';
  };
  const resolveAnnual = (
    value: string | null | undefined,
    fallback: string,
  ): string | undefined => {
    if (value === null) return undefined;
    return value ?? fallback;
  };

  const config = {
    get: (key: string) => {
      switch (key) {
        case 'APP_URL':
          return 'http://localhost:3000';
        case 'BILLING_PRICE_STARTER':
          return deps.starter ?? 'price_starter_cfg';
        case 'BILLING_PRICE_PROFESSIONAL':
          return deps.professional ?? 'price_pro_cfg';
        case 'BILLING_PRICE_ENTERPRISE':
          return deps.enterprise ?? 'price_ent_cfg';
        case 'BILLING_PRICE_STARTER_ANNUAL':
          return resolveAnnual(deps.starterAnnual, 'price_starter_annual_cfg');
        case 'BILLING_PRICE_PROFESSIONAL_ANNUAL':
          return resolveAnnual(deps.professionalAnnual, 'price_pro_annual_cfg');
        case 'BILLING_PRICE_SCREEN_ADDON':
          return resolveAddon();
        case 'BILLING_PRICE_CUSTOM_SCREEN':
          return 'price_custom_screen_cfg';
        case 'BILLING_DUNNING_GRACE_DAYS':
          return 14;
        default:
          return undefined;
      }
    },
  };

  const organizations = {
    findById: jest.fn(async (id: string) => orgStore.orgs.get(id) ?? null),
  };
  const users = {
    findById: jest.fn(async (id: string) => ({ id, email: 'user@example.com' })),
  };
  // Active OWNER memberships for dunning notices (one owner per org).
  const memberRepo = {
    find: jest.fn(async () => [
      {
        user: {
          id: 'owner-1',
          email: 'owner@example.com',
          firstName: 'Olive',
        },
      },
    ]),
  };
  const lifecycle = makeLifecycleStub();

  const svc = new BillingService(
    orgRepo as never,
    eventRepo as never,
    stripe as never,
    config as never,
    organizations as never,
    users as never,
    memberRepo as never,
    lifecycle as never,
  );

  return { svc, stripe, orgStore, eventStore, orgRepo, eventRepo, memberRepo, lifecycle };
}

// ---------- Tests ----------

describe('BillingService', () => {
  it('1) startCheckout creates Stripe customer on first call', async () => {
    const org = makeOrg();
    const { svc, stripe, orgStore } = buildService([org]);

    const result = await svc.startCheckout(
      org.id,
      'user-1',
      { plan: BillingPlan.STARTER },
      undefined,
      undefined,
    );

    expect(stripe.createCustomer).toHaveBeenCalledTimes(1);
    expect(result.url).toMatch(/^https:\/\/stub\.checkout\//);
    const after = orgStore.orgs.get(org.id);
    expect(after?.stripeCustomerId).toBeTruthy();
  });

  it('2) startCheckout reuses existing stripe_customer_id and resolves the price server-side', async () => {
    const org = makeOrg({ stripeCustomerId: 'cus_existing' });
    const { svc, stripe } = buildService([org]);

    const result = await svc.startCheckout(
      org.id,
      'user-1',
      { plan: BillingPlan.STARTER },
      undefined,
      undefined,
    );

    expect(stripe.createCustomer).not.toHaveBeenCalled();
    // The client passed a plan enum; the service resolved the configured
    // STARTER price id from envPrices and never trusted a client price id.
    expect(stripe.createCheckoutSession).toHaveBeenCalledWith(
      'cus_existing',
      'price_starter_cfg',
      'subscription',
      expect.any(String),
      expect.any(String),
    );
    expect(result.url).toBeTruthy();
  });

  it('2a) startCheckout rejects the FREE plan (no checkout price)', async () => {
    const org = makeOrg({ stripeCustomerId: 'cus_existing' });
    const { svc, stripe } = buildService([org]);

    await expect(
      svc.startCheckout(org.id, 'user-1', { plan: BillingPlan.FREE }, undefined, undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
    // Never reached Stripe.
    expect(stripe.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('2b) startCheckout rejects a plan with no configured price', async () => {
    const org = makeOrg({ stripeCustomerId: 'cus_existing' });
    // ENTERPRISE price intentionally absent from this env.
    const { svc, stripe } = buildService([org], { enterprise: '' });

    await expect(
      svc.startCheckout(
        org.id,
        'user-1',
        { plan: BillingPlan.ENTERPRISE },
        undefined,
        undefined,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(stripe.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('2c) startCheckout accepts a legacy priceId only if it is allow-listed', async () => {
    const org = makeOrg({ stripeCustomerId: 'cus_existing' });
    const { svc, stripe } = buildService([org]);

    const result = await svc.startCheckout(
      org.id,
      'user-1',
      { priceId: 'price_pro_cfg' },
      undefined,
      undefined,
    );

    expect(stripe.createCheckoutSession).toHaveBeenCalledWith(
      'cus_existing',
      'price_pro_cfg',
      'subscription',
      expect.any(String),
      expect.any(String),
    );
    expect(result.url).toBeTruthy();
  });

  it('2d) startCheckout rejects a non-allow-listed priceId (e.g. the add-on or a tampered id)', async () => {
    const org = makeOrg({ stripeCustomerId: 'cus_existing' });
    const { svc, stripe } = buildService([org]);

    await expect(
      svc.startCheckout(
        org.id,
        'user-1',
        { priceId: 'price_screen_addon_cfg' },
        undefined,
        undefined,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.startCheckout(
        org.id,
        'user-1',
        { priceId: 'price_tampered_cheap' },
        undefined,
        undefined,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(stripe.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('3) handleWebhook dedups via billing_events.stripe_event_id', async () => {
    const org = makeOrg({ stripeCustomerId: 'cus_A' });
    const { svc, stripe, eventStore } = buildService([org]);

    stripe.constructWebhookEvent.mockReturnValue({
      id: 'evt_dup',
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_x', customer: 'cus_A' } },
    });

    // Seed a processed row.
    eventStore.events.set('evt_dup', {
      id: 'existing',
      stripeEventId: 'evt_dup',
      type: 'customer.subscription.updated',
      payload: {},
      processedAt: new Date(),
      receivedAt: new Date(),
    } as BillingEvent);

    const result = await svc.handleWebhook(Buffer.from('{}'), undefined, 'customer.subscription.updated');
    expect(result.dedup).toBe(true);
    expect(result.processed).toBe(false);
  });

  it('4) handleWebhook processes checkout.session.completed → sets subscription on org', async () => {
    const org = makeOrg({ stripeCustomerId: 'cus_A' });
    const { svc, stripe, orgStore } = buildService([org]);

    stripe.constructWebhookEvent.mockReturnValue({
      id: 'evt_checkout_1',
      type: 'checkout.session.completed',
      data: { object: { customer: 'cus_A', subscription: 'sub_new' } },
    });
    stripe.retrieveSubscription.mockResolvedValue({
      id: 'sub_new',
      status: 'active',
      currentPeriodEnd: Math.floor(Date.now() / 1000) + 86400,
      cancelAtPeriodEnd: false,
      priceId: 'price_starter_cfg',
      customerId: 'cus_A',
      items: [{ id: 'si_1', priceId: 'price_starter_cfg', quantity: 1 }],
    });

    await svc.handleWebhook(Buffer.from('{}'), undefined, 'checkout.session.completed');

    const after = orgStore.orgs.get(org.id);
    expect(after?.stripeSubscriptionId).toBe('sub_new');
    expect(after?.stripePriceId).toBe('price_starter_cfg');
    expect(after?.plan).toBe(OrgPlan.STARTER);
  });

  it('5) handleWebhook processes customer.subscription.updated → updates plan', async () => {
    const org = makeOrg({
      stripeCustomerId: 'cus_A',
      stripeSubscriptionId: 'sub_existing',
      plan: OrgPlan.STARTER,
    });
    const { svc, stripe, orgStore } = buildService([org]);

    stripe.constructWebhookEvent.mockReturnValue({
      id: 'evt_upd',
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_existing', customer: 'cus_A' } },
    });
    stripe.retrieveSubscription.mockResolvedValue({
      id: 'sub_existing',
      status: 'active',
      currentPeriodEnd: Math.floor(Date.now() / 1000) + 86400,
      cancelAtPeriodEnd: false,
      priceId: 'price_pro_cfg',
      customerId: 'cus_A',
      items: [{ id: 'si_1', priceId: 'price_pro_cfg', quantity: 1 }],
    });

    await svc.handleWebhook(Buffer.from('{}'), undefined, 'customer.subscription.updated');

    const after = orgStore.orgs.get(org.id);
    expect(after?.plan).toBe(OrgPlan.PROFESSIONAL);
    expect(after?.stripePriceId).toBe('price_pro_cfg');
  });

  it('5a) subscription.updated with past_due status → KEEPS paid limits and opens dunning grace', async () => {
    const org = makeOrg({
      stripeCustomerId: 'cus_A',
      stripeSubscriptionId: 'sub_existing',
      stripePriceId: 'price_pro_cfg',
      plan: OrgPlan.PROFESSIONAL,
      screenAddonQuantity: 4,
    });
    const { svc, stripe, orgStore } = buildService([org]);

    stripe.constructWebhookEvent.mockReturnValue({
      id: 'evt_pastdue',
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_existing', customer: 'cus_A' } },
    });
    stripe.retrieveSubscription.mockResolvedValue({
      id: 'sub_existing',
      status: 'past_due',
      currentPeriodEnd: Math.floor(Date.now() / 1000) + 86400,
      cancelAtPeriodEnd: false,
      priceId: 'price_pro_cfg',
      customerId: 'cus_A',
      items: [{ id: 'si_1', priceId: 'price_pro_cfg', quantity: 1 }],
    });

    await svc.handleWebhook(Buffer.from('{}'), undefined, 'customer.subscription.updated');

    const after = orgStore.orgs.get(org.id);
    // past_due is Stripe's still-retrying state — the org keeps its paid
    // plan/limits for the dunning grace window instead of an instant FREE.
    expect(after?.plan).toBe(OrgPlan.PROFESSIONAL);
    expect(after?.screenAddonQuantity).toBe(4);
    expect(after?.pastDueSince).toBeInstanceOf(Date);
    // The sub / price ids are retained so a recovered payment re-applies
    // the paid plan on the next subscription.updated event.
    expect(after?.stripeSubscriptionId).toBe('sub_existing');
    expect(after?.stripePriceId).toBe('price_pro_cfg');
  });

  it('5a-bis) past_due does not re-stamp an already-open dunning episode', async () => {
    const opened = new Date('2026-06-01T00:00:00.000Z');
    const org = makeOrg({
      stripeCustomerId: 'cus_A',
      stripeSubscriptionId: 'sub_existing',
      stripePriceId: 'price_pro_cfg',
      plan: OrgPlan.PROFESSIONAL,
      pastDueSince: opened,
      dunningStage: 2,
    });
    const { svc, stripe, orgStore } = buildService([org]);

    stripe.constructWebhookEvent.mockReturnValue({
      id: 'evt_pastdue_2',
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_existing', customer: 'cus_A' } },
    });
    stripe.retrieveSubscription.mockResolvedValue({
      id: 'sub_existing',
      status: 'past_due',
      currentPeriodEnd: Math.floor(Date.now() / 1000) + 86400,
      cancelAtPeriodEnd: false,
      priceId: 'price_pro_cfg',
      customerId: 'cus_A',
      items: [{ id: 'si_1', priceId: 'price_pro_cfg', quantity: 1 }],
    });

    await svc.handleWebhook(Buffer.from('{}'), undefined, 'customer.subscription.updated');

    const after = orgStore.orgs.get(org.id);
    expect(after?.pastDueSince?.getTime()).toBe(opened.getTime());
    expect(after?.dunningStage).toBe(2);
    expect(after?.plan).toBe(OrgPlan.PROFESSIONAL);
  });

  it('5b) subscription.updated with unpaid status → downgrades org to FREE', async () => {
    const org = makeOrg({
      stripeCustomerId: 'cus_A',
      stripeSubscriptionId: 'sub_existing',
      stripePriceId: 'price_pro_cfg',
      plan: OrgPlan.PROFESSIONAL,
    });
    const { svc, stripe, orgStore } = buildService([org]);

    stripe.constructWebhookEvent.mockReturnValue({
      id: 'evt_unpaid',
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_existing', customer: 'cus_A' } },
    });
    stripe.retrieveSubscription.mockResolvedValue({
      id: 'sub_existing',
      status: 'unpaid',
      currentPeriodEnd: Math.floor(Date.now() / 1000) + 86400,
      cancelAtPeriodEnd: false,
      priceId: 'price_pro_cfg',
      customerId: 'cus_A',
      items: [{ id: 'si_1', priceId: 'price_pro_cfg', quantity: 1 }],
    });

    await svc.handleWebhook(Buffer.from('{}'), undefined, 'customer.subscription.updated');

    expect(orgStore.orgs.get(org.id)?.plan).toBe(OrgPlan.FREE);
  });

  it('5c) subscription.updated with trialing status → keeps paid plan', async () => {
    const org = makeOrg({
      stripeCustomerId: 'cus_A',
      stripeSubscriptionId: 'sub_existing',
      plan: OrgPlan.STARTER,
    });
    const { svc, stripe, orgStore } = buildService([org]);

    stripe.constructWebhookEvent.mockReturnValue({
      id: 'evt_trial',
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_existing', customer: 'cus_A' } },
    });
    stripe.retrieveSubscription.mockResolvedValue({
      id: 'sub_existing',
      status: 'trialing',
      currentPeriodEnd: Math.floor(Date.now() / 1000) + 86400,
      cancelAtPeriodEnd: false,
      priceId: 'price_pro_cfg',
      customerId: 'cus_A',
      items: [{ id: 'si_1', priceId: 'price_pro_cfg', quantity: 1 }],
    });

    await svc.handleWebhook(Buffer.from('{}'), undefined, 'customer.subscription.updated');

    expect(orgStore.orgs.get(org.id)?.plan).toBe(OrgPlan.PROFESSIONAL);
  });

  it('5d) CUSTOM subscription with a legacy seat line item syncs screens, WARNs, never throws', async () => {
    const org = makeOrg({
      stripeCustomerId: 'cus_A',
      stripeSubscriptionId: 'sub_existing',
      plan: OrgPlan.STARTER,
    });
    const { svc, stripe, orgStore } = buildService([org]);
    const warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    stripe.constructWebhookEvent.mockReturnValue({
      id: 'evt_custom_legacy_seat',
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_existing', customer: 'cus_A' } },
    });
    // A pre-ADR-174 Custom subscription: the screen-unit line plus a legacy
    // per-seat line item that no longer maps to any configured price. The
    // webhook must sync the screen quantity, WARN about the legacy line, and
    // never throw (refusing the event would desync the org).
    stripe.retrieveSubscription.mockResolvedValue({
      id: 'sub_existing',
      status: 'active',
      currentPeriodEnd: Math.floor(Date.now() / 1000) + 86400,
      cancelAtPeriodEnd: false,
      priceId: 'price_custom_screen_cfg',
      customerId: 'cus_A',
      items: [
        { id: 'si_screen', priceId: 'price_custom_screen_cfg', quantity: 7 },
        { id: 'si_seat', priceId: 'price_custom_seat_legacy', quantity: 4 },
      ],
    });

    await svc.handleWebhook(Buffer.from('{}'), undefined, 'customer.subscription.updated');

    const after = orgStore.orgs.get(org.id);
    expect(after?.plan).toBe(OrgPlan.CUSTOM);
    expect(after?.screenAddonQuantity).toBe(7);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('seats were removed (ADR-174)'),
    );
    warnSpy.mockRestore();
  });

  it('6) handleWebhook processes customer.subscription.deleted → downgrades to FREE', async () => {
    const org = makeOrg({
      stripeCustomerId: 'cus_A',
      stripeSubscriptionId: 'sub_existing',
      stripePriceId: 'price_pro_cfg',
      plan: OrgPlan.PROFESSIONAL,
      screenAddonQuantity: 3,
    });
    const { svc, stripe, orgStore } = buildService([org]);

    stripe.constructWebhookEvent.mockReturnValue({
      id: 'evt_del',
      type: 'customer.subscription.deleted',
      data: { object: { id: 'sub_existing', customer: 'cus_A' } },
    });

    await svc.handleWebhook(Buffer.from('{}'), undefined, 'customer.subscription.deleted');

    const after = orgStore.orgs.get(org.id);
    expect(after?.plan).toBe(OrgPlan.FREE);
    expect(after?.stripeSubscriptionId).toBeNull();
    expect(after?.stripePriceId).toBeNull();
    expect(after?.screenAddonQuantity).toBe(0);
  });

  it('7) handleWebhook rejects invalid signature', async () => {
    const org = makeOrg({ stripeCustomerId: 'cus_A' });
    const { svc, stripe } = buildService([org]);

    stripe.constructWebhookEvent.mockImplementation(() => {
      throw new BadRequestException('Invalid Stripe signature');
    });

    await expect(
      svc.handleWebhook(Buffer.from('{}'), 'bad-signature', undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('8) purchaseAddon updates screen_addon_quantity', async () => {
    const org = makeOrg({
      stripeCustomerId: 'cus_A',
      stripeSubscriptionId: 'sub_existing',
      plan: OrgPlan.STARTER,
      screenAddonQuantity: 0,
    });
    const { svc, stripe, orgStore } = buildService([org]);

    stripe.retrieveSubscription.mockResolvedValue({
      id: 'sub_existing',
      status: 'active',
      currentPeriodEnd: Math.floor(Date.now() / 1000) + 86400,
      cancelAtPeriodEnd: false,
      priceId: 'price_starter_cfg',
      customerId: 'cus_A',
      items: [{ id: 'si_1', priceId: 'price_starter_cfg', quantity: 1 }],
    });

    const result = await svc.purchaseAddon(org.id, 'screens', 5);

    expect(stripe.createOrUpdateAddon).toHaveBeenCalledWith(
      'sub_existing',
      'price_screen_addon_cfg',
      5,
    );
    const after = orgStore.orgs.get(org.id);
    expect(after?.screenAddonQuantity).toBe(5);
    expect(result.plan).toBe(BillingPlan.STARTER);
    expect(result.screenAddonQuantity).toBe(5);
  });

  it('8a) purchaseAddon persists the Stripe-CONFIRMED quantity, not the requested one', async () => {
    const org = makeOrg({
      stripeCustomerId: 'cus_A',
      stripeSubscriptionId: 'sub_existing',
      plan: OrgPlan.STARTER,
      screenAddonQuantity: 0,
    });
    const { svc, stripe, orgStore } = buildService([org]);

    // Stripe confirms only 3 even though 5 were requested (e.g. plan cap).
    stripe.createOrUpdateAddon.mockResolvedValueOnce({
      id: 'sub_existing',
      status: 'active',
      currentPeriodEnd: Math.floor(Date.now() / 1000) + 86400,
      cancelAtPeriodEnd: false,
      priceId: 'price_starter_cfg',
      customerId: 'cus_A',
      items: [
        { id: 'si_1', priceId: 'price_starter_cfg', quantity: 1 },
        { id: 'si_2', priceId: 'price_screen_addon_cfg', quantity: 3 },
      ],
    });
    stripe.retrieveSubscription.mockResolvedValue({
      id: 'sub_existing',
      status: 'active',
      currentPeriodEnd: Math.floor(Date.now() / 1000) + 86400,
      cancelAtPeriodEnd: false,
      priceId: 'price_starter_cfg',
      customerId: 'cus_A',
      items: [
        { id: 'si_1', priceId: 'price_starter_cfg', quantity: 1 },
        { id: 'si_2', priceId: 'price_screen_addon_cfg', quantity: 3 },
      ],
    });

    await svc.purchaseAddon(org.id, 'screens', 5);

    // Persisted the confirmed 3, not the requested 5.
    expect(orgStore.orgs.get(org.id)?.screenAddonQuantity).toBe(3);
  });

  it('8b) purchaseAddon persists 0 when Stripe removed the add-on line item', async () => {
    const org = makeOrg({
      stripeCustomerId: 'cus_A',
      stripeSubscriptionId: 'sub_existing',
      plan: OrgPlan.STARTER,
      screenAddonQuantity: 4,
    });
    const { svc, stripe, orgStore } = buildService([org]);

    // Quantity 0 → Stripe deletes the item, so no add-on item comes back.
    stripe.createOrUpdateAddon.mockResolvedValueOnce({
      id: 'sub_existing',
      status: 'active',
      currentPeriodEnd: Math.floor(Date.now() / 1000) + 86400,
      cancelAtPeriodEnd: false,
      priceId: 'price_starter_cfg',
      customerId: 'cus_A',
      items: [{ id: 'si_1', priceId: 'price_starter_cfg', quantity: 1 }],
    });
    stripe.retrieveSubscription.mockResolvedValue({
      id: 'sub_existing',
      status: 'active',
      currentPeriodEnd: Math.floor(Date.now() / 1000) + 86400,
      cancelAtPeriodEnd: false,
      priceId: 'price_starter_cfg',
      customerId: 'cus_A',
      items: [{ id: 'si_1', priceId: 'price_starter_cfg', quantity: 1 }],
    });

    await svc.purchaseAddon(org.id, 'screens', 0);

    expect(orgStore.orgs.get(org.id)?.screenAddonQuantity).toBe(0);
  });

  it('9) active subscription on an UNMAPPED price does NOT downgrade a paying org', async () => {
    const org = makeOrg({
      stripeCustomerId: 'cus_A',
      stripeSubscriptionId: 'sub_existing',
      stripePriceId: 'price_pro_cfg',
      plan: OrgPlan.PROFESSIONAL,
      screenAddonQuantity: 2,
    });
    const { svc, stripe, orgStore } = buildService([org]);

    stripe.constructWebhookEvent.mockReturnValue({
      id: 'evt_unmapped',
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_existing', customer: 'cus_A' } },
    });
    // Active sub, but on a price not present in envPrices (typo/misconfig).
    stripe.retrieveSubscription.mockResolvedValue({
      id: 'sub_existing',
      status: 'active',
      currentPeriodEnd: Math.floor(Date.now() / 1000) + 86400,
      cancelAtPeriodEnd: false,
      priceId: 'price_NOT_CONFIGURED',
      customerId: 'cus_A',
      items: [{ id: 'si_1', priceId: 'price_NOT_CONFIGURED', quantity: 1 }],
    });

    await svc.handleWebhook(Buffer.from('{}'), undefined, 'customer.subscription.updated');

    const after = orgStore.orgs.get(org.id);
    // Plan/add-on are KEPT — we refuse to strip a paying org's capacity on
    // a server misconfiguration.
    expect(after?.plan).toBe(OrgPlan.PROFESSIONAL);
    expect(after?.screenAddonQuantity).toBe(2);
    // The refreshed sub/price ids are persisted.
    expect(after?.stripePriceId).toBe('price_NOT_CONFIGURED');
  });

  it('10) getSubscription degrades to persisted columns when Stripe is down', async () => {
    const org = makeOrg({
      stripeCustomerId: 'cus_A',
      stripeSubscriptionId: 'sub_existing',
      stripePriceId: 'price_pro_cfg',
      plan: OrgPlan.PROFESSIONAL,
      screenAddonQuantity: 3,
    });
    const { svc, stripe } = buildService([org]);

    stripe.retrieveSubscription.mockRejectedValueOnce(
      new InternalServerErrorException('Stripe is down'),
    );

    const sub = await svc.getSubscription(org.id);

    expect(sub.plan).toBe(BillingPlan.PROFESSIONAL);
    expect(sub.status).toBeNull();
    expect(sub.currentPeriodEnd).toBeNull();
    expect(sub.priceId).toBe('price_pro_cfg');
    expect(sub.screenAddonQuantity).toBe(3);
  });

  it('10a) getInvoices returns [] when Stripe listInvoices fails', async () => {
    const org = makeOrg({ stripeCustomerId: 'cus_A' });
    const { svc, stripe } = buildService([org]);

    (stripe.listInvoices as jest.Mock).mockRejectedValueOnce(
      new InternalServerErrorException('Stripe is down'),
    );

    await expect(svc.getInvoices(org.id)).resolves.toEqual([]);
  });

  it('purchaseAddon throws when no active subscription', async () => {
    const org = makeOrg({ stripeCustomerId: 'cus_A' });
    const { svc } = buildService([org]);
    await expect(svc.purchaseAddon(org.id, 'screens', 2)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('purchaseAddon throws when BILLING_PRICE_SCREEN_ADDON not configured', async () => {
    const org = makeOrg({
      stripeCustomerId: 'cus_A',
      stripeSubscriptionId: 'sub_existing',
    });
    const { svc } = buildService([org], { addon: null });
    await expect(svc.purchaseAddon(org.id, 'screens', 2)).rejects.toBeInstanceOf(
      InternalServerErrorException,
    );
  });

  // ---- Dunning grace (Workstream D) ----

  it('11) invoice.payment_failed stamps pastDueSince + stage 1 and emails owners', async () => {
    const org = makeOrg({
      stripeCustomerId: 'cus_A',
      stripeSubscriptionId: 'sub_existing',
      plan: OrgPlan.PROFESSIONAL,
    });
    const { svc, stripe, orgStore, lifecycle } = buildService([org]);

    stripe.constructWebhookEvent.mockReturnValue({
      id: 'evt_inv_failed',
      type: 'invoice.payment_failed',
      data: { object: { id: 'in_1', customer: 'cus_A', subscription: 'sub_existing' } },
    });

    await svc.handleWebhook(Buffer.from('{}'), undefined, 'invoice.payment_failed');

    const after = orgStore.orgs.get(org.id);
    expect(after?.pastDueSince).toBeInstanceOf(Date);
    expect(after?.dunningStage).toBe(1);
    // Paid plan untouched — only the grace clock opened.
    expect(after?.plan).toBe(OrgPlan.PROFESSIONAL);
    // Stage-1 notice went to the owner via the transactional lifecycle path,
    // keyed per-episode so a later episode re-fires.
    expect(lifecycle.send).toHaveBeenCalledTimes(1);
    const [, campaign] = lifecycle.send.mock.calls[0] as [
      unknown,
      { key: string; transactional: boolean },
    ];
    expect(campaign.transactional).toBe(true);
    expect(campaign.key).toBe('dunning_failed_' + after?.pastDueSince?.getTime());
  });

  it('11a) a second payment_failed in the same episode keeps the original pastDueSince', async () => {
    const opened = new Date('2026-06-01T00:00:00.000Z');
    const org = makeOrg({
      stripeCustomerId: 'cus_A',
      stripeSubscriptionId: 'sub_existing',
      plan: OrgPlan.STARTER,
      pastDueSince: opened,
      dunningStage: 2,
    });
    const { svc, stripe, orgStore } = buildService([org]);

    stripe.constructWebhookEvent.mockReturnValue({
      id: 'evt_inv_failed_again',
      type: 'invoice.payment_failed',
      data: { object: { id: 'in_2', customer: 'cus_A', subscription: 'sub_existing' } },
    });

    await svc.handleWebhook(Buffer.from('{}'), undefined, 'invoice.payment_failed');

    const after = orgStore.orgs.get(org.id);
    expect(after?.pastDueSince?.getTime()).toBe(opened.getTime());
    // Stage never moves BACKWARD (max(1, current)).
    expect(after?.dunningStage).toBe(2);
  });

  it('12) invoice.paid clears the dunning grace state', async () => {
    const org = makeOrg({
      stripeCustomerId: 'cus_A',
      stripeSubscriptionId: 'sub_existing',
      plan: OrgPlan.PROFESSIONAL,
      pastDueSince: new Date('2026-06-01T00:00:00.000Z'),
      dunningStage: 3,
    });
    const { svc, stripe, orgStore } = buildService([org]);

    stripe.constructWebhookEvent.mockReturnValue({
      id: 'evt_inv_paid',
      type: 'invoice.paid',
      data: { object: { id: 'in_3', customer: 'cus_A', subscription: 'sub_existing' } },
    });

    await svc.handleWebhook(Buffer.from('{}'), undefined, 'invoice.paid');

    const after = orgStore.orgs.get(org.id);
    expect(after?.pastDueSince).toBeNull();
    expect(after?.dunningStage).toBe(0);
    expect(after?.plan).toBe(OrgPlan.PROFESSIONAL);
  });

  it('12a) subscription back to active clears the dunning grace state', async () => {
    const org = makeOrg({
      stripeCustomerId: 'cus_A',
      stripeSubscriptionId: 'sub_existing',
      plan: OrgPlan.PROFESSIONAL,
      pastDueSince: new Date('2026-06-01T00:00:00.000Z'),
      dunningStage: 2,
    });
    const { svc, stripe, orgStore } = buildService([org]);

    stripe.constructWebhookEvent.mockReturnValue({
      id: 'evt_recovered',
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_existing', customer: 'cus_A' } },
    });
    stripe.retrieveSubscription.mockResolvedValue({
      id: 'sub_existing',
      status: 'active',
      currentPeriodEnd: Math.floor(Date.now() / 1000) + 86400,
      cancelAtPeriodEnd: false,
      priceId: 'price_pro_cfg',
      customerId: 'cus_A',
      items: [{ id: 'si_1', priceId: 'price_pro_cfg', quantity: 1 }],
    });

    await svc.handleWebhook(Buffer.from('{}'), undefined, 'customer.subscription.updated');

    const after = orgStore.orgs.get(org.id);
    expect(after?.pastDueSince).toBeNull();
    expect(after?.dunningStage).toBe(0);
    expect(after?.plan).toBe(OrgPlan.PROFESSIONAL);
  });

  it('12b) unpaid (post-grace Stripe state) still downgrades instantly AND clears grace', async () => {
    const org = makeOrg({
      stripeCustomerId: 'cus_A',
      stripeSubscriptionId: 'sub_existing',
      plan: OrgPlan.PROFESSIONAL,
      pastDueSince: new Date('2026-06-01T00:00:00.000Z'),
      dunningStage: 3,
    });
    const { svc, stripe, orgStore } = buildService([org]);

    stripe.constructWebhookEvent.mockReturnValue({
      id: 'evt_unpaid_grace',
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_existing', customer: 'cus_A' } },
    });
    stripe.retrieveSubscription.mockResolvedValue({
      id: 'sub_existing',
      status: 'unpaid',
      currentPeriodEnd: Math.floor(Date.now() / 1000) + 86400,
      cancelAtPeriodEnd: false,
      priceId: 'price_pro_cfg',
      customerId: 'cus_A',
      items: [{ id: 'si_1', priceId: 'price_pro_cfg', quantity: 1 }],
    });

    await svc.handleWebhook(Buffer.from('{}'), undefined, 'customer.subscription.updated');

    const after = orgStore.orgs.get(org.id);
    expect(after?.plan).toBe(OrgPlan.FREE);
    expect(after?.pastDueSince).toBeNull();
    expect(after?.dunningStage).toBe(0);
  });

  it('13) downgradeToFreeForDunning keeps Stripe ids and starts NO purge countdown', async () => {
    const org = makeOrg({
      stripeCustomerId: 'cus_A',
      stripeSubscriptionId: 'sub_existing',
      stripePriceId: 'price_pro_cfg',
      plan: OrgPlan.PROFESSIONAL,
      screenAddonQuantity: 2,
      pastDueSince: new Date('2026-05-20T00:00:00.000Z'),
      dunningStage: 3,
      contentPurgeAt: null,
      contentPurgedAt: null,
    } as Partial<Organization>);
    const { svc, orgStore } = buildService([org]);

    await svc.downgradeToFreeForDunning(org);

    const after = orgStore.orgs.get(org.id);
    expect(after?.plan).toBe(OrgPlan.FREE);
    expect(after?.screenAddonQuantity).toBe(0);
    // Stripe ids retained — a late payment re-activates via webhook.
    expect(after?.stripeSubscriptionId).toBe('sub_existing');
    expect(after?.stripePriceId).toBe('price_pro_cfg');
    // No content-purge countdown: that belongs to real subscription deletion.
    expect(after?.contentPurgeAt).toBeNull();
    expect(after?.pastDueSince).toBeNull();
    expect(after?.dunningStage).toBe(0);
  });

  it('14) getSubscription surfaces pastDueSince + graceDeadline (degraded path)', async () => {
    const opened = new Date('2026-06-01T00:00:00.000Z');
    const org = makeOrg({
      plan: OrgPlan.PROFESSIONAL,
      pastDueSince: opened,
      dunningStage: 1,
    });
    const { svc } = buildService([org]);

    const sub = await svc.getSubscription(org.id);

    expect(sub.pastDueSince).toBe(opened.toISOString());
    // graceDeadline = pastDueSince + 14 days (the test config value).
    expect(sub.graceDeadline).toBe(
      new Date(opened.getTime() + 14 * 24 * 60 * 60 * 1000).toISOString(),
    );
  });

  // ---- Annual prices (Workstream D) ----

  it('15) plan + interval=year resolves the configured annual price', async () => {
    const org = makeOrg({ stripeCustomerId: 'cus_existing' });
    const { svc, stripe } = buildService([org]);

    await svc.startCheckout(
      org.id,
      'user-1',
      { plan: BillingPlan.STARTER, interval: 'year' },
      undefined,
      undefined,
    );

    expect(stripe.createCheckoutSession).toHaveBeenCalledWith(
      'cus_existing',
      'price_starter_annual_cfg',
      'subscription',
      expect.any(String),
      expect.any(String),
    );
  });

  it('15a) interval=year with no annual env configured → 400 not available', async () => {
    const org = makeOrg({ stripeCustomerId: 'cus_existing' });
    const { svc, stripe } = buildService([org], { starterAnnual: null });

    await expect(
      svc.startCheckout(
        org.id,
        'user-1',
        { plan: BillingPlan.STARTER, interval: 'year' },
        undefined,
        undefined,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(stripe.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('15b) interval=month (and omitted) keeps resolving the monthly price', async () => {
    const org = makeOrg({ stripeCustomerId: 'cus_existing' });
    const { svc, stripe } = buildService([org]);

    await svc.startCheckout(
      org.id,
      'user-1',
      { plan: BillingPlan.PROFESSIONAL, interval: 'month' },
      undefined,
      undefined,
    );

    expect(stripe.createCheckoutSession).toHaveBeenCalledWith(
      'cus_existing',
      'price_pro_cfg',
      'subscription',
      expect.any(String),
      expect.any(String),
    );
  });

  it('15c) a legacy priceId naming the annual SKU is allow-listed', async () => {
    const org = makeOrg({ stripeCustomerId: 'cus_existing' });
    const { svc, stripe } = buildService([org]);

    await svc.startCheckout(
      org.id,
      'user-1',
      { priceId: 'price_pro_annual_cfg' },
      undefined,
      undefined,
    );

    expect(stripe.createCheckoutSession).toHaveBeenCalledWith(
      'cus_existing',
      'price_pro_annual_cfg',
      'subscription',
      expect.any(String),
      expect.any(String),
    );
  });

  it('15d) a webhook on the annual price maps to the same plan as monthly', async () => {
    const org = makeOrg({
      stripeCustomerId: 'cus_A',
      stripeSubscriptionId: 'sub_annual',
      plan: OrgPlan.FREE,
    });
    const { svc, stripe, orgStore } = buildService([org]);

    stripe.constructWebhookEvent.mockReturnValue({
      id: 'evt_annual',
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_annual', customer: 'cus_A' } },
    });
    stripe.retrieveSubscription.mockResolvedValue({
      id: 'sub_annual',
      status: 'active',
      currentPeriodEnd: Math.floor(Date.now() / 1000) + 86400 * 365,
      cancelAtPeriodEnd: false,
      priceId: 'price_starter_annual_cfg',
      customerId: 'cus_A',
      items: [{ id: 'si_1', priceId: 'price_starter_annual_cfg', quantity: 1 }],
    });

    await svc.handleWebhook(Buffer.from('{}'), undefined, 'customer.subscription.updated');

    expect(orgStore.orgs.get(org.id)?.plan).toBe(OrgPlan.STARTER);
  });

  // ---- Custom checkout clamps (Workstream D) ----

  it('16) startCustomCheckout rejects a screen quantity over the self-serve cap', async () => {
    // ADR-174: the seat quantity (and its cap) no longer exists — the only
    // purchasable custom unit is screens.
    const org = makeOrg({ stripeCustomerId: 'cus_existing' });
    const { svc, stripe } = buildService([org]);

    await expect(
      svc.startCustomCheckout(org.id, 'user-1', 501, undefined, undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(stripe.createCheckoutSession).not.toHaveBeenCalled();
  });
});
