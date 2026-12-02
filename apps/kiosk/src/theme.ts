import {
  DEFAULT_KIOSK_THEME,
  type KioskAppContext,
  type KioskCatalog,
  type KioskTheme,
} from '@vewport/shared-types';

/** Curated font-family keys → CSS font stacks the runtime ships with. */
const FONT_STACKS: Record<string, string> = {
  inter: "'Inter', system-ui, -apple-system, sans-serif",
  'space-grotesk': "'Space Grotesk', 'Inter', system-ui, sans-serif",
  system: 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif',
};

/**
 * Apply a {@link KioskTheme} by overriding the runtime's `--k-*` token layer on
 * the document root. Null / missing fields fall back to the base look in
 * styles.css. Called once when the context arrives and whenever it changes.
 */
export function applyTheme(theme: KioskTheme | null): void {
  const root = document.documentElement;
  const t = theme ?? DEFAULT_KIOSK_THEME;

  if (t.primaryColor) root.style.setProperty('--k-primary', t.primaryColor);
  else root.style.removeProperty('--k-primary');

  if (t.accentColor) root.style.setProperty('--k-accent', t.accentColor);
  else root.style.removeProperty('--k-accent');

  const stack = t.fontFamily ? FONT_STACKS[t.fontFamily] : undefined;
  if (stack) root.style.setProperty('--k-font', stack);
  else root.style.removeProperty('--k-font');

  root.setAttribute('data-density', t.density === 'compact' ? 'compact' : 'comfortable');
}

/** English defaults for the template's customizable label slots. */
export const DEFAULT_LABELS: Record<string, string> = {
  welcomeHeadline: 'Tap to order',
  orderCta: 'Add',
  cartTitle: 'Your order',
  reviewCta: 'Review order',
  placeCta: 'Place order',
  emptyCart: 'Your cart is empty — tap an item to start.',
  soldOut: 'Sold out',
  newOrder: 'New order',
  done: 'Done',
  thanks: 'Thanks!',
  nowServing: 'Your number',
  total: 'Total',
};

/** Resolve a label slot: theme override → English default → the slot id. */
export function label(theme: KioskTheme | null, slot: string): string {
  return theme?.labels?.[slot] ?? DEFAULT_LABELS[slot] ?? slot;
}

/** The active locale for formatting (first offered locale, else browser/en). */
export function activeLocale(theme: KioskTheme | null): string {
  if (theme?.locales && theme.locales.length > 0) return theme.locales[0]!;
  if (typeof navigator !== 'undefined' && navigator.language) return navigator.language;
  return 'en';
}

// ---------------------------------------------------------------------------
// Standalone demo (when opened directly, not embedded in the player overlay)
// ---------------------------------------------------------------------------

const DEMO_CATALOG: KioskCatalog = {
  id: 'demo-catalog',
  organizationId: 'demo',
  siteId: 'demo-site',
  name: 'Demo café',
  currency: 'EUR',
  source: 'manual' as KioskCatalog['source'],
  sections: [
    { id: 'coffee', name: 'Coffee', position: 0 },
    { id: 'tea', name: 'Tea', position: 1 },
    { id: 'pastries', name: 'Pastries', position: 2 },
  ],
  items: [
    { id: 'espresso', name: 'Espresso', description: null, priceMinor: 250, currency: 'EUR', soldOut: false, imageUrl: null, sectionId: 'coffee' },
    { id: 'latte', name: 'Latte', description: 'Double shot, steamed milk', priceMinor: 350, currency: 'EUR', soldOut: false, imageUrl: null, sectionId: 'coffee' },
    { id: 'cappuccino', name: 'Cappuccino', description: null, priceMinor: 320, currency: 'EUR', soldOut: false, imageUrl: null, sectionId: 'coffee' },
    { id: 'flatwhite', name: 'Flat white', description: null, priceMinor: 340, currency: 'EUR', soldOut: true, imageUrl: null, sectionId: 'coffee' },
    { id: 'greentea', name: 'Green tea', description: null, priceMinor: 280, currency: 'EUR', soldOut: false, imageUrl: null, sectionId: 'tea' },
    { id: 'chai', name: 'Chai latte', description: null, priceMinor: 360, currency: 'EUR', soldOut: false, imageUrl: null, sectionId: 'tea' },
    { id: 'croissant', name: 'Croissant', description: 'Butter', priceMinor: 290, currency: 'EUR', soldOut: false, imageUrl: null, sectionId: 'pastries' },
    { id: 'muffin', name: 'Blueberry muffin', description: null, priceMinor: 310, currency: 'EUR', soldOut: false, imageUrl: null, sectionId: 'pastries' },
  ],
  updatedAt: new Date(0).toISOString(),
};

/** A self-contained context used when the runtime is opened standalone. */
export const DEMO_CONTEXT: KioskAppContext = {
  screenId: 'demo',
  screenName: 'Demo Counter',
  organizationId: 'demo',
  capabilities: { touch: true },
  catalogId: 'demo-catalog',
  templateId: 'quick-serve',
  theme: { ...DEFAULT_KIOSK_THEME, welcomeHeadline: 'Demo café — tap to order' },
  catalog: DEMO_CATALOG,
};
