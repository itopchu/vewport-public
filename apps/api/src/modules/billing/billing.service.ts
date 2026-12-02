import {
  BadRequestException,
  ConflictException,
  forwardRef,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,

  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { QueryFailedError, Repository, type EntityManager } from 'typeorm';
import {
  BillingPlan,
  type BillingInvoice,
  type BillingSubscription,
  type BillingSubscriptionStatus,
  EmailPreferenceCategory,
  OrgPlan,
  OrgRole,
} from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { Membership } from '../organizations/entities/membership.entity';
import { Organization } from '../organizations/entities/organization.entity';
import {
  defaultLimitsFor,
  effectiveLimitsFor,
  isFreeExpired,
  resolveFreeExpiresAt,
  resolveOriginalFreeExpiresAt,
  OrganizationsService,
} from '../organizations/organizations.service';
import { getConfiguredRetentionDays } from '../organizations/organization-retention.service';
import { UsersService } from '../users/users.service';
import type { User } from '../users/entities/user.entity';
import { LifecycleService } from '../lifecycle/lifecycle.service';
import {
  dunningActionRequiredEmail,
  dunningPaymentFailedEmail,
  type EmailContext,
  type RenderedEmail,
} from '../lifecycle/email-templates';
import { BillingEvent } from './entities/billing-event.entity';
import { BillingNoticeService } from './billing-notice.service';
import {
  StripeService,
  type SubscriptionSummary,
  type WebhookEventResult,
  type DunningSubscriptionSnapshot,
  type CurrentSubscriptionSnapshot,
} from './stripe.service';
import { SoftwareRightsService } from '../../common/limits/software-rights.service';

export interface CheckoutResult {
  id: string;
  url: string;
  priceId: string;
}

/**
 * What the caller wants to check out onto. Exactly one form is used:
 *  - `plan`    — preferred; the server resolves the Stripe price id from
 *                its per-env allow-list, so the raw price never leaves the
 *                server.
 *  - `priceId` — legacy/back-compat; still validated against the same
 *                allow-list before any Stripe call.
 */
export interface CheckoutSelection {
  plan?: BillingPlan;
  priceId?: string;
  /**
   * Billing interval for the `plan` form. `'month'` (default) resolves the
   * monthly BILLING_PRICE_* env; `'year'` resolves the *_ANNUAL env and is a
   * 400 when no annual price is configured for that plan. Ignored for the
   * legacy `priceId` form (the raw id already names a specific interval).
   */
  interval?: 'month' | 'year';
}

export interface WebhookResult {
  processed: boolean;
  dedup: boolean;
  eventId: string;
  type: string;
}

interface SubscriptionDeletionIdentity { deletedId: string; customerId: string }
interface SubscriptionDeletionChange { organizationId: string; purgeAt: Date | null }
type InvoiceDunningAction = 'paid' | 'failed' | 'action-required';
interface DunningReconciliation {
  organizationId: string;
  customerId: string;
  subscriptionId: string;
  epoch: string;
  snapshot: DunningSubscriptionSnapshot | null;
}
type SubscriptionReconciliation = Omit<DunningReconciliation, 'snapshot'> & { snapshot: CurrentSubscriptionSnapshot | null };

const DEFAULT_APP_BILLING_PATH = '/billing';
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Hard self-serve caps for the Custom tier, mirrored by the DTO's
 * `@Max(...)` decorators (create-custom-checkout.dto.ts) and re-checked in
 * the service so a non-HTTP caller can't slip an absurd quantity to Stripe.
 */
export const CUSTOM_CHECKOUT_MAX_SCREENS = 500;

/**
 * Maps a Stripe price ID onto our internal `OrgPlan`. Price IDs are
 * operator-configured per-env via BILLING_PRICE_* env vars (monthly) and
 * BILLING_PRICE_*_ANNUAL (yearly) — every supplied map is consulted, so an
 * annual SKU resolves to the same plan as its monthly sibling. If none
 * match the price, we fall back to FREE (callers treat that as "unmapped"
 * and log a warning).
 */
function planFromPriceId(
  priceId: string | null,
  ...priceMaps: Array<Partial<Record<BillingPlan, string | undefined>>>
): BillingPlan {
  if (!priceId) return BillingPlan.FREE;
  for (const map of priceMaps) {
    for (const [plan, envPrice] of Object.entries(map) as Array<
      [BillingPlan, string | undefined]
    >) {
      if (envPrice && envPrice === priceId) {
        return plan;
      }
    }
  }
  return BillingPlan.FREE;
}

function billingPlanToOrgPlan(plan: BillingPlan): OrgPlan {
  switch (plan) {
    case BillingPlan.FREE:
      return OrgPlan.FREE;
    case BillingPlan.STARTER:
      return OrgPlan.STARTER;
    case BillingPlan.PROFESSIONAL:
      return OrgPlan.PROFESSIONAL;
    case BillingPlan.CUSTOM:
      return OrgPlan.CUSTOM;
    case BillingPlan.ENTERPRISE:
      return OrgPlan.ENTERPRISE;
    default: {
      const _exhaustive: never = plan;
      return OrgPlan.FREE;
    }
  }
}

function orgPlanToBillingPlan(plan: OrgPlan): BillingPlan {
  switch (plan) {
    case OrgPlan.FREE:
      return BillingPlan.FREE;
    case OrgPlan.STARTER:
      return BillingPlan.STARTER;
    case OrgPlan.PROFESSIONAL:
    case OrgPlan.BUSINESS:
      return BillingPlan.PROFESSIONAL;
    case OrgPlan.CUSTOM:
      return BillingPlan.CUSTOM;
    case OrgPlan.ENTERPRISE:
      return BillingPlan.ENTERPRISE;
    default: {
      const _exhaustive: never = plan;
      return BillingPlan.FREE;
    }
  }
}

function statusToUnion(
  status: string | null | undefined,
): BillingSubscriptionStatus | null {
  if (!status) return null;
  const allowed: BillingSubscriptionStatus[] = [
    'active',
    'trialing',
    'past_due',
    'canceled',
    'unpaid',
    'incomplete',
  ];
  return (allowed as string[]).includes(status)
    ? (status as BillingSubscriptionStatus)
    : null;
}

interface EnvPrices {
  [BillingPlan.FREE]: undefined;
  [BillingPlan.STARTER]: string | undefined;
  [BillingPlan.PROFESSIONAL]: string | undefined;
  // Custom is not a single-price checkout target (it has its own quantity
  // endpoint), so it has no plan price here.
  [BillingPlan.CUSTOM]: undefined;
  [BillingPlan.ENTERPRISE]: string | undefined;
}

/**
 * Annual SKUs. Only the two actively-sold named tiers carry an annual
 * price; everything else is monthly-only (FREE/CUSTOM have no plan price
 * at all, ENTERPRISE is legacy and no longer sold).
 */
interface AnnualEnvPrices {
  [BillingPlan.STARTER]: string | undefined;
  [BillingPlan.PROFESSIONAL]: string | undefined;
}

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);
  private readonly envPrices: EnvPrices;
  private readonly annualEnvPrices: AnnualEnvPrices;
  private readonly addonPriceId: string | undefined;
  /** Custom-tier metered price: €5 per screen-unit (1 screen + 5 GB). */
  private readonly customScreenPriceId: string | undefined;
  private readonly appUrl: string;
  /** Days a past-due org keeps paid limits before the grace sweep downgrades it. */
  readonly dunningGraceDays: number;

  constructor(
    @InjectRepository(Organization)
    private readonly orgRepo: Repository<Organization>,
    @InjectRepository(BillingEvent)
    private readonly eventRepo: Repository<BillingEvent>,
    private readonly stripe: StripeService,
    private readonly config: ConfigService<EnvConfig, true>,
    @Inject(forwardRef(() => OrganizationsService))
    private readonly organizations: OrganizationsService,
    @Inject(forwardRef(() => UsersService))
    private readonly users: UsersService,
    @InjectRepository(Membership)
    private readonly memberRepo: Repository<Membership>,
    private readonly lifecycle: LifecycleService,
    @Optional() @Inject(SoftwareRightsService) private readonly softwareRights?: SoftwareRightsService,
    @Optional() @Inject(BillingNoticeService) private readonly notices?: BillingNoticeService,
  
  ) {
    this.appUrl = this.config.get('APP_URL', { infer: true });
    this.envPrices = {
      [BillingPlan.FREE]: undefined,
      [BillingPlan.STARTER]: this.config.get('BILLING_PRICE_STARTER', { infer: true }),
      [BillingPlan.PROFESSIONAL]: this.config.get('BILLING_PRICE_PROFESSIONAL', { infer: true }),
      [BillingPlan.CUSTOM]: undefined,
      [BillingPlan.ENTERPRISE]: this.config.get('BILLING_PRICE_ENTERPRISE', { infer: true }),
    };
    this.annualEnvPrices = {
      [BillingPlan.STARTER]: this.config.get('BILLING_PRICE_STARTER_ANNUAL', { infer: true }),
      [BillingPlan.PROFESSIONAL]: this.config.get('BILLING_PRICE_PROFESSIONAL_ANNUAL', {
        infer: true,
      }),
    };
    this.addonPriceId = this.config.get('BILLING_PRICE_SCREEN_ADDON', { infer: true });
    this.customScreenPriceId = this.config.get('BILLING_PRICE_CUSTOM_SCREEN', { infer: true });
    this.dunningGraceDays =
      this.config.get('BILLING_DUNNING_GRACE_DAYS', { infer: true }) ?? 14;
  }

  /** The instant a past-due org's dunning grace window lapses. */
  graceDeadlineFor(pastDueSince: Date): Date {
    return new Date(pastDueSince.getTime() + this.dunningGraceDays * DAY_MS);
  }

  // ---- Customer ensure ----

  async ensureCustomer(orgId: string, actingUserId: string | null): Promise<Organization> {
    const org = await this.requireOrg(orgId);
    if (org.stripeCustomerId) {
      return org;
    }

    let actingEmail: string | undefined;
    if (actingUserId) {
      try {
        const user = await this.users.findById(actingUserId);
        actingEmail = user?.email;
      } catch {
        // Non-fatal — Stripe customer can be created without an email.
      }
    }

    const customer = await this.stripe.createCustomer({
      name: org.name,
      email: actingEmail,
      metadata: { orgId: org.id, orgSlug: org.slug },
    });
    org.stripeCustomerId = customer.id;
    try {
      await this.orgRepo.save(org);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to persist stripeCustomerId for org ' + orgId + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to link Stripe customer');
    }
    this.logger.log(
      'Created Stripe customer ' + customer.id + ' for org ' + orgId,
    );
    return org;
  }

  // ---- Checkout ----

  async startCheckout(
    orgId: string,
    actingUserId: string | null,
    selection: CheckoutSelection,
    successUrl: string | undefined,
    cancelUrl: string | undefined,
  ): Promise<CheckoutResult> {
    // SECURITY: the price is ALWAYS resolved/validated server-side against
    // the per-env BILLING_PRICE_* allow-list — a client can never check an
    // org out onto an unintended (e.g. cheaper, or another tenant's) SKU.
    // `plan` is preferred (the raw price never leaves the server); `priceId`
    // is the legacy form, accepted only if it matches a configured plan
    // price (the screen add-on price is purchased via its own endpoint and
    // is deliberately NOT a valid checkout target).
    const priceId = this.resolveCheckoutPriceId(selection);

    const org = await this.ensureCustomer(orgId, actingUserId);
    if (!org.stripeCustomerId) {
      throw new InternalServerErrorException('Failed to ensure Stripe customer');
    }
    const resolvedSuccess =
      successUrl && successUrl.length > 0
        ? successUrl
        : this.appUrl + DEFAULT_APP_BILLING_PATH + '?status=success';
    const resolvedCancel =
      cancelUrl && cancelUrl.length > 0
        ? cancelUrl
        : this.appUrl + DEFAULT_APP_BILLING_PATH + '?status=cancel';

    const session = await this.stripe.createCheckoutSession(
      org.stripeCustomerId,
      priceId,
      'subscription',
      resolvedSuccess,
      resolvedCancel,
    );
    this.logger.log(
      'Checkout session ' + session.id + ' started for org ' + orgId + ' price ' + priceId,
    );
    return { id: session.id, url: session.url, priceId: session.priceId };
  }

  /**
   * Resolve + validate the Stripe price id a checkout may use, server-side.
   *
   * Builds the allow-list of configured plan prices from `envPrices` +
   * `annualEnvPrices` (STARTER / PROFESSIONAL / ENTERPRISE monthly plus the
   * STARTER / PROFESSIONAL annual SKUs — FREE has no price, and the screen
   * add-on price is purchased via its own endpoint, so neither is a valid
   * checkout target). Then:
   *  - `plan` form: looks up that plan's configured price for the requested
   *    interval (default monthly); 400 if the plan is FREE, has no
   *    configured price, or `interval: 'year'` is requested for a plan
   *    without a configured annual SKU.
   *  - `priceId` form: accepted only if it is one of the allow-listed plan
   *    prices; any other (tampered, add-on, or another env's) id is a 400.
   */
  private resolveCheckoutPriceId(selection: CheckoutSelection): string {
    const allowed = new Set<string>(
      [
        this.envPrices[BillingPlan.STARTER],
        this.envPrices[BillingPlan.PROFESSIONAL],
        this.envPrices[BillingPlan.ENTERPRISE],
        this.annualEnvPrices[BillingPlan.STARTER],
        this.annualEnvPrices[BillingPlan.PROFESSIONAL],
      ].filter((p): p is string => typeof p === 'string' && p.length > 0),
    );

    if (selection.plan !== undefined) {
      if (selection.plan === BillingPlan.FREE) {
        throw new BadRequestException(
          'FREE plan has no checkout — downgrade via the billing portal instead',
        );
      }
      if (selection.interval === 'year') {
        const annualPriceId =
          selection.plan === BillingPlan.STARTER ||
          selection.plan === BillingPlan.PROFESSIONAL
            ? this.annualEnvPrices[selection.plan]
            : undefined;
        if (!annualPriceId) {
          throw new BadRequestException(
            'Plan "' + selection.plan +
              '" is not available with annual billing (no annual price configured)',
          );
        }
        return annualPriceId;
      }
      const priceId = this.envPrices[selection.plan];
      if (!priceId) {
        throw new BadRequestException(
          'Plan "' + selection.plan +
            '" is not available for checkout (no price configured)',
        );
      }
      return priceId;
    }

    if (selection.priceId !== undefined && selection.priceId.length > 0) {
      if (!allowed.has(selection.priceId)) {
        this.logger.warn(
          'Rejected checkout with a non-allow-listed priceId "' +
            selection.priceId +
            '" — not a configured plan price',
        );
        throw new BadRequestException(
          'The requested price is not available for checkout',
        );
      }
      return selection.priceId;
    }

    throw new BadRequestException(
      'A plan or priceId is required to start checkout',
    );
  }

  /**
   * Start a self-serve CUSTOM checkout: N screen-units (€5 each, 1 screen +
   * 5 GB). The quantity is validated and the price id resolved server-side
   * from the BILLING_PRICE_CUSTOM_SCREEN env — the client only chooses a
   * quantity, never prices. There is no seat line item: team membership is
   * unlimited on every plan (ADR-174).
   */
  async startCustomCheckout(
    orgId: string,
    actingUserId: string | null,
    screens: number,
    successUrl: string | undefined,
    cancelUrl: string | undefined,
  ): Promise<CheckoutResult> {
    if (!this.customScreenPriceId) {
      throw new InternalServerErrorException(
        'BILLING_PRICE_CUSTOM_SCREEN is not configured',
      );
    }
    const screenQty = Math.trunc(screens);
    if (!Number.isFinite(screenQty) || screenQty < 1) {
      throw new BadRequestException('A custom plan needs at least 1 screen');
    }
    // Defence-in-depth re-check of the DTO caps: a runaway/forged quantity
    // must never reach Stripe (a 100000-screen line item is always a bug or
    // abuse, not a sale — genuinely larger fleets go through sales).
    if (screenQty > CUSTOM_CHECKOUT_MAX_SCREENS) {
      throw new BadRequestException(
        'A self-serve custom plan supports at most ' +
          CUSTOM_CHECKOUT_MAX_SCREENS +
          ' screens — contact sales for larger fleets',
      );
    }

    const org = await this.ensureCustomer(orgId, actingUserId);
    if (!org.stripeCustomerId) {
      throw new InternalServerErrorException('Failed to ensure Stripe customer');
    }

    const lineItems: Array<{ priceId: string; quantity: number }> = [
      { priceId: this.customScreenPriceId, quantity: screenQty },
    ];

    const resolvedSuccess =
      successUrl && successUrl.length > 0
        ? successUrl
        : this.appUrl + DEFAULT_APP_BILLING_PATH + '?status=success';
    const resolvedCancel =
      cancelUrl && cancelUrl.length > 0
        ? cancelUrl
        : this.appUrl + DEFAULT_APP_BILLING_PATH + '?status=cancel';

    const session = await this.stripe.createMultiLineCheckoutSession(
      org.stripeCustomerId,
      lineItems,
      'subscription',
      resolvedSuccess,
      resolvedCancel,
    );
    this.logger.log(
      'Custom checkout ' + session.id + ' started for org ' + orgId +
        ' (' + screenQty + ' screens)',
    );
    return { id: session.id, url: session.url, priceId: session.priceId };
  }

  // ---- Read subscription ----

  async getSubscription(orgId: string): Promise<BillingSubscription> {
    const org = await this.requireOrg(orgId);
    // The plan/limits source of truth is our own DB (kept in sync by
    // webhooks), so a billing page that can't reach Stripe should still
    // render. Build the degraded answer from persisted columns up front
    // and reuse it both for the no-subscription case and the Stripe-down
    // fallback below.
    const freeExpiresAt = resolveFreeExpiresAt(org)?.toISOString() ?? null;
    const freeExpired = isFreeExpired(org);
    const pastDueSince = org.pastDueSince?.toISOString() ?? null;
    const graceDeadline = org.pastDueSince
      ? this.graceDeadlineFor(org.pastDueSince).toISOString()
      : null;
    const degraded: BillingSubscription = {
      plan: orgPlanToBillingPlan(org.plan),
      status: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      stripeCustomerId: org.stripeCustomerId,
      priceId: org.stripePriceId,
      screenAddonQuantity: org.screenAddonQuantity,
      freeExpiresAt,
      freeExpired,
      pastDueSince,
      graceDeadline,
    };
    if (!org.stripeSubscriptionId) {
      return degraded;
    }
    try {
      const sub = await this.stripe.retrieveSubscription(org.stripeSubscriptionId);
      return {
        plan: orgPlanToBillingPlan(org.plan),
        status: statusToUnion(sub.status),
        currentPeriodEnd: new Date(sub.currentPeriodEnd * 1000).toISOString(),
        cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
        stripeCustomerId: org.stripeCustomerId,
        priceId: sub.priceId ?? org.stripePriceId,
        screenAddonQuantity: org.screenAddonQuantity,
        freeExpiresAt,
        freeExpired,
        pastDueSince,
        graceDeadline,
      };
    } catch (error: unknown) {
      // Transient Stripe outage must not 500 the whole billing page —
      // degrade gracefully to the persisted snapshot (status null, no
      // live period-end). The live fields refresh on the next successful
      // load once Stripe is reachable again.
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Stripe retrieveSubscription failed for org ' + orgId +
          ' — serving degraded subscription from persisted columns: ' + err.message,
      );
      return degraded;
    }
  }

  // ---- Invoices ----

  async getInvoices(orgId: string): Promise<BillingInvoice[]> {
    const org = await this.requireOrg(orgId);
    if (!org.stripeCustomerId) {
      return [];
    }
    let invoices: Awaited<ReturnType<StripeService['listInvoices']>>;
    try {
      invoices = await this.stripe.listInvoices(org.stripeCustomerId, 20);
    } catch (error: unknown) {
      // Best-effort: invoices are a Stripe-only read with no local mirror,
      // so a transient outage degrades to an empty list rather than 500ing
      // the billing page. The list repopulates on the next successful load.
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Stripe listInvoices failed for org ' + orgId +
          ' — returning an empty invoice list: ' + err.message,
      );
      return [];
    }
    return invoices.map((inv) => ({
      id: inv.id,
      stripeInvoiceId: inv.stripeInvoiceId,
      number: inv.number,
      amountDue: inv.amountDue,
      amountPaid: inv.amountPaid,
      currency: inv.currency,
      status: inv.status,
      created: new Date(inv.created * 1000).toISOString(),
      hostedInvoiceUrl: inv.hostedInvoiceUrl,
      invoicePdfUrl: inv.invoicePdfUrl,
    }));
  }

  // ---- Portal ----

  async getPortalUrl(
    orgId: string,
    actingUserId: string | null,
    returnUrl: string | undefined,
  ): Promise<{ url: string }> {
    const org = await this.ensureCustomer(orgId, actingUserId);
    if (!org.stripeCustomerId) {
      throw new InternalServerErrorException('Failed to ensure Stripe customer');
    }
    const resolved =
      returnUrl && returnUrl.length > 0
        ? returnUrl
        : this.appUrl + DEFAULT_APP_BILLING_PATH;
    const session = await this.stripe.createPortalSession(
      org.stripeCustomerId,
      resolved,
    );
    return { url: session.url };
  }

  // ---- Addons ----

  async purchaseAddon(
    orgId: string,
    kind: 'screens',
    quantity: number,
  ): Promise<BillingSubscription> {
    if (kind !== 'screens') {
      throw new BadRequestException('Only screens add-on is supported');
    }
    if (!this.addonPriceId) {
      throw new InternalServerErrorException(
        'BILLING_PRICE_SCREEN_ADDON is not configured',
      );
    }
    const org = await this.requireOrg(orgId);
    if (!org.stripeSubscriptionId) {
      throw new BadRequestException(
        'Organization has no active subscription — start a checkout first',
      );
    }
    const updatedSub = await this.stripe.createOrUpdateAddon(
      org.stripeSubscriptionId,
      this.addonPriceId,
      quantity,
    );
    // Persist the quantity Stripe actually confirmed on the add-on line
    // item, NOT the requested quantity. Mirrors applySubscriptionToOrg:
    // if Stripe clamped/removed the item (e.g. quantity 0 deletes the
    // line, or a partial proration adjustment), our column must match the
    // source of truth — otherwise the org is billed for one quantity and
    // gains capacity for another.
    const confirmedItem = updatedSub.items.find(
      (it) => it.priceId === this.addonPriceId,
    );
    const confirmedQuantity = confirmedItem?.quantity ?? 0;
    org.screenAddonQuantity = confirmedQuantity;
    try {
      await this.orgRepo.save(org);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to persist screenAddonQuantity for org ' + orgId + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to persist add-on quantity');
    }
    if (confirmedQuantity !== quantity) {
      this.logger.warn(
        'Org ' + orgId + ' requested screen add-on quantity ' + quantity +
          ' but Stripe confirmed ' + confirmedQuantity + ' — persisted the confirmed value',
      );
    } else {
      this.logger.log(
        'Org ' + orgId + ' set screen add-on quantity to ' + confirmedQuantity,
      );
    }
    return this.getSubscription(orgId);
  }

  // ---- Webhook ----

  async handleWebhook(
    rawBody: Buffer,
    signature: string | undefined,
    stubEventTypeHeader: string | undefined,
  ): Promise<WebhookResult> {
    const event = this.stripe.constructWebhookEvent(
      rawBody,
      signature,
      stubEventTypeHeader,
    );
    if (event.type === 'customer.subscription.deleted' || event.type === 'invoice.paid'
      || this.config.get('BILLING_DUNNING_RECONCILIATION_ENABLED', { infer: true }) === true
        && (event.type === 'customer.subscription.created' || event.type === 'customer.subscription.updated')
      || this.config.get('BILLING_NOTICE_INTENTS_ENABLED', { infer: true }) === true
        && (event.type === 'invoice.payment_failed' || event.type === 'invoice.payment_action_required')) return this.handleSqlBillingWebhook(event);

    // Dedup first — any re-delivery of an already-processed event is a no-op.
    const existing = await this.eventRepo.findOne({
      where: { stripeEventId: event.id },
    });
    if (existing?.processedAt) {
      this.logger.log(
        'Skipping already-processed webhook event ' + event.id + ' (' + event.type + ')',
      );
      return { processed: false, dedup: true, eventId: event.id, type: event.type };
    }

    let row: BillingEvent;
    if (existing) {
      row = existing;
    } else {
      const candidate = this.eventRepo.create({
        stripeEventId: event.id,
        type: event.type,
        payload: event.data.object,
        processedAt: null,
      });
      try {
        row = await this.eventRepo.save(candidate);
      } catch (error: unknown) {
        if (
          error instanceof QueryFailedError &&
          error.message.toLowerCase().includes('duplicate')
        ) {
          // Concurrent delivery wrote the row first — treat as dedup.
          this.logger.log(
            'Concurrent webhook insert collided on ' + event.id + ', treating as dedup',
          );
          return { processed: false, dedup: true, eventId: event.id, type: event.type };
        }
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'Failed to persist webhook event row ' + event.id + ': ' + err.message,
          err.stack,
        );
        throw new InternalServerErrorException('Failed to persist webhook event');
      }
    }

    try {
      await this.dispatch(event);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Webhook handler failed for ' + event.type + ' (' + event.id + '): ' + err.message,
        err.stack,
      );
      // Re-throw so Stripe retries. Row stays unprocessed.
      throw err;
    }

    row.processedAt = new Date();
    try {
      await this.eventRepo.save(row);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Failed to mark event ' + event.id + ' processed: ' + err.message,
      );
    }

    this.logger.log('Webhook ' + event.id + ' (' + event.type + ') processed');
    return { processed: true, dedup: false, eventId: event.id, type: event.type };
  }

  /** SQL-only path: enabled notice-bearing events commit intent, never mail I/O. */
  private async handleSqlBillingWebhook(event: WebhookEventResult): Promise<WebhookResult> {
    const cancellation = event.type === 'customer.subscription.deleted';
    const upsert = event.type === 'customer.subscription.created' || event.type === 'customer.subscription.updated';
    const noticeKind = event.type === 'invoice.payment_failed' ? 'failed' : event.type === 'invoice.payment_action_required' ? 'action-required' : null;
    if (!cancellation && event.type !== 'invoice.paid' && !noticeKind && !upsert) throw new InternalServerErrorException('Unsupported SQL billing event');
    if (upsert && this.config.get('BILLING_DUNNING_RECONCILIATION_ENABLED', { infer: true }) !== true) throw new InternalServerErrorException('Subscription reconciliation is unavailable');
    if (noticeKind && (!this.notices || !this.notices.isEnabled())) throw new InternalServerErrorException('Billing notice admission is unavailable');
    try {
      let row = await this.eventRepo.findOne({ where: { stripeEventId: event.id } });
      if (!row) {
        try {
          row = await this.eventRepo.save(this.eventRepo.create({ stripeEventId: event.id, type: event.type,
            payload: event.data.object, processedAt: null }));
        } catch (error: unknown) {
          const driver: unknown = error instanceof QueryFailedError ? error.driverError : null;
          if (driver === null || typeof driver !== 'object' || !('code' in driver) || driver.code !== '23505') throw error;
          // A competing insertion acknowledges no work. Join its original row
          // and wait for the same transactional decision below.
          row = await this.eventRepo.findOne({ where: { stripeEventId: event.id } });
        }
      }
      if (!row) throw new InternalServerErrorException('Cancellation receipt is unavailable');
      const rowId = row.id;
      const reconcile = !cancellation && !upsert && this.config.get('BILLING_DUNNING_RECONCILIATION_ENABLED', { infer: true }) === true;
      if ((reconcile || upsert) && (!this.notices || !this.notices.isEnabled())) throw new InternalServerErrorException('Billing notice admission is unavailable');
      // Resolve the ORIGINAL receipt payload outside all SQL locks. The scoped
      // epoch is compared after Event→Org lock acquisition, including no-op ACKs.
      const authority = reconcile && !row.processedAt ? await this.prepareDunningReconciliation(row.payload) : null;
      const subscriptionAuthority = upsert && !row.processedAt ? await this.prepareSubscriptionReconciliation(row.payload) : null;
      const result = await this.orgRepo.manager.transaction(async manager => {
        const events = manager.getRepository(BillingEvent);
        const locked = await events.findOne({ where: { id: rowId, stripeEventId: event.id }, lock: { mode: 'pessimistic_write' } });
        if (!locked || locked.type !== event.type) throw new InternalServerErrorException('Cancellation receipt identity is unavailable');
        if (locked.processedAt) return { dedup: true, changed: null, paidOrganization: null };
        // Persisted payload belongs to the original signed event identity;
        // redelivery cannot substitute another customer's cancellation.
        const identity = cancellation ? this.subscriptionDeletionIdentity(locked.payload) : null;
        const changed = identity ? await this.applySubscriptionDeletion(manager, identity) : null;
        if (upsert) await this.applySubscriptionReconciliation(manager, locked.payload, subscriptionAuthority);
        const canonical = reconcile ? await this.applyDunningReconciliation(manager, locked.payload, authority) : null;
        const action = upsert ? null : reconcile ? canonical?.action ?? null : noticeKind ?? 'paid';
        const invoiceOrganization = cancellation || upsert ? null : reconcile ? canonical?.organization ?? null
          : await this.applyInvoiceDunning(manager, locked.payload, noticeKind ?? 'paid');
        if (action && action !== 'paid' && invoiceOrganization?.pastDueSince && this.notices) {
          await this.notices.admit(manager, invoiceOrganization, locked.id, action, this.graceDeadlineFor(invoiceOrganization.pastDueSince));
        }
        const paidOrganization = action === 'paid' ? invoiceOrganization : null;
        locked.processedAt = new Date();
        await events.save(locked);
        return { dedup: false, changed, paidOrganization };
      });
      if (result.changed) this.logSubscriptionDeletion(result.changed);
      if (result.paidOrganization) this.logger.log('Org ' + result.paidOrganization.id + ' invoice paid — dunning grace cleared');
      this.logger.log((cancellation ? 'Subscription cancellation receipt ' : upsert ? 'Subscription update receipt ' : 'Paid invoice receipt ') + event.id + (result.dedup ? ' replayed' : ' committed'));
      return { processed: !result.dedup, dedup: result.dedup, eventId: event.id, type: event.type };
    } catch (_error: unknown) {
      // Includes uncertain COMMIT completion: never replay it automatically.
      // Original-event redelivery reads the durable receipt before any mutation.
      this.logger.error(cancellation ? 'Subscription cancellation transaction failed' : upsert ? 'Subscription update transaction failed' : 'Paid invoice transaction failed',
        new Error(cancellation ? 'Subscription cancellation transaction context' : upsert ? 'Subscription update transaction context' : 'Paid invoice transaction context').stack);
      throw new InternalServerErrorException(cancellation ? 'Failed to process subscription cancellation' : upsert ? 'Failed to persist subscription state' : 'Failed to persist dunning state');
    }
  }

  private async prepareDunningReconciliation(payload: Record<string, unknown>): Promise<DunningReconciliation | null> {
    const subscriptionId = this.invoiceSubscriptionId(payload);
    const customerId = typeof payload.customer === 'string' && payload.customer.length > 0
      && payload.customer.length <= 255 && payload.customer.trim() === payload.customer ? payload.customer : null;
    if (!subscriptionId || !customerId) return null;
    const candidate = await this.orgByCustomer(customerId);
    if (!candidate) return null;
    if (!isUUID(candidate.billingDunningEpoch)) throw new InternalServerErrorException('Billing compare state is unavailable');
    const authority: DunningReconciliation = { organizationId: candidate.id, customerId, subscriptionId,
      epoch: candidate.billingDunningEpoch, snapshot: null };
    // A stale subscription is ignored only after the fresh scoped lock below.
    // If it becomes current meanwhile, retry rather than use a missing read.
    if (candidate.stripeSubscriptionId !== subscriptionId) return authority;
    const response = await this.stripe.readDunningSubscription(subscriptionId, { signal: new AbortController().signal,
      timeoutMs: this.config.get('BILLING_DUNNING_READ_TIMEOUT_MS', { infer: true }),
      maxConcurrentReads: this.config.get('BILLING_DUNNING_MAX_PROVIDER_READS', { infer: true }) });
    if (response.state !== 'received' || !response.closed || response.snapshot.subscriptionId !== subscriptionId
      || response.snapshot.customerId !== customerId) throw new InternalServerErrorException('Current billing provider state is unavailable');
    authority.snapshot = response.snapshot;
    return authority;
  }

  private async prepareSubscriptionReconciliation(payload: Record<string, unknown>): Promise<SubscriptionReconciliation | null> {
    const subscriptionId = typeof payload.id === 'string' && payload.id.length > 0 && payload.id.length <= 255 && payload.id.trim() === payload.id ? payload.id : null;
    const customerId = typeof payload.customer === 'string' && payload.customer.length > 0
      && payload.customer.length <= 255 && payload.customer.trim() === payload.customer ? payload.customer : null;
    if (!subscriptionId || !customerId) return null;
    const candidate = await this.orgByCustomer(customerId);
    if (!candidate) return null;
    if (!isUUID(candidate.billingDunningEpoch)) throw new InternalServerErrorException('Billing compare state is unavailable');
    const authority: SubscriptionReconciliation = { organizationId: candidate.id, customerId, subscriptionId, epoch: candidate.billingDunningEpoch, snapshot: null };
    // Upserts cannot adopt an unbound/new/obsolete subscription. Checkout's
    // explicit binding journey remains separate from this current-sub update.
    if (candidate.stripeSubscriptionId !== subscriptionId) return authority;
    const response = await this.stripe.readCurrentSubscription(subscriptionId, { signal: new AbortController().signal,
      timeoutMs: this.config.get('BILLING_DUNNING_READ_TIMEOUT_MS', { infer: true }),
      maxConcurrentReads: this.config.get('BILLING_DUNNING_MAX_PROVIDER_READS', { infer: true }) });
    if (response.state !== 'received' || !response.closed || response.snapshot.subscriptionId !== subscriptionId
      || response.snapshot.customerId !== customerId || response.snapshot.subscription.id !== subscriptionId
      || response.snapshot.subscription.customerId !== customerId) throw new InternalServerErrorException('Current subscription state is unavailable');
    authority.snapshot = response.snapshot; return authority;
  }

  private async applySubscriptionReconciliation(manager: EntityManager, payload: Record<string, unknown>, authority: SubscriptionReconciliation | null): Promise<void> {
    if (!manager.queryRunner?.isTransactionActive) throw new InternalServerErrorException('Subscription reconciliation requires a transaction');
    if (!authority) return;
    if (payload.id !== authority.subscriptionId || payload.customer !== authority.customerId) throw new InternalServerErrorException('Original subscription receipt identity changed');
    const org = await manager.getRepository(Organization).findOne({ where: { id: authority.organizationId,
      stripeCustomerId: authority.customerId }, lock: { mode: 'pessimistic_write' } });
    if (!org || org.stripeSubscriptionId !== authority.subscriptionId) return;
    if (org.billingDunningEpoch !== authority.epoch || !authority.snapshot) throw new InternalServerErrorException('Current subscription state changed; retry');
    org.billingDunningEpoch = randomUUID();
    await this.applySubscriptionToOrg(org, authority.snapshot.subscription, manager);
  }

  /** Current subscription standing, never snapshot-created timestamps or invoice order. */
  private currentDunningAction(snapshot: DunningSubscriptionSnapshot): InvoiceDunningAction {
    if (snapshot.status === 'active' || snapshot.status === 'trialing') return 'paid';
    if ((snapshot.status === 'past_due' || snapshot.status === 'incomplete') && snapshot.latestInvoice) {
      if (snapshot.latestInvoice.paymentIntentStatus === 'requires_action') return 'action-required';
      if (snapshot.status === 'past_due' || !snapshot.latestInvoice.paid && snapshot.latestInvoice.status === 'open') return 'failed';
    }
    // Other lifecycle statuses belong to subscription reconciliation. Preserve
    // the unprocessed receipt rather than invent a paid-plan/downgrade policy.
    throw new InternalServerErrorException('Current billing status requires subscription reconciliation');
  }

  private async applyDunningReconciliation(manager: EntityManager, payload: Record<string, unknown>, authority: DunningReconciliation | null): Promise<{
    organization: Organization; action: InvoiceDunningAction;
  } | null> {
    if (!manager.queryRunner?.isTransactionActive) throw new InternalServerErrorException('Billing reconciliation requires a transaction');
    if (!authority) return null;
    if (this.invoiceSubscriptionId(payload) !== authority.subscriptionId || payload.customer !== authority.customerId) {
      throw new InternalServerErrorException('Original billing receipt identity changed');
    }
    const repo = manager.getRepository(Organization);
    const org = await repo.findOne({ where: { id: authority.organizationId, stripeCustomerId: authority.customerId }, lock: { mode: 'pessimistic_write' } });
    if (!org || org.stripeSubscriptionId !== authority.subscriptionId) return null;
    if (org.billingDunningEpoch !== authority.epoch || !authority.snapshot) throw new InternalServerErrorException('Current billing state changed; retry');
    const action = this.currentDunningAction(authority.snapshot);
    if (action === 'paid') { org.pastDueSince = null; org.dunningStage = 0; }
    else {
      if (org.pastDueSince === null) org.pastDueSince = new Date();
      if (action === 'failed') org.dunningStage = Math.max(1, org.dunningStage);
    }
    // The database rotates this signal again. Even an already-clear canonical
    // acknowledgement invalidates older unlocked provider reads (A→B→A safe).
    org.billingDunningEpoch = randomUUID();
    await repo.save(org);
    this.logger.log('Staged current-provider dunning decision ' + action + ' for org ' + org.id);
    return { organization: org, action };
  }

  private async dispatch(event: WebhookEventResult): Promise<void> {
    switch (event.type) {
      case 'checkout.session.completed':
        await this.onCheckoutCompleted(event.data.object);
        return;
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
        await this.onSubscriptionUpserted(event.data.object);
        return;
      case 'customer.subscription.deleted':
        await this.onSubscriptionDeleted(event.data.object);
        return;
      // Invoice events drive the dunning grace state only — invoices
      // themselves are still never cached server-side (the UI pulls the
      // invoice list live from Stripe).
      case 'invoice.paid':
        await this.onInvoicePaid(event.data.object);
        return;
      case 'invoice.payment_failed':
        await this.onInvoicePaymentFailed(event.data.object);
        return;
      case 'invoice.payment_action_required':
        await this.onInvoicePaymentActionRequired(event.data.object);
        return;
      default:
        this.logger.log('Unhandled webhook type ' + event.type + ' (event ' + event.id + ')');
    }
  }

  /**
   * `invoice.payment_failed` — open the dunning grace window (plan and
   * limits stay untouched; `applySubscriptionToOrg` independently keeps
   * `past_due` subscriptions on their paid plan) and send the stage-1
   * payment-failed notice to the org owners. The campaign key embeds the
   * episode's `pastDueSince` epoch so a second past-due episode months
   * later re-fires the sequence, while Stripe's repeated payment_failed
   * retries within ONE episode stay fire-once via the lifecycle ledger.
   */
  private async onInvoicePaymentFailed(obj: Record<string, unknown>): Promise<void> {
    const org = await this.updateInvoiceDunning(obj, 'failed');
    if (!org || org.pastDueSince === null) return;
    this.logger.warn(
      'Org ' + org.id + ' payment failed — dunning grace runs until ' +
        this.graceDeadlineFor(org.pastDueSince).toISOString(),
    );
    // Preserve hosting/payment metadata above; this legacy notice promises a
    // local-software downgrade that does not apply to explicit self-deployment.
    if (!this.softwareRights?.isSelfDeployed()) {
      await this.notifyOwners(
        org,
        'dunning_failed_' + org.pastDueSince.getTime(),
        dunningPaymentFailedEmail,
        { graceDeadline: formatEmailDate(this.graceDeadlineFor(org.pastDueSince)) },
      );
    }
  }

  /**
   * `invoice.payment_action_required` — the charge is pending an SCA /
   * 3-D Secure confirmation only the customer can give. Opens the grace
   * window (if not already open) but does NOT advance the dunning stage:
   * the payment hasn't failed, it's waiting on the user.
   */
  private async onInvoicePaymentActionRequired(
    obj: Record<string, unknown>,
  ): Promise<void> {
    const org = await this.updateInvoiceDunning(obj, 'action-required');
    if (!org || org.pastDueSince === null) return;
    this.logger.warn(
      'Org ' + org.id + ' hosting payment requires customer action (SCA)',
    );
    if (!this.softwareRights?.isSelfDeployed()) {
      await this.notifyOwners(
        org,
        'dunning_action_' + org.pastDueSince.getTime(),
        dunningActionRequiredEmail,
        { graceDeadline: formatEmailDate(this.graceDeadlineFor(org.pastDueSince)) },
      );
    }
  }

  /**
   * `invoice.paid` — payment recovered (or a normal renewal). Closes any
   * open dunning episode; a no-op when the org isn't in dunning.
   */
  private async onInvoicePaid(obj: Record<string, unknown>): Promise<void> {
    const org = await this.updateInvoiceDunning(obj, 'paid');
    if (!org) return;
    this.logger.log(
      'Org ' + org.id + ' invoice paid — dunning grace cleared',
    );
  }

  /** Stripe2023-10-16 Invoice.subscription is a scalar, expanded object, or null. */
  private invoiceSubscriptionId(obj: Record<string, unknown>): string | null {
    const value: unknown = obj.subscription;
    const id: unknown = value !== null && typeof value === 'object' && !Array.isArray(value) && 'id' in value ? value.id : value;
    return typeof id === 'string' && id.length > 0 && id.length <= 255 && id.trim() === id ? id : null;
  }

  /** Identity fence only: same-subscription invoice ordering remains separate. */
  private async updateInvoiceDunning(obj: Record<string, unknown>, action: InvoiceDunningAction): Promise<Organization | null> {
    const subscriptionId = this.invoiceSubscriptionId(obj);
    const customerId = typeof obj.customer === 'string' && obj.customer.length > 0 ? obj.customer : null;
    if (!subscriptionId || !customerId) return null;
    try {
      return await this.orgRepo.manager.transaction(manager => this.applyInvoiceDunning(manager, obj, action));
    } catch (_error: unknown) {
      this.logger.error('Invoice dunning persistence failed', new Error('Invoice dunning storage failure').stack);
      throw new InternalServerErrorException('Failed to persist dunning state');
    }
  }

  /** SQL-only helper shared by the receipt transaction and direct/private contracts. */
  private async applyInvoiceDunning(manager: EntityManager, obj: Record<string, unknown>, action: InvoiceDunningAction): Promise<Organization | null> {
    if (!manager.queryRunner?.isTransactionActive) throw new InternalServerErrorException('Invoice update requires an active transaction');
    const subscriptionId = this.invoiceSubscriptionId(obj);
    const customerId = typeof obj.customer === 'string' && obj.customer.length > 0 ? obj.customer : null;
    if (!subscriptionId || !customerId) return null;
    const candidate = await this.orgByCustomer(customerId, manager);
    if (!candidate) return null;
    const organizations = manager.getRepository(Organization);
    const org = await organizations.findOne({ where: { id: candidate.id, stripeCustomerId: customerId }, lock: { mode: 'pessimistic_write' } });
    if (!org || org.stripeSubscriptionId !== subscriptionId) return null;
    if (action === 'paid') {
      if (org.pastDueSince === null && org.dunningStage === 0) return null;
      org.pastDueSince = null;
      org.dunningStage = 0;
      await organizations.save(org);
    } else {
      const newlyOpened = org.pastDueSince === null;
      if (newlyOpened) org.pastDueSince = new Date();
      if (action === 'failed') org.dunningStage = Math.max(1, org.dunningStage);
      if (newlyOpened || action === 'failed') await organizations.save(org);
    }
    return org;
  }

  private async onCheckoutCompleted(obj: Record<string, unknown>): Promise<void> {
    const customerId = typeof obj.customer === 'string' ? obj.customer : null;
    const subscriptionId = typeof obj.subscription === 'string' ? obj.subscription : null;
    if (!customerId || !subscriptionId) {
      this.logger.warn(
        'checkout.session.completed missing customer/subscription — ignoring',
      );
      return;
    }
    const org = await this.orgByCustomer(customerId);
    if (!org) {
      this.logger.warn(
        'checkout.session.completed: no org matches customer ' + customerId,
      );
      return;
    }
    const sub = await this.stripe.retrieveSubscription(subscriptionId);
    await this.applySubscriptionToOrg(org, sub);
  }

  private async onSubscriptionUpserted(obj: Record<string, unknown>): Promise<void> {
    const subId = typeof obj.id === 'string' ? obj.id : null;
    const customerId = typeof obj.customer === 'string' ? obj.customer : null;
    if (!subId) {
      this.logger.warn('customer.subscription.* event has no id — ignoring');
      return;
    }
    const org = customerId ? await this.orgByCustomer(customerId) : null;
    if (!org) {
      this.logger.warn(
        'customer.subscription.* event: no org matches customer ' + String(customerId),
      );
      return;
    }
    // Always refetch to pick up the server-side canonical state.
    const sub = await this.stripe.retrieveSubscription(subId);
    await this.applySubscriptionToOrg(org, sub);
  }

  private subscriptionDeletionIdentity(obj: Record<string, unknown>): SubscriptionDeletionIdentity | null {
    // Signed delivery identity is not authority to cancel a different, newer
    // subscription for this customer. Do not normalize opaque provider IDs.
    const deletedId = typeof obj.id === 'string' && obj.id.length > 0 && obj.id.length <= 255 && obj.id.trim() === obj.id
      ? obj.id : null;
    if (!deletedId) {
      this.logger.warn('customer.subscription.deleted missing or invalid subscription id — ignoring');
      return null;
    }
    const customerId = typeof obj.customer === 'string' ? obj.customer : null;
    if (!customerId) {
      this.logger.warn('customer.subscription.deleted missing customer — ignoring');
      return null;
    }
    return { deletedId, customerId };
  }

  /** Direct/private compatibility path; webhook receipt processing supplies its own transaction. */
  private async onSubscriptionDeleted(obj: Record<string, unknown>): Promise<void> {
    const identity = this.subscriptionDeletionIdentity(obj);
    if (!identity) return;
    try {
      const changed = await this.orgRepo.manager.transaction(manager => this.applySubscriptionDeletion(manager, identity));
      if (changed) this.logSubscriptionDeletion(changed);
    } catch (_error: unknown) {
      this.logger.error(
        'Subscription cancellation persistence failed',
        new Error('Subscription cancellation storage failure').stack,
      );
      throw new InternalServerErrorException('Failed to downgrade organization');
    }
  }

  private async applySubscriptionDeletion(manager: EntityManager, identity: SubscriptionDeletionIdentity): Promise<SubscriptionDeletionChange | null> {
    if (!manager.queryRunner?.isTransactionActive) throw new InternalServerErrorException('Cancellation requires an active transaction');
    const { customerId, deletedId } = identity;
    const candidate = await this.orgByCustomer(customerId, manager);
    if (!candidate) return null;
    const organizations = manager.getRepository(Organization);
    const org = await organizations.findOne({ where: { id: candidate.id, stripeCustomerId: customerId }, lock: { mode: 'pessimistic_write' } });
    if (!org || org.stripeSubscriptionId !== deletedId) return null;
    org.plan = OrgPlan.FREE;
    org.stripeSubscriptionId = null;
    org.stripePriceId = null;
    org.screenAddonQuantity = 0;
    org.limits = defaultLimitsFor(OrgPlan.FREE);
    org.freeExpiresAt = resolveOriginalFreeExpiresAt(org);
    org.pastDueSince = null;
    org.dunningStage = 0;
    let purgeAt: Date | null = null;
    if (!this.softwareRights?.protectsLocalContent() && org.contentPurgedAt === null && org.contentPurgeAt === null) {
      purgeAt = new Date(Date.now() + getConfiguredRetentionDays() * 24 * 60 * 60 * 1000);
      org.contentPurgeAt = purgeAt;
    }
    await organizations.save(org);
    return { organizationId: org.id, purgeAt };
  }

  private logSubscriptionDeletion(changed: SubscriptionDeletionChange): void {
    if (changed.purgeAt) this.logger.warn('Org ' + changed.organizationId + ' content scheduled for purge on ' + changed.purgeAt.toISOString() + ' after subscription end');
    this.logger.log('Org ' + changed.organizationId + ' downgraded to FREE after matching subscription deletion');
  }

  private async applySubscriptionToOrg(
    org: Organization,
    sub: SubscriptionSummary,
    manager?: EntityManager,
  ): Promise<void> {
    if (!manager) {
      // Provider reads finish before this entry point. Reload under the lock
      // so a staff-set deadline cannot be overwritten by the earlier lookup.
      try {
        await this.orgRepo.manager.transaction(async transaction => {
          const fresh = await transaction.getRepository(Organization).findOne({
            where: { id: org.id }, lock: { mode: 'pessimistic_write' },
          });
          if (!fresh || fresh.stripeCustomerId !== org.stripeCustomerId) {
            throw new ConflictException('Subscription organization changed');
          }
          await this.applySubscriptionToOrg(fresh, sub, transaction);
        });
      } catch (error: unknown) {
        if (error instanceof ConflictException || error instanceof InternalServerErrorException) throw error;
        this.logger.error('Subscription persistence failed', new Error('Subscription storage failure').stack);
        throw new InternalServerErrorException('Failed to persist subscription state');
      }
      return;
    }
    if (manager && !manager.queryRunner?.isTransactionActive) throw new InternalServerErrorException('Subscription update requires a transaction');
    const repository = manager.getRepository(Organization);
    const retainedFreeExpiry = resolveOriginalFreeExpiresAt(org);
    org.stripeSubscriptionId = sub.id;
    org.stripePriceId = sub.priceId;

    // `past_due` gets a dunning GRACE window instead of the old instant
    // drop to FREE: the customer's card bounced once and Stripe is still
    // retrying — yanking their screens immediately punishes a stale card
    // harder than a cancellation. The org keeps its paid plan/limits;
    // `pastDueSince` opens the countdown (only once per episode) and the
    // hourly BillingGraceService escalates emails and performs the local
    // downgrade once BILLING_DUNNING_GRACE_DAYS elapse without payment.
    if (sub.status === 'past_due') {
      if (org.pastDueSince === null) {
        org.pastDueSince = new Date();
      }
      try {
        await repository.save(org);
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'Failed to persist past-due grace state for org ' + org.id + ': ' + err.message,
          err.stack,
        );
        throw new InternalServerErrorException(
          'Failed to persist subscription state',
        );
      }
      this.logger.warn(
        'Org ' + org.id + ' subscription ' + sub.id +
          ' is past_due — keeping paid limits until ' +
          this.graceDeadlineFor(org.pastDueSince).toISOString() +
          ' (dunning grace)',
      );
      return;
    }

    // Only `active` / `trialing` subscriptions confer paid limits. An
    // `unpaid`, `incomplete`, `incomplete_expired` or `canceled` sub is
    // definitively not paying (Stripe has given up retrying, or checkout
    // never completed), so the org must drop to FREE limits immediately
    // rather than waiting for the eventual `customer.subscription.deleted`
    // event — otherwise an unpaid org keeps paid capacity for weeks.
    // (`past_due` is the retrying state and gets the grace window above.)
    // The sub id / price id are retained: if the customer settles the
    // invoice, Stripe fires another `customer.subscription.updated` with
    // `status: active` and this method re-applies the paid plan.
    if (sub.status !== 'active' && sub.status !== 'trialing') {
      org.plan = OrgPlan.FREE;
      org.screenAddonQuantity = 0;
      org.limits = defaultLimitsFor(OrgPlan.FREE);
      // Stopping paid hosting resumes only the original complimentary period.
      org.freeExpiresAt = retainedFreeExpiry;
      // The downgrade closes any open dunning episode: there's no paid
      // plan left to protect with a grace window.
      org.pastDueSince = null;
      org.dunningStage = 0;
      try {
        await repository.save(org);
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'Failed to downgrade org ' + org.id +
            ' to FREE for non-paying subscription: ' + err.message,
          err.stack,
        );
        throw new InternalServerErrorException(
          'Failed to persist subscription state',
        );
      }
      this.logger.warn(
        'Org ' + org.id + ' downgraded to FREE limits — subscription ' +
          sub.id + ' has non-paying status "' + sub.status + '"',
      );
      return;
    }

    // Active/trialing — payments are healthy again, so any open dunning
    // episode ends here (all three save paths below persist the clear).
    if (org.pastDueSince !== null || org.dunningStage !== 0) {
      this.logger.log(
        'Org ' + org.id + ' subscription back to "' + sub.status +
          '" — clearing dunning grace state',
      );
      org.pastDueSince = null;
      org.dunningStage = 0;
    }

    // CUSTOM tier: detected by the presence of the metered screen-unit line
    // item (NOT by the first price id, which could be another line). Limits
    // derive entirely from the purchased quantities — N screen-units grant N
    // screens + N×5 GB.
    const customScreenItem = this.customScreenPriceId
      ? sub.items.find((it) => it.priceId === this.customScreenPriceId)
      : undefined;
    if (customScreenItem) {
      org.plan = OrgPlan.CUSTOM;
      org.screenAddonQuantity = Math.max(0, customScreenItem.quantity);
      // Seats are removed (ADR-174): a subscription created before the
      // removal may still carry a legacy per-seat line item. IGNORE it —
      // log loudly for cleanup, never throw (the screens quantity above is
      // still valid, and refusing the event would desync the org).
      const legacyItems = sub.items.filter(
        (it) => it.priceId !== this.customScreenPriceId,
      );
      if (legacyItems.length > 0) {
        this.logger.warn(
          'Org ' + org.id + ' subscription ' + sub.id + ' carries ' +
            legacyItems.length +
            ' non-screen line item(s) (legacy seat add-on?) on price(s) [' +
            legacyItems.map((it) => String(it.priceId)).join(', ') +
            '] — ignoring them; seats were removed (ADR-174)',
        );
      }
      org.limits = effectiveLimitsFor(org);
      if (org.contentPurgeAt !== null) {
        this.logger.log(
          'Org ' + org.id + ' re-subscribed (custom) — cancelling pending content purge',
        );
        org.contentPurgeAt = null;
      }
      try {
        await repository.save(org);
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'Failed to apply custom subscription to org ' + org.id + ': ' + err.message,
          err.stack,
        );
        throw new InternalServerErrorException('Failed to persist subscription state');
      }
      this.logger.log(
        'Org ' + org.id + ' synced to CUSTOM (' + org.screenAddonQuantity +
          ' screens, sub ' + sub.id + ')',
      );
      return;
    }

    const plan = planFromPriceId(sub.priceId, this.envPrices, this.annualEnvPrices);
    // An ACTIVE/TRIALING subscription whose price doesn't map to any
    // configured plan is a server misconfiguration (missing/typo'd
    // BILLING_PRICE_* env, or a price created in Stripe but not wired
    // here) — NOT a downgrade signal. Silently writing FREE here would
    // strip a paying customer of the capacity they're being billed for.
    // So we log loudly for alerting and KEEP the org's current plan/limits
    // untouched; only genuinely non-paying statuses (handled above) or a
    // real subscription deletion downgrade an org.
    if (plan === BillingPlan.FREE) {
      this.logger.error(
        'Org ' + org.id + ' has an ' + sub.status + ' subscription (' + sub.id +
          ') on price "' + String(sub.priceId) +
          '" that maps to NO configured plan — refusing to downgrade a paying org. ' +
          'Check the BILLING_PRICE_* env vars. Keeping current plan ' + org.plan + '.',
      );
      // Still persist the refreshed sub/price ids captured above so the
      // record stays current; plan/limits/add-on are deliberately left as-is.
      try {
        await repository.save(org);
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'Failed to persist subscription ids for org ' + org.id +
            ' (unmapped active price): ' + err.message,
          err.stack,
        );
        throw new InternalServerErrorException(
          'Failed to persist subscription state',
        );
      }
      return;
    }
    org.plan = billingPlanToOrgPlan(plan);
    // Named tiers (Starter/Professional) are fixed bundles — no per-screen
    // add-on. Retain the original complimentary deadline; paid access ignores it.
    org.screenAddonQuantity = 0;
    org.limits = effectiveLimitsFor(org);
    // Active subscription → cancel any pending retention countdown.
    // (If content was already purged, contentPurgedAt stays as history;
    // the org just resumes with an empty workspace.)
    if (org.contentPurgeAt !== null) {
      this.logger.log(
        'Org ' + org.id + ' re-subscribed — cancelling pending content purge',
      );
      org.contentPurgeAt = null;
    }
    try {
      await repository.save(org);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to apply subscription to org ' + org.id + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to persist subscription state');
    }
    this.logger.log(
      'Org ' + org.id + ' synced to plan ' + plan + ' (sub ' + sub.id + ', price ' +
        String(sub.priceId) + ')',
    );
  }

  // ---- Dunning helpers (shared with BillingGraceService) ----

  /**
   * Send one TRANSACTIONAL billing notice to every active OWNER of the org.
   * Routed through `LifecycleService.send` so the per-(user, campaignKey)
   * ledger makes each notice fire-once even across webhook re-deliveries
   * and overlapping sweeps; `campaignKey` should embed the episode epoch so
   * a future episode re-fires. Best-effort: a send failure is logged inside
   * LifecycleService and never thrown to the caller.
   */
  async notifyOwners(
    org: Organization,
    campaignKey: string,
    template: (ctx: EmailContext) => RenderedEmail,
    extras: Partial<EmailContext> = {},
  ): Promise<number> {
    let owners: Membership[];
    try {
      owners = await this.memberRepo.find({
        where: { organizationId: org.id, role: OrgRole.OWNER, isActive: true },
        relations: ['user'],
      });
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to load owners of org ' + org.id + ' for billing notice "' +
          campaignKey + '": ' + err.message,
        err.stack,
      );
      return 0;
    }
    const users = owners
      .map((m) => m.user)
      .filter((u): u is User => u !== null && u !== undefined && Boolean(u.email));
    let sent = 0;
    for (const user of users) {
      const ctx = this.lifecycle.buildContext(user, { orgName: org.name, ...extras });
      const dispatched = await this.lifecycle.send(
        user,
        {
          key: campaignKey,
          category: EmailPreferenceCategory.LIFECYCLE,
          transactional: true,
        },
        template(ctx),
      );
      if (dispatched) sent += 1;
    }
    if (sent > 0) {
      this.logger.log(
        'Billing notice "' + campaignKey + '" sent to ' + sent + ' owner(s) of org ' + org.id,
      );
    }
    return sent;
  }

  /**
   * Local downgrade to FREE once the dunning grace window lapses without
   * payment. Mirrors `onSubscriptionDeleted`'s field resets EXCEPT:
   *  - `stripeSubscriptionId` / `stripePriceId` are KEPT — the Stripe
   *    subscription still exists (Stripe keeps retrying), so a late
   *    payment fires `customer.subscription.updated: active` and
   *    `applySubscriptionToOrg` restores the paid plan automatically.
   *  - the content-purge countdown is NOT started — that belongs to a real
   *    subscription deletion, not a recoverable payment lapse.
   * Also closes the dunning episode (clears `pastDueSince`/`dunningStage`).
   */
  async downgradeToFreeForDunning(org: Organization): Promise<Organization> {
    try {
      const saved = await this.orgRepo.manager.transaction(async manager => {
        const repository = manager.getRepository(Organization);
        const fresh = await repository.findOne({ where: { id: org.id }, lock: { mode: 'pessimistic_write' } });
        if (!fresh || !org.pastDueSince || !fresh.pastDueSince
          || fresh.stripeCustomerId !== org.stripeCustomerId
          || fresh.stripeSubscriptionId !== org.stripeSubscriptionId
          || fresh.pastDueSince.getTime() !== org.pastDueSince.getTime()) {
          throw new ConflictException('Dunning episode changed');
        }
        fresh.freeExpiresAt = resolveOriginalFreeExpiresAt(fresh);
        fresh.plan = OrgPlan.FREE;
        fresh.screenAddonQuantity = 0;
        fresh.limits = defaultLimitsFor(OrgPlan.FREE);
        fresh.pastDueSince = null;
        fresh.dunningStage = 0;
        return repository.save(fresh);
      });
      this.logger.warn(
        'Org ' + org.id + ' downgraded to FREE — dunning grace window lapsed without payment',
      );
      return saved;
    } catch (error: unknown) {
      if (error instanceof ConflictException) throw error;
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to downgrade org ' + org.id + ' after dunning grace: ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to downgrade organization');
    }
  }

  // ---- Internals ----

  private async requireOrg(orgId: string): Promise<Organization> {
    const org = await this.orgRepo.findOne({ where: { id: orgId } });
    if (!org) {
      throw new NotFoundException('Organization ' + orgId + ' not found');
    }
    return org;
  }

  private async orgByCustomer(customerId: string, manager?: EntityManager): Promise<Organization | null> {
    return (manager ? manager.getRepository(Organization) : this.orgRepo).findOne({ where: { stripeCustomerId: customerId } });
  }
}

/**
 * Human date for English billing emails ("12 June 2026"). Email copy is
 * English-only today (matching every other lifecycle template), so a fixed
 * `en` locale is deliberate.
 */
export function formatEmailDate(date: Date): string {
  return new Intl.DateTimeFormat('en', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(date);
}
