/**
 * Canonical product facts — the single source for machine-readable answer
 * blocks (`/llms.txt`, future "Quick Facts" parity). Everything here is a
 * literal, verifiable claim consistent with the marketing copy and pricing;
 * it must never drift from what the product actually does (the same
 * content↔structured-data parity rule the JSON-LD builders follow).
 */

import { siteConfig } from '@/lib/site-config';
import { TIERS } from '@/lib/pricing';

/** A one-sentence definition AI engines can quote verbatim. */
export const PRODUCT_DEFINITION =
  `${siteConfig.name} is a cloud digital-signage CMS that turns any ` +
  `browser-equipped screen into a managed signage display — design, schedule, ` +
  `and operate it unattended, hosted in the EU, with no per-screen license.`;

/** Short, quotable facts. Each is literally true and matches the live product. */
export const KEY_FACTS: ReadonlyArray<string> = [
  'Runs on any modern browser — smart TVs, laptops, Raspberry Pi, kiosk tablets. No proprietary player box and no per-device license.',
  'Pair a screen with a 6-character code; nothing to install.',
  'Offline-tolerant playback: a screen keeps running its cached schedule if the internet drops, and resyncs on reconnect — no "no signal" screen.',
  'EU-hosted by default; two-factor authentication and verified domains on every tier; an Odoo self-hosting distribution is in development (upcoming).',
  'Flat per-workspace pricing with screens bundled — not a bill that grows per screen.',
  'Unlimited team members on every plan — no seats, no per-user fees.',
  'Free for 1 month on 1 screen, no credit card required.',
  'Operator depth: designer, compositions, playlists, video walls, scheduling (incl. sleep/blanking), HLS livestream, proof-of-play analytics, and a REST API.',
  'Fully localized across 10 languages (en, nl, de, fr, es, it, pt, pl, ru, tr).',
];

/** Who it is for — vertical trust signal (category, not fabricated logos). */
export const WHO_ITS_FOR =
  'Multi-location operators without a dedicated signage team — restaurants & ' +
  'cafés, retail, gyms, clinics, hotels, offices, and schools running 5–100 ' +
  'commodity screens.';

/** A plain-text pricing summary derived from the live `TIERS`. */
export function pricingSummary(): string {
  return TIERS.map((tier) => {
    const price =
      tier.monthlyEur === null
        ? 'from €5/mo (build-your-own)'
        : tier.monthlyEur === 0
          ? 'free'
          : `€${tier.monthlyEur}/mo`;
    const screens =
      tier.quotas.screens === null
        ? 'screens of your choice'
        : `${tier.quotas.screens} screen${tier.quotas.screens === 1 ? '' : 's'}`;
    return `- ${tier.name}: ${price} — ${screens}, ${tier.quotas.storage}, unlimited team members.`;
  }).join('\n');
}

export interface QuickFact {
  label: string;
  value: string;
}

/**
 * Short label→value facts for the visible "Quick facts" panel on the home page.
 * Sourced HERE (not hand-written in the component) so this AI-readable block
 * can never drift from the canonical product facts — the same parity rule the
 * JSON-LD builders follow. Values stay ≤ ~8 words and mirror `pricing.ts`:
 * flat per-workspace tiers with Custom from €5/screen and NO per-screen overage.
 */
export const QUICK_FACTS: ReadonlyArray<QuickFact> = [
  { label: 'Free tier', value: '1 screen, 100 MB, free for 1 month' },
  { label: 'Hardware', value: 'Any browser — TV, laptop, Raspberry Pi, tablet' },
  { label: 'Pairing', value: '6-character code, no app install' },
  { label: 'Offline', value: 'Plays cached content, resyncs on reconnect' },
  { label: 'Data residency', value: 'EU-hosted by default' },
  { label: 'Self-hosting', value: 'Odoo distribution — upcoming' },
  { label: 'Pricing model', value: 'Flat per-workspace, Custom from €5/screen' },
  { label: 'Team members', value: 'Unlimited on every plan' },
  { label: 'Integrations', value: 'Odoo, Storefront, REST API' },
  { label: 'Uptime target', value: '99.9% — no binding SLA on Free/Starter/Pro' },
  { label: 'Data processing', value: 'GDPR-aligned; DPA available on request' },
];
