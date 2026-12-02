import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import Stripe from 'stripe';
import { Agent, fetch as dunningFetch, Response, type RequestInit } from 'undici';
import type { EnvConfig } from '../../config/app.config';

/**
 * Thin wrapper over the Stripe SDK that also supports a deterministic STUB
 * mode for local dev and smoke tests. When `BILLING_STUB_MODE=true` no
 * network calls are made — every method returns a canned response that
 * mirrors the shape real Stripe would send.
 *
 * The shape of these responses matches what `BillingService` consumes, NOT
 * the full Stripe type surface — we deliberately narrow to the fields we
 * actually touch so the stub stays small.
 */

export type CheckoutMode = 'subscription' | 'payment' | 'setup';

export interface CheckoutSessionResult {
  id: string;
  url: string;
  priceId: string;
  customerId: string;
}

export interface PortalSessionResult {
  id: string;
  url: string;
}

export interface SubscriptionItemSummary {
  id: string;
  priceId: string;
  quantity: number;
}

export interface SubscriptionSummary {
  id: string;
  status: Stripe.Subscription.Status;
  currentPeriodEnd: number;
  cancelAtPeriodEnd: boolean;
  priceId: string | null;
  customerId: string;
  items: SubscriptionItemSummary[];
}

/** Internal current-provider read; no claims about historical webhook ordering. */
export interface DunningSubscriptionSnapshot {
  subscriptionId: string;
  customerId: string;
  status: Stripe.Subscription.Status;
  collectionMethod: 'charge_automatically' | 'send_invoice';
  latestInvoice: {
    id: string;
    status: Stripe.Invoice.Status | null;
    paid: boolean;
    paymentIntentStatus: Stripe.PaymentIntent.Status | null;
  } | null;
}

export interface DunningSubscriptionReadOptions {
  signal: AbortSignal;
  timeoutMs: number;
  maxConcurrentReads: number;
}

export type CurrentSubscriptionSnapshot = DunningSubscriptionSnapshot & { subscription: SubscriptionSummary };

type BoundedSubscriptionReadResult<T extends DunningSubscriptionSnapshot> =
  | { state: 'received'; snapshot: T; closed: true }
  | { state: 'failed' | 'aborted'; closed: boolean };

export type DunningSubscriptionReadResult = BoundedSubscriptionReadResult<DunningSubscriptionSnapshot>;
export type CurrentSubscriptionReadResult = BoundedSubscriptionReadResult<CurrentSubscriptionSnapshot>;

interface DunningReadWork {
  controller: AbortController;
  settled: Promise<DunningSubscriptionReadResult>;
}

const DUNNING_READ_MAX_BYTES = 128 * 1024;
const DUNNING_READ_CLOSE_MS = 1_000;
// Operational parsing/memory bound, never a commercial entitlement or item quota.
const CURRENT_SUBSCRIPTION_MAX_ITEMS = 100;
const CURRENT_SUBSCRIPTION_MAX_PERIOD_SECONDS = 8_640_000_000_000;
const DUNNING_STATUSES: readonly Stripe.Subscription.Status[] = [
  'active', 'canceled', 'incomplete', 'incomplete_expired', 'past_due', 'paused', 'trialing', 'unpaid',
];
const DUNNING_INVOICE_STATUSES: readonly Stripe.Invoice.Status[] = ['draft', 'open', 'paid', 'uncollectible', 'void'];
const DUNNING_PAYMENT_STATUSES: readonly Stripe.PaymentIntent.Status[] = [
  'canceled', 'processing', 'requires_action', 'requires_capture', 'requires_confirmation', 'requires_payment_method', 'succeeded',
];

export interface InvoiceSummary {
  id: string;
  stripeInvoiceId: string;
  number: string | null;
  amountDue: number;
  amountPaid: number;
  currency: string;
  status: string;
  created: number;
  hostedInvoiceUrl: string | null;
  invoicePdfUrl: string | null;
}

export interface WebhookEventResult {
  id: string;
  type: string;
  data: { object: Record<string, unknown> };
}

export interface StubEventInput {
  type: string;
  id?: string;
  data?: Record<string, unknown>;
}

@Injectable()
export class StripeService implements OnModuleDestroy {
  private readonly logger = new Logger(StripeService.name);
  private readonly client: Stripe | null;
  readonly stubMode: boolean;
  /** True when NODE_ENV=production — gates the stub-billing warnings. */
  private readonly isProd: boolean;
  private readonly webhookSecret: string;
  private readonly dunningSecret: string | null;
  private readonly dunningReads = new Set<DunningReadWork>();
  private dunningStopping = false;
  private dunningClosureFailed = false;

  /**
   * In-memory subscription state. Only used in stub mode so the smoke test
   * can round-trip through updateSubscription / cancelSubscription and
   * observe the change on subsequent retrieve() calls.
   */
  private readonly stubSubs = new Map<string, SubscriptionSummary>();
  private readonly stubInvoices = new Map<string, InvoiceSummary[]>();

  constructor(private readonly config: ConfigService<EnvConfig, true>) {
    this.stubMode = this.config.get('BILLING_STUB_MODE', { infer: true });
    const secretKey = this.config.get('STRIPE_SECRET_KEY', { infer: true });
    this.dunningSecret = this.stubMode ? null : secretKey ?? null;
    this.webhookSecret = this.config.get('STRIPE_WEBHOOK_SECRET', { infer: true }) ?? '';
    this.isProd = this.config.get('NODE_ENV', { infer: true }) === 'production';
    const allowStubInProd = this.config.get('BILLING_ALLOW_STUB_IN_PROD', {
      infer: true,
    });

    if (this.stubMode) {
      // Fail-fast: BILLING_STUB_MODE defaults to 'true', so a production
      // deploy that forgets to configure Stripe would otherwise charge no
      // one while appearing to work. Refuse to boot unless stubbed billing
      // is explicitly acknowledged for production.
      if (this.isProd && !allowStubInProd) {
        throw new InternalServerErrorException(
          'Refusing to start: billing is in STUB mode (BILLING_STUB_MODE=true, the default) ' +
            'while NODE_ENV=production — no customer would ever be charged. ' +
            'Set BILLING_STUB_MODE=false and STRIPE_SECRET_KEY to bill real customers, ' +
            'or set BILLING_ALLOW_STUB_IN_PROD=true to deliberately run stubbed (no-charge) billing in production.',
        );
      }
      this.client = null;
      const msg =
        'StripeService running in STUB mode — no Stripe API calls will be made; no customer will be charged.';
      // Loud in prod (acknowledged stub), quiet info in dev/test (the norm).
      if (this.isProd) this.logger.error(msg + ' [BILLING_ALLOW_STUB_IN_PROD=true]');
      else this.logger.warn(msg);
    } else {
      if (!secretKey) {
        throw new InternalServerErrorException(
          'STRIPE_SECRET_KEY is required when BILLING_STUB_MODE=false',
        );
      }
      this.client = new Stripe(secretKey, { apiVersion: '2023-10-16' });
    }
  }

  /** Canonical GET only. Existing Stripe client and all existing methods are untouched. */
  readDunningSubscription(subId: string, options: DunningSubscriptionReadOptions): Promise<DunningSubscriptionReadResult> {
    return this.readBoundedSubscription(subId, options, (value, id) => this.parseDunningSubscription(value, id));
  }

  /** Same owned request and lifecycle, with the complete legacy summary fields. */
  readCurrentSubscription(subId: string, options: DunningSubscriptionReadOptions): Promise<CurrentSubscriptionReadResult> {
    return this.readBoundedSubscription(subId, options, (value, id) => this.parseCurrentSubscription(value, id));
  }

  private async readBoundedSubscription<T extends DunningSubscriptionSnapshot>(subId: string, options: DunningSubscriptionReadOptions,
    parse: (value: unknown, id: string) => T | null): Promise<BoundedSubscriptionReadResult<T>> {
    if (this.dunningStopping || options.signal.aborted) return { state: 'aborted', closed: true };
    if (!this.dunningSecret || !this.dunningId(subId, 'sub') || !Number.isSafeInteger(options.timeoutMs)
      || options.timeoutMs < 100 || options.timeoutMs > 30_000 || !Number.isSafeInteger(options.maxConcurrentReads)
      || options.maxConcurrentReads < 1 || options.maxConcurrentReads > 16 || this.dunningReads.size >= options.maxConcurrentReads) {
      return { state: 'failed', closed: true };
    }
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    options.signal.addEventListener('abort', abort, { once: true });
    if (options.signal.aborted) abort();
    const timer = setTimeout(abort, options.timeoutMs); timer.unref();
    const settled = this.performDunningRead(subId, options.timeoutMs, controller.signal, parse)
      .catch((): BoundedSubscriptionReadResult<T> => ({ state: 'failed', closed: false }));
    const active = { controller, settled }; this.dunningReads.add(active);
    try {
      const result = await settled;
      if (!result.closed) { this.dunningStopping = true; this.dunningClosureFailed = true; }
      if (result.state !== 'received') this.logger.warn('Bounded current-subscription read ended as ' + result.state);
      return result;
    } finally {
      clearTimeout(timer); options.signal.removeEventListener('abort', abort); this.dunningReads.delete(active);
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.dunningStopping = true;
    const active = [...this.dunningReads]; for (const read of active) read.controller.abort();
    const work = Promise.all(active.map(read => read.settled)).then(results => {
      if (results.some(result => !result.closed)) this.dunningClosureFailed = true;
    });
    if (!await this.confirmDunningClose(work, DUNNING_READ_CLOSE_MS * 2) || this.dunningClosureFailed) {
      const message = 'Current-subscription read shutdown closure is unconfirmed';
      this.logger.error(message, new Error(message).stack); throw new ServiceUnavailableException(message);
    }
  }

  private async performDunningRead<T extends DunningSubscriptionSnapshot>(subId: string, timeoutMs: number, signal: AbortSignal,
    parse: (value: unknown, id: string) => T | null): Promise<BoundedSubscriptionReadResult<T>> {
    const agent = new Agent({ connect: { timeout: timeoutMs }, headersTimeout: timeoutMs, bodyTimeout: timeoutMs,
      maxHeaderSize: 16 * 1024 });
    let calls = 0;
    const fetchOnce = async (url: string, init?: RequestInit): Promise<Response> => {
      const destination = new URL(url);
      if (signal.aborted || ++calls !== 1 || destination.origin !== 'https://api.stripe.com'
        || destination.pathname !== '/v1/subscriptions/' + subId || destination.username || destination.password
        || destination.hash || init?.method !== 'GET') throw new Error('Current-subscription request refused');
      const response = await dunningFetch(url, { ...init, method: 'GET', redirect: 'error', signal, dispatcher: agent })
        .catch(() => { throw new Error('Current-subscription request failed'); });
      if (!response.body || response.status < 200 || response.status >= 300) {
        await response.body?.cancel(); throw new Error('Current-subscription response refused');
      }
      const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
      try {
        for (;;) {
          const part = await reader.read(); if (part.done) break;
          size += part.value.byteLength;
          if (size > DUNNING_READ_MAX_BYTES) throw new Error('Current-subscription response exceeds limit');
          chunks.push(part.value);
        }
        if (signal.aborted) throw new Error('Current-subscription read aborted');
        // SDK parsing is performed on capped, already-buffered bytes. Its own
        // fetch timeout otherwise ends at headers and would not bound this body.
        return new Response(Buffer.concat(chunks), { status: response.status, headers: { 'content-type': 'application/json' } });
      } catch {
        // Do not propagate ECONNRESET/EPIPE: pinned SDK retries those once even
        // with maxNetworkRetries=0. This seam owns its sole network attempt.
        throw new Error('Current-subscription response failed');
      } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
    };
    const sdk = new Stripe(this.dunningSecret ?? '', { apiVersion: '2023-10-16', maxNetworkRetries: 0, timeout: timeoutMs,
      telemetry: false, httpClient: Stripe.createFetchHttpClient(fetchOnce) });
    // Pinned stripe-node14.25 probes `uname -a` in its optional diagnostic
    // header. Replace that method on THIS owned client only: no shell/OS probe,
    // shared-client mutation, or change to SDK auth/request/response handling.
    const diagnostics = sdk as unknown as { getClientUserAgent?: unknown };
    if (typeof diagnostics.getClientUserAgent !== 'function') {
      return { state: 'failed', closed: await this.confirmDunningClose(agent.destroy()) };
    }
    diagnostics.getClientUserAgent = (callback: (value: string) => void): void => {
      callback(JSON.stringify({ sdk: 'stripe-node', version: '14.25.0', integration: 'vewport-dunning-read' }));
    };
    const work = sdk.subscriptions.retrieve(subId, { expand: ['latest_invoice.payment_intent'] }, { timeout: timeoutMs, maxNetworkRetries: 0 })
      .then(value => parse(value, subId), () => null);
    let abort: (() => void) | undefined;
    let snapshot: T | null = null;
    try {
      snapshot = await Promise.race([work, new Promise<null>(resolve => {
        abort = () => resolve(null); signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort();
      })]);
    } finally { if (abort) signal.removeEventListener('abort', abort); }
    const closed = await this.confirmDunningClose(Promise.all([agent.destroy(), work]));
    if (snapshot && closed && !signal.aborted) return { state: 'received', snapshot, closed: true };
    return { state: signal.aborted ? 'aborted' : 'failed', closed };
  }

  private parseDunningSubscription(value: unknown, requestedId: string): DunningSubscriptionSnapshot | null {
    if (!this.dunningObject(value) || value.object !== 'subscription' || value.id !== requestedId
      || typeof value.status !== 'string' || !DUNNING_STATUSES.includes(value.status as Stripe.Subscription.Status)
      || value.collection_method !== 'charge_automatically' && value.collection_method !== 'send_invoice') return null;
    const customerId = this.dunningReference(value.customer, 'cus'); if (!customerId) return null;
    const snapshot: DunningSubscriptionSnapshot = { subscriptionId: requestedId, customerId,
      status: value.status as Stripe.Subscription.Status, collectionMethod: value.collection_method, latestInvoice: null };
    if (value.latest_invoice === null) return snapshot;
    const invoice = value.latest_invoice;
    if (!this.dunningObject(invoice) || invoice.object !== 'invoice' || !this.dunningId(invoice.id, 'in')
      || this.dunningReference(invoice.customer, 'cus') !== customerId || this.dunningReference(invoice.subscription, 'sub') !== requestedId
      || invoice.status !== null && (typeof invoice.status !== 'string' || !DUNNING_INVOICE_STATUSES.includes(invoice.status as Stripe.Invoice.Status))
      || typeof invoice.paid !== 'boolean') return null;
    let paymentIntentStatus: Stripe.PaymentIntent.Status | null = null;
    if (invoice.payment_intent !== null && invoice.payment_intent !== undefined) {
      if (typeof invoice.payment_intent === 'string') { if (!this.dunningId(invoice.payment_intent, 'pi')) return null; }
      else {
        const intent = invoice.payment_intent;
        if (!this.dunningObject(intent) || intent.object !== 'payment_intent' || !this.dunningId(intent.id, 'pi')
          || typeof intent.status !== 'string' || !DUNNING_PAYMENT_STATUSES.includes(intent.status as Stripe.PaymentIntent.Status)) return null;
        paymentIntentStatus = intent.status as Stripe.PaymentIntent.Status;
      }
    }
    snapshot.latestInvoice = { id: invoice.id, status: invoice.status as Stripe.Invoice.Status | null, paid: invoice.paid, paymentIntentStatus };
    return snapshot;
  }

  private parseCurrentSubscription(value: unknown, requestedId: string): CurrentSubscriptionSnapshot | null {
    const standing = this.parseDunningSubscription(value, requestedId);
    if (!standing || !this.dunningObject(value) || typeof value.current_period_end !== 'number' || !Number.isSafeInteger(value.current_period_end)
      || value.current_period_end < 0
      || value.current_period_end > CURRENT_SUBSCRIPTION_MAX_PERIOD_SECONDS || typeof value.cancel_at_period_end !== 'boolean'
      || !this.dunningObject(value.items) || value.items.object !== 'list' || value.items.has_more !== false
      || !Array.isArray(value.items.data) || value.items.data.length > CURRENT_SUBSCRIPTION_MAX_ITEMS) return null;
    const items: SubscriptionItemSummary[] = []; const seen = new Set<string>();
    const rawItems: unknown[] = value.items.data;
    for (const item of rawItems) {
      if (!this.dunningObject(item) || item.object !== 'subscription_item' || !this.dunningId(item.id, 'si') || seen.has(item.id)
        || !this.dunningObject(item.price) || item.price.object !== 'price' || typeof item.price.id !== 'string'
        || !/^[A-Za-z0-9_-]{1,255}$/.test(item.price.id)) return null;
      if (item.subscription !== undefined && this.dunningReference(item.subscription, 'sub') !== requestedId) return null;
      const quantity = item.quantity === undefined ? 1 : item.quantity;
      if (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 0) return null;
      seen.add(item.id); items.push({ id: item.id, priceId: item.price.id, quantity });
    }
    return { ...standing, subscription: { id: standing.subscriptionId, customerId: standing.customerId, status: standing.status,
      currentPeriodEnd: value.current_period_end, cancelAtPeriodEnd: value.cancel_at_period_end, priceId: items[0]?.priceId ?? null, items } };
  }

  private dunningObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }
  private dunningId(value: unknown, prefix: string): value is string {
    return typeof value === 'string' && value.length <= 255 && new RegExp('^' + prefix + '_[A-Za-z0-9_]+$').test(value);
  }
  private dunningReference(value: unknown, prefix: string): string | null {
    const id = this.dunningObject(value) ? value.id : value; return this.dunningId(id, prefix) ? id : null;
  }
  private async confirmDunningClose(work: Promise<unknown>, timeoutMs = DUNNING_READ_CLOSE_MS): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    try { return await Promise.race([work.then(() => true, () => false), new Promise<boolean>(resolve => {
      timer = setTimeout(() => resolve(false), timeoutMs); timer.unref();
    })]); } finally { if (timer) clearTimeout(timer); }
  }

  private requireClient(): Stripe {
    if (!this.client) {
      throw new InternalServerErrorException(
        'Stripe client not initialized (stub mode or missing secret)',
      );
    }
    return this.client;
  }

  /**
   * Warn that a billing operation returned a fake result. Loud in production
   * (where stub billing means real customers are not being charged), silent
   * in dev/test where stub mode is the normal, expected path — so dev logs
   * stay clean while a misconfigured prod surfaces every stubbed money path.
   */
  private stubWarn(operation: string): void {
    if (this.isProd) {
      this.logger.warn(
        'Billing STUB in production: ' +
          operation +
          ' returned a fake result — no real Stripe call was made.',
      );
    }
  }

  // ---- Customers ----

  async createCustomer(params: {
    email?: string;
    name?: string;
    metadata?: Record<string, string>;
  }): Promise<{ id: string }> {
    if (this.stubMode) {
      return { id: 'cus_stub_' + randomUUID() };
    }
    try {
      const cust = await this.requireClient().customers.create({
        email: params.email,
        name: params.name,
        metadata: params.metadata,
      });
      return { id: cust.id };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('Stripe createCustomer failed: ' + err.message, err.stack);
      throw new InternalServerErrorException('Failed to create Stripe customer');
    }
  }

  // ---- Checkout ----

  async createCheckoutSession(
    customerId: string,
    priceId: string,
    mode: CheckoutMode,
    successUrl: string,
    cancelUrl: string,
  ): Promise<CheckoutSessionResult> {
    if (this.stubMode) {
      this.stubWarn('createCheckoutSession');
      const id = 'cs_stub_' + randomUUID();
      return {
        id,
        url: 'https://stub.checkout/' + encodeURIComponent(priceId) + '?session=' + id,
        priceId,
        customerId,
      };
    }
    try {
      const session = await this.requireClient().checkout.sessions.create({
        customer: customerId,
        mode,
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: successUrl,
        cancel_url: cancelUrl,
      });
      if (!session.url) {
        throw new InternalServerErrorException('Stripe returned a checkout session without a URL');
      }
      return {
        id: session.id,
        url: session.url,
        priceId,
        customerId,
      };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('Stripe createCheckoutSession failed: ' + err.message, err.stack);
      throw new InternalServerErrorException('Failed to create Stripe checkout session');
    }
  }

  /**
   * Create a subscription checkout with multiple quantity-priced line items —
   * used by the Custom tier (N × screen-unit). The returned `priceId` is the
   * first (screen-unit) line, which is how the webhook later recognizes the
   * subscription as CUSTOM.
   */
  async createMultiLineCheckoutSession(
    customerId: string,
    lineItems: Array<{ priceId: string; quantity: number }>,
    mode: CheckoutMode,
    successUrl: string,
    cancelUrl: string,
  ): Promise<CheckoutSessionResult> {
    const primaryPriceId = lineItems[0]?.priceId ?? '';
    if (this.stubMode) {
      this.stubWarn('createMultiLineCheckoutSession');
      const id = 'cs_stub_' + randomUUID();
      return {
        id,
        url:
          'https://stub.checkout/' +
          encodeURIComponent(primaryPriceId) +
          '?session=' +
          id,
        priceId: primaryPriceId,
        customerId,
      };
    }
    try {
      const session = await this.requireClient().checkout.sessions.create({
        customer: customerId,
        mode,
        line_items: lineItems.map((li) => ({
          price: li.priceId,
          quantity: li.quantity,
        })),
        success_url: successUrl,
        cancel_url: cancelUrl,
      });
      if (!session.url) {
        throw new InternalServerErrorException(
          'Stripe returned a checkout session without a URL',
        );
      }
      return { id: session.id, url: session.url, priceId: primaryPriceId, customerId };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Stripe createMultiLineCheckoutSession failed: ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to create Stripe checkout session',
      );
    }
  }

  // ---- Portal ----

  async createPortalSession(
    customerId: string,
    returnUrl: string,
  ): Promise<PortalSessionResult> {
    if (this.stubMode) {
      this.stubWarn('createPortalSession');
      const id = 'bps_stub_' + randomUUID();
      return {
        id,
        url: 'https://stub.portal/' + encodeURIComponent(customerId) + '?return=' +
          encodeURIComponent(returnUrl),
      };
    }
    try {
      const session = await this.requireClient().billingPortal.sessions.create({
        customer: customerId,
        return_url: returnUrl,
      });
      return { id: session.id, url: session.url };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('Stripe createPortalSession failed: ' + err.message, err.stack);
      throw new InternalServerErrorException('Failed to create Stripe portal session');
    }
  }

  // ---- Subscriptions ----

  async retrieveSubscription(subId: string): Promise<SubscriptionSummary> {
    if (this.stubMode) {
      const existing = this.stubSubs.get(subId);
      if (existing) return existing;
      // Default: a freshly-paid monthly sub 30 days out, 1 item.
      const now = Math.floor(Date.now() / 1000);
      const stub: SubscriptionSummary = {
        id: subId,
        status: 'active',
        currentPeriodEnd: now + 30 * 24 * 60 * 60,
        cancelAtPeriodEnd: false,
        priceId: 'price_stub_starter',
        customerId: 'cus_stub_default',
        items: [
          { id: 'si_stub_' + randomUUID(), priceId: 'price_stub_starter', quantity: 1 },
        ],
      };
      this.stubSubs.set(subId, stub);
      return stub;
    }
    try {
      const sub = await this.requireClient().subscriptions.retrieve(subId);
      return this.summarizeSubscription(sub);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('Stripe retrieveSubscription failed: ' + err.message, err.stack);
      throw new InternalServerErrorException('Failed to retrieve Stripe subscription');
    }
  }

  async cancelSubscription(subId: string): Promise<SubscriptionSummary> {
    if (this.stubMode) {
      this.stubWarn('cancelSubscription');
      const current = this.stubSubs.get(subId) ?? (await this.retrieveSubscription(subId));
      const updated: SubscriptionSummary = { ...current, status: 'canceled', cancelAtPeriodEnd: true };
      this.stubSubs.set(subId, updated);
      return updated;
    }
    try {
      const sub = await this.requireClient().subscriptions.cancel(subId);
      return this.summarizeSubscription(sub);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('Stripe cancelSubscription failed: ' + err.message, err.stack);
      throw new InternalServerErrorException('Failed to cancel Stripe subscription');
    }
  }

  async updateSubscription(subId: string, newPriceId: string): Promise<SubscriptionSummary> {
    if (this.stubMode) {
      this.stubWarn('updateSubscription');
      const current = this.stubSubs.get(subId) ?? (await this.retrieveSubscription(subId));
      const updated: SubscriptionSummary = {
        ...current,
        priceId: newPriceId,
        items: current.items.map((it, idx) =>
          idx === 0 ? { ...it, priceId: newPriceId } : it,
        ),
      };
      this.stubSubs.set(subId, updated);
      return updated;
    }
    try {
      const sub = await this.requireClient().subscriptions.retrieve(subId);
      const firstItem = sub.items.data[0];
      if (!firstItem) {
        throw new InternalServerErrorException('Stripe subscription has no items to update');
      }
      const updated = await this.requireClient().subscriptions.update(subId, {
        items: [{ id: firstItem.id, price: newPriceId }],
        proration_behavior: 'create_prorations',
      });
      return this.summarizeSubscription(updated);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('Stripe updateSubscription failed: ' + err.message, err.stack);
      throw new InternalServerErrorException('Failed to update Stripe subscription');
    }
  }

  /**
   * Create or adjust an add-on subscription item. In stub mode mutates the
   * in-memory record so the smoke test can read back the new quantity.
   */
  async createOrUpdateAddon(
    subId: string,
    addonPriceId: string,
    quantity: number,
  ): Promise<SubscriptionSummary> {
    if (this.stubMode) {
      this.stubWarn('createOrUpdateAddon');
      const current = this.stubSubs.get(subId) ?? (await this.retrieveSubscription(subId));
      const existing = current.items.find((it) => it.priceId === addonPriceId);
      let items: SubscriptionItemSummary[];
      if (existing) {
        items = current.items
          .map((it) =>
            it.priceId === addonPriceId ? { ...it, quantity } : it,
          )
          .filter((it) => it.quantity > 0 || it.priceId !== addonPriceId);
      } else if (quantity > 0) {
        items = [
          ...current.items,
          { id: 'si_stub_' + randomUUID(), priceId: addonPriceId, quantity },
        ];
      } else {
        items = current.items;
      }
      const updated: SubscriptionSummary = { ...current, items };
      this.stubSubs.set(subId, updated);
      return updated;
    }
    try {
      const sub = await this.requireClient().subscriptions.retrieve(subId);
      const existing = sub.items.data.find((it) => it.price?.id === addonPriceId);
      if (existing) {
        if (quantity <= 0) {
          await this.requireClient().subscriptionItems.del(existing.id);
        } else {
          await this.requireClient().subscriptionItems.update(existing.id, {
            quantity,
            proration_behavior: 'create_prorations',
          });
        }
      } else if (quantity > 0) {
        await this.requireClient().subscriptionItems.create({
          subscription: subId,
          price: addonPriceId,
          quantity,
          proration_behavior: 'create_prorations',
        });
      }
      const refreshed = await this.requireClient().subscriptions.retrieve(subId);
      return this.summarizeSubscription(refreshed);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('Stripe createOrUpdateAddon failed: ' + err.message, err.stack);
      throw new InternalServerErrorException('Failed to update add-on subscription item');
    }
  }

  // ---- Invoices ----

  async listInvoices(customerId: string, limit: number): Promise<InvoiceSummary[]> {
    if (this.stubMode) {
      const existing = this.stubInvoices.get(customerId);
      if (existing) return existing;
      const now = Math.floor(Date.now() / 1000);
      // BUG FIX (invoice download failing on "paid" stub invoices): these
      // fake URLs pointed at a `stub.invoice` host that has never resolved
      // on the public internet — every click of the dashboard's Download
      // link 404/DNS-failed, for ANY account (member or admin), because
      // there is genuinely no PDF behind a stub invoice. `null` is the
      // honest value here: `BillingInvoice.invoicePdfUrl`/`hostedInvoiceUrl`
      // are already typed nullable and the web `InvoiceTable` already
      // renders a "Not available yet" state for `null` instead of a dead
      // link (see apps/web/src/components/billing/invoice-table.tsx).
      const fake: InvoiceSummary[] = [
        {
          id: 'in_stub_' + randomUUID(),
          stripeInvoiceId: 'in_stub_' + randomUUID(),
          number: 'STUB-0001',
          amountDue: 0,
          amountPaid: 2900,
          currency: 'usd',
          status: 'paid',
          created: now - 60 * 60,
          hostedInvoiceUrl: null,
          invoicePdfUrl: null,
        },
      ];
      this.stubInvoices.set(customerId, fake);
      return fake;
    }
    try {
      const list = await this.requireClient().invoices.list({
        customer: customerId,
        limit: Math.max(1, Math.min(100, limit)),
      });
      return list.data.map((inv) => this.summarizeInvoice(inv));
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('Stripe listInvoices failed: ' + err.message, err.stack);
      throw new InternalServerErrorException('Failed to list Stripe invoices');
    }
  }

  // ---- Webhooks ----

  /**
   * Verifies the Stripe signature (real mode) or accepts the stub header
   * path (stub mode). Throws BadRequestException on verification failure
   * so the controller can return 400 without leaking details.
   */
  constructWebhookEvent(
    rawBody: Buffer,
    signature: string | undefined,
    stubEventTypeHeader?: string,
  ): WebhookEventResult {
    if (this.stubMode) {
      // SECURITY: the stub path accepts an UNSIGNED event keyed only on the
      // X-Stub-Event-Type header — anyone who can reach /billing/webhook
      // could forge a plan-change. That is fine for local dev/test, but in
      // production it is a billing-integrity hole. BILLING_ALLOW_STUB_IN_PROD
      // means "run stubbed (no-charge) billing" ONLY — it must NEVER widen
      // to "accept forgeable webhooks". So in production we refuse the stub
      // path outright, regardless of that flag. A real Stripe webhook must
      // be configured (BILLING_STUB_MODE=false + STRIPE_WEBHOOK_SECRET) to
      // process billing events in prod.
      if (this.isProd) {
        this.logger.error(
          'Rejected stub billing webhook in production: the X-Stub-Event-Type ' +
            'path accepts unsigned events and is disabled when NODE_ENV=production. ' +
            'Configure a real Stripe webhook (BILLING_STUB_MODE=false + STRIPE_WEBHOOK_SECRET) to process billing events.',
        );
        throw new BadRequestException(
          'Stub billing webhooks are not accepted in production',
        );
      }
      // In stub mode we use X-Stub-Event-Type instead of real sig. The raw
      // body is a plain JSON payload — we parse it as the event data.
      if (!stubEventTypeHeader) {
        throw new BadRequestException('X-Stub-Event-Type header required in stub mode');
      }
      let parsed: StubEventInput;
      try {
        parsed = JSON.parse(rawBody.toString('utf8')) as StubEventInput;
      } catch {
        throw new BadRequestException('Malformed JSON in stub webhook payload');
      }
      const id = parsed.id ?? 'evt_stub_' + randomUUID();
      return {
        id,
        type: stubEventTypeHeader,
        data: { object: (parsed.data ?? {}) as Record<string, unknown> },
      };
    }
    if (!signature) {
      throw new BadRequestException('Stripe-Signature header missing');
    }
    if (!this.webhookSecret) {
      throw new InternalServerErrorException('STRIPE_WEBHOOK_SECRET not configured');
    }
    try {
      const event = this.requireClient().webhooks.constructEvent(
        rawBody,
        signature,
        this.webhookSecret,
      );
      return {
        id: event.id,
        type: event.type,
        data: { object: event.data.object as unknown as Record<string, unknown> },
      };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn('Stripe webhook signature verification failed: ' + err.message);
      throw new BadRequestException('Invalid Stripe signature');
    }
  }

  private summarizeSubscription(sub: Stripe.Subscription): SubscriptionSummary {
    const firstItem = sub.items.data[0];
    const firstPriceId = firstItem?.price?.id ?? null;
    const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
    return {
      id: sub.id,
      status: sub.status,
      currentPeriodEnd: sub.current_period_end,
      cancelAtPeriodEnd: sub.cancel_at_period_end,
      priceId: firstPriceId,
      customerId,
      items: sub.items.data.map((it) => ({
        id: it.id,
        priceId: it.price?.id ?? '',
        quantity: it.quantity ?? 1,
      })),
    };
  }

  private summarizeInvoice(inv: Stripe.Invoice): InvoiceSummary {
    return {
      id: inv.id,
      stripeInvoiceId: inv.id,
      number: inv.number ?? null,
      amountDue: inv.amount_due,
      amountPaid: inv.amount_paid,
      currency: inv.currency,
      status: inv.status ?? 'draft',
      created: inv.created,
      hostedInvoiceUrl: inv.hosted_invoice_url ?? null,
      invoicePdfUrl: inv.invoice_pdf ?? null,
    };
  }
}
