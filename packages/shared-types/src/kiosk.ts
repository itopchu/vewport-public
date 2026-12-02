import type {
  KioskAppSource,
  KioskOrderStatus,
  KioskPaymentStatus,
  KioskSessionStatus,
  PaymentProviderKind,
  PosConnectorKind,
  QueueTicketStatus,
} from './enums';

/**
 * Order-kiosk / interactive layer — cross-boundary contracts.
 *
 * This is the single source of truth for every shape the interactive kiosk
 * layer puts on a wire (player ↔ api, api ↔ web) plus the two extension
 * SEAMS (payment, point-of-sale) that ship as interfaces with no live
 * implementation. Entities in `apps/api` map onto these contracts; the player,
 * web dashboard, and renderer consume them.
 *
 * Money is always integer MINOR units (e.g. cents) plus an ISO-4217 `currency`
 * code — never a float — so totals are exact and currency-agnostic.
 */

// ===========================================================================
// Screen capabilities
// ===========================================================================

/** A hardware/peripheral capability an operator can declare on a kiosk screen. */
export type KioskCapabilityKey =
  | 'touch'
  | 'printer'
  | 'paymentTerminal'
  | 'scanner'
  | 'nfc'
  | 'cashDrawer';

/**
 * Operator-declared capabilities of a physical screen, stored on
 * `Screen.capabilities` (jsonb). All keys are optional and default to `false`
 * — an absent key reads as "not present". A Kiosk App can declare the
 * capabilities it expects ({@link KioskApp.requiredCapabilities}) so the
 * dashboard can warn when a screen is missing one at assignment time.
 */
export type ScreenCapabilities = Partial<Record<KioskCapabilityKey, boolean>>;

/** Canonical ordering of capability keys for UI rendering and iteration. */
export const KIOSK_CAPABILITY_KEYS: readonly KioskCapabilityKey[] = [
  'touch',
  'printer',
  'paymentTerminal',
  'scanner',
  'nfc',
  'cashDrawer',
] as const;

/** Default capabilities for a freshly-created screen: none declared. */
export const DEFAULT_SCREEN_CAPABILITIES: ScreenCapabilities = {};

// ===========================================================================
// Inbound interaction events (screen → server)
// ===========================================================================

/**
 * Socket.IO message name the player emits to report a user interaction up to
 * the server. Guarded by the same screen-token guard as `heartbeat`, so the
 * server derives the screen (and therefore the org) from the socket — a device
 * can only ever report events for its own screen.
 */
export const KIOSK_EVENT = 'kiosk:event';

/**
 * Dashboard-namespace event name the gateway fans out so operators see live
 * kiosk activity (taps, orders, queue calls) without a refetch.
 */
export const KIOSK_ACTIVITY_EVENT = 'kiosk:activity';

/** The kinds of interaction a kiosk reports. `custom` carries app-defined data. */
export type ScreenInputAction =
  | 'session:start'
  | 'session:end'
  | 'tap'
  | 'navigate'
  | 'order:update'
  | 'order:submit'
  | 'queue:call'
  | 'custom';

/**
 * A single interaction reported by a kiosk screen. `data` is an opaque,
 * JSON-serializable, app-defined payload (e.g. the order draft for
 * `order:submit`). `correlationId` lets the player match an async {@link
 * KioskEventAck} back to the request that produced it.
 */
export interface ScreenInputEvent {
  action: ScreenInputAction;
  /** Element / widget / app-region that produced the event (for the activity feed). */
  sourceId?: string;
  data?: Record<string, unknown>;
  correlationId?: string;
}

/**
 * Envelope the player sends on the {@link KIOSK_EVENT} message. The screen id
 * is deliberately NOT carried — the server reads it from the socket-bound
 * screen token, so the device cannot spoof another screen (tenant isolation).
 */
export interface ScreenInputEnvelope {
  event: ScreenInputEvent;
  /** Player wall-clock (ISO 8601) when the interaction happened; advisory only. */
  clientTs: string;
}

/** Acknowledgement the server returns for a {@link KIOSK_EVENT}. */
export interface KioskEventAck {
  accepted: boolean;
  /** Server wall-clock (ISO 8601). */
  serverTime: string;
  /** Set when the event created/updated an order the player should reflect. */
  orderId?: string;
  /** Set when the event issued a now-serving number the player should show. */
  queueNumber?: number;
  /** Client-safe rejection reason when `accepted` is false. */
  reason?: string;
}

/** Lightweight activity record fanned out to dashboard clients in the org. */
export interface KioskActivityEvent {
  screenId: string;
  /** The site (location) the interaction happened at (the screen's site). */
  siteId: string;
  action: ScreenInputAction;
  /** Server wall-clock (ISO 8601). */
  at: string;
  /** Short, already-resolved one-line summary for the activity feed. */
  summary: string;
  orderId?: string;
  queueNumber?: number;
}

// ===========================================================================
// Kiosk App (the interactive content unit)
// ===========================================================================

/**
 * An interactive surface an operator assigns to a kiosk screen. Delivered one
 * of three ways ({@link KioskAppSource}); when `interactive` the player passes
 * touch/click through and opens the `postMessage` bridge so the app can report
 * events and drive an order/queue flow.
 */
export interface KioskApp {
  id: string;
  organizationId: string;
  /** The site (location) this kiosk app belongs to. Site-scoped: an app is
   *  authored for, listed under, and bound to screens of one site only. */
  siteId: string;
  name: string;
  source: KioskAppSource;
  /**
   * External URL (`source: 'url'`) or the CDN URL of the uploaded bundle's
   * entrypoint (`source: 'hosted'`); null when `source: 'design'`.
   */
  appUrl: string | null;
  /** Storage key of the uploaded HTML bundle entrypoint (`source: 'hosted'`), else null. */
  hostedKey: string | null;
  /** Built-in Vewport design backing the app (`source: 'design'`), else null. */
  designId: string | null;
  /**
   * First-party kiosk template this app renders (`source: 'template'`), else
   * null. Identifies an entry in {@link KIOSK_TEMPLATES}.
   */
  templateId: string | null;
  /**
   * Brand/content customization applied to a templated app (`source:
   * 'template'`). Null for non-template apps. Falls back to
   * {@link DEFAULT_KIOSK_THEME} when null on a template app.
   */
  theme: KioskTheme | null;
  /** When true the player passes input through and enables the bridge. */
  interactive: boolean;
  /** Iframe sandbox toggle: allow form submission inside the embedded app. */
  allowForms: boolean;
  /** Capabilities the app expects the screen to have (advisory warning at assign). */
  requiredCapabilities: ScreenCapabilities;
  /** Catalog the app sells from (menu + order line items), or null. */
  catalogId: string | null;
  /**
   * Seconds of no interaction before the player reverts to its attract/idle
   * signage (the "screen protector"). 0 = never revert.
   */
  idleTimeoutSec: number;
  createdAt: string;
  updatedAt: string;
}

// ===========================================================================
// Kiosk templates + theming (the first-party "design system" for the order view)
// ===========================================================================

/**
 * Layout density for a templated kiosk order view. `comfortable` favours large
 * touch targets (the default for a wall/stand kiosk); `compact` fits more items
 * per screen (handheld / smaller tablets).
 */
export type KioskThemeDensity = 'comfortable' | 'compact';

/**
 * Brand + content customization for a {@link KioskAppSource.TEMPLATE} app — the
 * "themeable" layer of the Tier-1 kiosk design system. Reuses the platform's
 * visual language but lets an operator brand a template without code: logo,
 * accent colors, font, density, the languages it offers, a welcome headline, and
 * per-slot label overrides. Hex colors here are first-party brand DATA (like a
 * designer element's color), NOT component theme tokens, so they are exempt from
 * the no-raw-hex component gate.
 */
export interface KioskTheme {
  /** Brand logo (CDN/media URL) shown on the welcome + header, or null. */
  logoUrl: string | null;
  /** Primary accent (hex) for buttons/active state. Null → template default. */
  primaryColor: string | null;
  /** Secondary accent (hex) for surfaces/highlights. Null → template default. */
  accentColor: string | null;
  /** Curated font-family key (e.g. 'inter', 'space-grotesk'). Null → default. */
  fontFamily: string | null;
  density: KioskThemeDensity;
  /**
   * Languages the kiosk offers (BCP-47, e.g. `['en','tr']`). The first is the
   * default; an empty array means single-language (template default locale).
   */
  locales: string[];
  /** Optional headline on the welcome / idle screen, or null for the default. */
  welcomeHeadline: string | null;
  /**
   * Per-slot label overrides keyed by a stable slot id the template documents
   * (e.g. `orderCta`, `cartTitle`). Missing keys fall back to template defaults.
   */
  labels: Record<string, string>;
}

/** Safe default theme for a freshly-templated app (template's own look). */
export const DEFAULT_KIOSK_THEME: KioskTheme = {
  logoUrl: null,
  primaryColor: null,
  accentColor: null,
  fontFamily: null,
  density: 'comfortable',
  locales: [],
  welcomeHeadline: null,
  labels: {},
};

/**
 * A first-party kiosk template — a polished, interactive order-view flow the
 * kiosk runtime knows how to render. Operators pick one and brand it via a
 * {@link KioskTheme}; the structure/flow is fixed (Tier 1). The registry
 * ({@link KIOSK_TEMPLATES}) is the source of truth for which ids are valid.
 */
export interface KioskTemplate {
  /** Stable slug, referenced by {@link KioskApp.templateId}. */
  id: string;
  name: string;
  description: string;
  /** Capabilities the template works best with (advisory at assign time). */
  recommendedCapabilities: ScreenCapabilities;
  /** Whether the template needs a catalog/menu bound to function. */
  requiresCatalog: boolean;
  /** Preview thumbnail (CDN/media URL), or null. */
  thumbnailUrl: string | null;
}

/**
 * The catalog of shipped first-party kiosk templates. Tier 1 launches with the
 * quick-serve menu flow; more land as the runtime grows. The kiosk runtime and
 * the dashboard authoring UI both read this list, so adding a template here +
 * teaching the runtime to render it is the whole extension surface.
 */
export const KIOSK_TEMPLATES: readonly KioskTemplate[] = [
  {
    id: 'quick-serve',
    name: 'Quick-serve menu',
    description:
      'A touch menu with category tabs, a product grid, a cart, and a now-serving handoff. Built for cafés, counters, and quick-serve.',
    recommendedCapabilities: { touch: true },
    requiresCatalog: true,
    thumbnailUrl: null,
  },
] as const;

/** Look up a kiosk template by id, or undefined when unknown. */
export function getKioskTemplate(id: string): KioskTemplate | undefined {
  return KIOSK_TEMPLATES.find((t) => t.id === id);
}

// ===========================================================================
// Catalog / menu (feeds WIDGET_MENU and order line items)
// ===========================================================================

export interface KioskCatalogSection {
  id: string;
  name: string;
  position: number;
}

export interface KioskCatalogItem {
  id: string;
  name: string;
  description: string | null;
  priceMinor: number;
  currency: string;
  /** Sold-out ("86"): hidden or struck through, mirroring the menu widget's 86 styling. */
  soldOut: boolean;
  imageUrl: string | null;
  /** Section this item belongs to ({@link KioskCatalogSection.id}), or null. */
  sectionId: string | null;
}

/**
 * A priced catalog the kiosk orders from and the menu board renders. `source`
 * records where it comes from — MANUAL (operator-entered) today; a POS
 * connector ({@link PosConnector}) syncs it later with no shape change.
 */
export interface KioskCatalog {
  id: string;
  organizationId: string;
  /** The site (location) this menu/catalog belongs to. Site-scoped: each site
   *  has its own menus, so two stores under one org can sell different items. */
  siteId: string;
  name: string;
  currency: string;
  source: PosConnectorKind;
  sections: KioskCatalogSection[];
  items: KioskCatalogItem[];
  updatedAt: string;
}

// ===========================================================================
// Sessions
// ===========================================================================

/**
 * One customer's interaction with a kiosk screen, opened on the first input
 * and closed on `session:end` or idle timeout. Scopes an order so concurrent
 * customers (or a screen reused back-to-back) never cross-contaminate carts.
 */
export interface KioskSession {
  id: string;
  organizationId: string;
  screenId: string;
  kioskAppId: string | null;
  status: KioskSessionStatus;
  startedAt: string;
  lastInteractionAt: string;
  endedAt: string | null;
}

// ===========================================================================
// Orders
// ===========================================================================

export interface KioskOrderItem {
  id: string;
  /** Catalog item this line came from, or null for an ad-hoc/custom line. */
  catalogItemId: string | null;
  name: string;
  quantity: number;
  unitPriceMinor: number;
  /** Free-form modifier labels (e.g. "No onions", "Large"). */
  modifiers: string[];
  /** `quantity * unitPriceMinor` (+ any modifier deltas), denormalized. */
  lineTotalMinor: number;
}

/**
 * A self-order assembled at a kiosk. `paymentStatus` is {@link
 * KioskPaymentStatus.NONE} for the foreseeable future (payment is handed to the
 * store's till); `paymentProvider` / `paymentRef` stay populated-by-future so a
 * payment provider can attach without a schema change.
 */
export interface KioskOrder {
  id: string;
  organizationId: string;
  /** The site (location) the order was placed at — derived server-side from the
   *  ordering screen's site, so orders roll up under the right store's board. */
  siteId: string;
  screenId: string;
  sessionId: string | null;
  status: KioskOrderStatus;
  items: KioskOrderItem[];
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  currency: string;
  /** Now-serving number handed to the customer once submitted, or null. */
  queueNumber: number | null;
  paymentStatus: KioskPaymentStatus;
  paymentProvider: PaymentProviderKind;
  /** Opaque provider reference (e.g. a Stripe PaymentIntent id), or null. */
  paymentRef: string | null;
  /** Free-form note from the customer/operator, or null. */
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

// ===========================================================================
// Queue tickets (the "number terminal")
// ===========================================================================

/**
 * A now-serving ticket. Issued when an order is submitted (or standalone for a
 * pure queue, where `orderId` is null). Live tickets are projected into {@link
 * QueueBoardRow}s that the existing WIDGET_QUEUE board renders unchanged.
 */
export interface QueueTicket {
  id: string;
  organizationId: string;
  /** The site (location) this ticket belongs to — derived from the issuing
   *  screen's site, so the now-serving board is per store. */
  siteId: string;
  /** Screen the ticket was issued from, or null for a site-wide queue. */
  screenId: string | null;
  orderId: string | null;
  /** The visible number on the now-serving board. */
  number: number;
  /** Optional short label (e.g. a name or counter), or null. */
  label: string | null;
  status: QueueTicketStatus;
  calledAt: string | null;
  createdAt: string;
}

/**
 * Row shape the now-serving board (WIDGET_QUEUE) consumes. The kiosk queue feed
 * maps live {@link QueueTicket}s into these so the existing widget renders the
 * board with no renderer change.
 */
export interface QueueBoardRow {
  /** The number/label shown in the "ticket" column. */
  ticket: string;
  /** The "destination" column (e.g. "Counter 2", "Now serving"). */
  destination: string;
  status: QueueTicketStatus;
}

// ===========================================================================
// Player delivery + the embedded-app bridge
// ===========================================================================

/**
 * The subset of a {@link KioskApp} delivered to the player in
 * {@link PlayerConfig.activeKioskApp}. When non-null the player runs the
 * interactive kiosk overlay (idle signage → interactive app on touch → revert
 * after `idleTimeoutSec`); null on every plain signage screen, so existing
 * screens are unaffected.
 */
export interface PlayerKioskApp {
  id: string;
  name: string;
  source: KioskAppSource;
  /**
   * URL the player loads in the interactive iframe. For `source: url` / `hosted`
   * it is the app's own URL; for `source: template` the server sets it to the
   * kiosk RUNTIME url (the standalone `apps/kiosk` SPA). Null for `source:
   * design` (the design-backed surface has no overlay in v1).
   */
  appUrl: string | null;
  /** Template id when `source: template`, else null (mirrors {@link KioskApp.templateId}). */
  templateId: string | null;
  /** Brand/content theme when `source: template`, else null. */
  theme: KioskTheme | null;
  /**
   * The catalog the templated runtime renders, RESOLVED server-side from
   * {@link catalogId} so the runtime needs no API access (it is an
   * unauthenticated device surface; the server still prices every order on
   * submit). Null when no catalog is bound or for non-template apps.
   */
  catalog: KioskCatalog | null;
  interactive: boolean;
  allowForms: boolean;
  requiredCapabilities: ScreenCapabilities;
  catalogId: string | null;
  /** Seconds of no interaction before the overlay reverts to attract/idle signage. 0 = never. */
  idleTimeoutSec: number;
}

/** postMessage `source` tag on messages the embedded kiosk app sends UP to the player host. */
export const KIOSK_BRIDGE_APP_SOURCE = 'vewport-kiosk';
/** postMessage `source` tag on messages the player host sends DOWN to the embedded app. */
export const KIOSK_BRIDGE_HOST_SOURCE = 'vewport-kiosk-host';
/** Bridge protocol version, so the app and host can negotiate compatibility. */
export const KIOSK_BRIDGE_VERSION = 1;

/** Context the host hands the embedded app once it signals `ready`. */
export interface KioskAppContext {
  screenId: string;
  screenName: string;
  organizationId: string;
  capabilities: ScreenCapabilities;
  catalogId: string | null;
  /** Template id the runtime should render (`source: template`), else null. */
  templateId: string | null;
  /** Brand/content theme for the templated runtime, else null (→ defaults). */
  theme: KioskTheme | null;
  /**
   * The RESOLVED catalog (menu items + prices) the templated runtime renders,
   * so it never needs to call the API. Null when none is bound. The runtime
   * displays this but pricing is re-derived server-side on every order:submit.
   */
  catalog: KioskCatalog | null;
}

/**
 * Messages the embedded kiosk app posts UP to the player host (`window.parent`).
 *   - `ready`    — app booted; host replies with an `init` carrying the context.
 *   - `activity` — keep-alive; resets the host's idle timer without an event.
 *   - `event`    — a {@link ScreenInputEvent} the host forwards over the socket.
 */
export type KioskBridgeAppMessage =
  | { source: typeof KIOSK_BRIDGE_APP_SOURCE; v: number; type: 'ready' }
  | { source: typeof KIOSK_BRIDGE_APP_SOURCE; v: number; type: 'activity' }
  | {
      source: typeof KIOSK_BRIDGE_APP_SOURCE;
      v: number;
      type: 'event';
      event: ScreenInputEvent;
    };

/**
 * Messages the player host posts DOWN to the embedded kiosk app.
 *   - `init` — context for the app (screen, capabilities, catalog).
 *   - `ack`  — the server's {@link KioskEventAck} for a forwarded event
 *     (carries the queue number / order id the app should display).
 */
export type KioskBridgeHostMessage =
  | {
      source: typeof KIOSK_BRIDGE_HOST_SOURCE;
      v: number;
      type: 'init';
      context: KioskAppContext;
    }
  | {
      source: typeof KIOSK_BRIDGE_HOST_SOURCE;
      v: number;
      type: 'ack';
      correlationId?: string;
      ack: KioskEventAck;
    };

// ===========================================================================
// Payment seam — INTERFACE ONLY, no live implementation
// ===========================================================================

/** A request to collect payment for an order. Amount is integer minor units. */
export interface PaymentIntentDraft {
  orderId: string;
  amountMinor: number;
  currency: string;
  description?: string;
  /**
   * The screen/terminal to collect on, when the provider drives a networked
   * reader (e.g. a Stripe Terminal smart reader paired to this screen).
   */
  screenId?: string;
}

export interface PaymentResult {
  status: KioskPaymentStatus;
  /** Provider-side reference (intent/charge id), or null when unconfigured. */
  providerRef: string | null;
  /** Client-safe message (e.g. "payment terminal not configured"). */
  message?: string;
}

/**
 * Payment-provider seam. **No live implementation ships** — Vewport is display
 * + ordering only. A future Stripe Terminal / Adyen / Tap-to-Pay provider
 * implements this interface and registers under its {@link PaymentProviderKind};
 * the order flow calls it through a registry, so wiring real payment later is
 * additive and touches no order/queue code. Until then a no-op provider returns
 * {@link KioskPaymentStatus.NONE} ("handled outside Vewport").
 */
export interface PaymentProvider {
  readonly kind: PaymentProviderKind;
  createIntent(draft: PaymentIntentDraft): Promise<PaymentResult>;
  capture(providerRef: string): Promise<PaymentResult>;
  cancel(providerRef: string): Promise<PaymentResult>;
  refund(providerRef: string, amountMinor?: number): Promise<PaymentResult>;
}

// ===========================================================================
// POS connector seam — INTERFACE ONLY, MANUAL is the only wired source today
// ===========================================================================

/**
 * Point-of-sale connector seam. Lets an existing POS (Square / Toast /
 * Lightspeed / Odoo) be the source of truth for the catalog and the sink for
 * submitted orders (KDS). MANUAL (operator-entered catalog, no order push) is
 * the only path wired today; real connectors implement this interface and
 * register under their {@link PosConnectorKind} with no change to the order or
 * catalog shapes.
 */
export interface PosConnector {
  readonly kind: PosConnectorKind;
  /** Pull the live catalog (menu, prices, sold-out flags) for an org. */
  fetchCatalog(organizationId: string): Promise<KioskCatalog>;
  /** Push a submitted order to the POS/KDS; returns the POS-side reference. */
  pushOrder(order: KioskOrder): Promise<{ externalRef: string }>;
}
