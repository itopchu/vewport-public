/**
 * Solution / differentiator landing-page registry.
 *
 * One typed entry per "why Vewport" angle that maps to a near-zero-competition,
 * AI-rewarded query no rival can honestly claim (EU hosting + GDPR, offline
 * playback, flat pricing with no feature gating). Drives the shared
 * `routes/landing-page.tsx` renderer (same renderer as the verticals — Rule 14).
 *
 * Mirrors the proven `content/verticals/registry.ts` pattern: a typed array +
 * a slug allowlist + a throwing lookup, so an unknown slug fails the build
 * rather than 404-ing at runtime.
 *
 * EVERY claim here is grounded in `lib/pricing.ts` + `lib/seo/facts.ts` and the
 * live product — no fabricated customers, logos, or metrics (the same
 * content↔structured-data parity rule the JSON-LD builders enforce; see
 * apps/marketing/MARKETING-STRATEGY.md).
 */

import type { LandingEntry } from '@/routes/landing-page';

export const SOLUTIONS: ReadonlyArray<LandingEntry> = [
  {
    slug: 'eu-hosted-gdpr-digital-signage',
    eyebrow: 'EU hosting & GDPR',
    metaTitle: 'EU-hosted, GDPR-ready digital signage — Vewport',
    metaDescription:
      'Digital signage hosted in the EU by default, with a self-host option — keep signage content and account data under EU data-residency rules.',
    h1: 'Digital signage hosted in the EU, GDPR-ready by default.',
    definition:
      'Vewport is a digital-signage platform hosted in the European Union by default, with an optional self-host distribution — so your screen content and account data stay under EU data-residency rules without paying for an enterprise tier.',
    quickFacts: [
      { label: 'Data residency', value: 'EU-hosted by default' },
      { label: 'Account security', value: 'Two-factor authentication and verified domains' },
      { label: 'Self-host', value: 'Odoo distribution on your own servers' },
      { label: 'Player', value: 'Any browser; no per-device license' },
    ],
    painPoints: [
      'Most signage SaaS is US-hosted, so EU customer and content data leaves the region by default.',
      'Basic account-security controls are often locked behind an enterprise tier, putting proper access control out of reach for smaller teams.',
      'On-premises or air-gapped deployments often mean a different, cut-down product — or no option at all.',
    ],
    capabilities: [
      {
        title: 'EU data residency',
        body: 'The SaaS is hosted in the European Union by default, so signage content and account data stay in-region.',
      },
      {
        title: 'Account security on every plan',
        body: 'Two-factor authentication and verified domains are available on every tier — including Free — not gated to an enterprise plan.',
      },
      {
        title: 'Self-host when you need it',
        body: 'An Odoo distribution runs the entire stack on your own infrastructure as a one-time purchase, with the same product — useful for air-gapped or strict-compliance sites.',
      },
      {
        title: 'No per-device lock-in',
        body: 'Screens pair with a 6-character code in any browser; there is no per-device license or proprietary player to inventory.',
      },
    ],
    faqs: [
      {
        q: 'Where is my signage data hosted?',
        a: 'In the European Union by default. If you need the data fully on your own infrastructure, the Odoo self-host distribution runs the entire stack on-premises.',
      },
      {
        q: 'Are security features gated behind higher plans?',
        a: 'No. Two-factor authentication and verified domains work on every tier, including Free — access control is not gated behind an enterprise plan.',
      },
      {
        q: 'Can I self-host Vewport for compliance reasons?',
        a: 'Yes. Vewport ships a self-host distribution via Odoo that runs the same product on your own infrastructure as a one-time purchase.',
      },
      {
        q: 'Does EU hosting make Vewport GDPR-compliant on its own?',
        a: 'Vewport is built EU-first — hosted in the EU by default, a consent-gated marketing site, and a self-host option. As with any platform, your overall GDPR compliance also depends on how you configure and use it; see the privacy notice for specifics.',
      },
    ],
    relatedDocs: [
      { slug: 'admin-guide', label: 'Admin guide' },
      { slug: 'screens-and-pairing', label: 'Screens & pairing' },
    ],
  },
  {
    slug: 'digital-signage-offline-playback',
    eyebrow: 'Offline playback',
    metaTitle: 'Digital signage with offline playback — Vewport',
    metaDescription:
      'Screens keep playing their cached schedule through internet outages and resync automatically when the connection returns — no "no signal" screen in front of customers.',
    h1: 'Digital signage that keeps playing when the internet drops.',
    definition:
      'Vewport players cache their schedule and media locally, so a screen keeps running the right content through a network outage and resyncs on its own when the connection returns — no blank "no signal" screen in front of customers.',
    quickFacts: [
      { label: 'During an outage', value: 'Keeps playing cached content' },
      { label: 'Recovery', value: 'Resyncs automatically on reconnect' },
      { label: 'Player', value: 'Any browser — TV, Pi, laptop, tablet' },
      { label: 'Setup', value: '6-character pairing, no app install' },
    ],
    painPoints: [
      'Cloud-only players show a "no signal" or error screen the moment Wi-Fi hiccups — in front of customers.',
      'Flaky venue networks (cafés, gyms, clinics) make always-online players unreliable.',
      'Recovering a dropped screen often means someone physically walking over to reload it.',
    ],
    capabilities: [
      {
        title: 'Cached schedule playback',
        body: 'The player stores its current schedule and assets, so it keeps showing the right content during an outage.',
      },
      {
        title: 'Automatic resync',
        body: 'When the connection returns, the screen pulls the latest schedule and content on its own — no manual reload.',
      },
      {
        title: 'No "no signal" gap',
        body: 'Viewers never see an error screen for a transient network drop; the loop just keeps running.',
      },
      {
        title: 'Runs on commodity hardware',
        body: 'Because the player is a browser, the same offline behaviour works on a smart TV, a Raspberry Pi, a laptop, or a kiosk tablet.',
      },
    ],
    faqs: [
      {
        q: 'What happens to my screens if the internet goes down?',
        a: 'They keep playing the schedule and media already cached on the device, then resync automatically when the connection comes back. There is no blank "no signal" screen for a transient outage.',
      },
      {
        q: 'Do I need special hardware for offline playback?',
        a: 'No. Any browser-equipped screen works — a smart TV, Raspberry Pi, laptop, or kiosk tablet — paired with a 6-character code.',
      },
      {
        q: 'Will the content be out of date after an outage?',
        a: 'Only until the next sync. On reconnect the player fetches the current schedule and content automatically, so it self-heals without anyone visiting the screen.',
      },
      {
        q: 'Is there a limit to how long a screen can run offline?',
        a: 'A screen plays whatever schedule and media it has cached; the practical limit is the device storage and how much content the schedule references. Routine daily loops keep running through typical outages.',
      },
    ],
    relatedDocs: [
      { slug: 'screens-and-pairing', label: 'Screens & pairing' },
      { slug: 'schedules', label: 'Schedules' },
    ],
  },
  {
    slug: 'flat-pricing-digital-signage',
    eyebrow: 'Flat, all-in pricing',
    metaTitle: 'Flat-priced digital signage — every feature on every plan | Vewport',
    metaDescription:
      'Flat per-workspace pricing with screens bundled, and every feature on every tier — no per-screen license creep and no paying extra for a tool that should have been included.',
    h1: 'Flat pricing, with every feature on every plan.',
    definition:
      'Vewport uses flat per-workspace pricing with screens bundled — Free, €15, €50, or Custom from €5 per screen — and ships every feature on every tier, so your bill does not balloon per screen and no tool is held back behind a higher plan.',
    quickFacts: [
      { label: 'Model', value: 'Flat per workspace; Custom from €5/screen' },
      { label: 'Feature gating', value: 'None — every feature on every plan' },
      { label: 'Free tier', value: '1 screen, free for 1 month' },
      { label: 'Annual', value: '2 months free vs paying monthly' },
    ],
    painPoints: [
      'Per-screen licensing means every new display is another line-item negotiation.',
      'The features you actually need — analytics, scheduling, the API — are often locked behind a higher tier.',
      'Throwaway proprietary players add hardware cost on top of the software subscription.',
    ],
    capabilities: [
      {
        title: 'Flat, predictable plans',
        body: 'Free, Starter (€15) and Professional (€50) bundle screens and storage — team members are unlimited; Custom is screens × €5, built self-serve.',
      },
      {
        title: 'Every feature, every plan',
        body: 'Designer, compositions, playlists, video walls, scheduling, HLS livestream, analytics, and the REST API are included on every tier — only screens and storage differ, and team members are unlimited.',
      },
      {
        title: 'No proprietary player to buy',
        body: 'Runs in any browser on hardware you already own — no per-device license and no vendor box.',
      },
      {
        title: 'Start free, scale simply',
        body: 'Begin free on one screen, then move to a bundled tier or dial in a Custom plan — self-serve, no sales call.',
      },
    ],
    faqs: [
      {
        q: 'How is Vewport priced?',
        a: 'Flat per workspace: Free, Starter at €15/mo (3 screens), Professional at €50/mo (10 screens), or Custom at €5 per screen. The only things that differ between plans are screens and storage — team members are unlimited on every plan.',
      },
      {
        q: 'Which features are gated behind higher tiers?',
        a: 'None. Every feature — the designer, compositions, playlists, video walls, scheduling, HLS livestream, analytics, and the REST API — is on every plan. Higher plans simply include more screens and storage; team members are unlimited everywhere.',
      },
      {
        q: 'Do I pay per screen?',
        a: 'On the fixed tiers screens are bundled (1 / 3 / 10). On Custom you pay €5 per screen with 5 GB of storage included per screen — and there is no per-device license to manage either way.',
      },
      {
        q: 'Is there really a free plan?',
        a: 'Yes — one screen and 100 MB of storage, free for one month, with every feature included and a small Vewport mark shown on the screen.',
      },
    ],
    relatedDocs: [
      { slug: 'getting-started', label: 'Getting started' },
      { slug: 'screens-and-pairing', label: 'Screens & pairing' },
    ],
  },
  {
    slug: 'ai-digital-signage-bring-your-own-ai',
    eyebrow: 'Bring your own AI',
    metaTitle: 'AI digital signage — bring your own AI agent | Vewport',
    metaDescription:
      'Drive Vewport with your own AI agent: a scoped REST API and an MCP server let Claude, ChatGPT, Zapier, n8n, or your own agent build and publish digital signage. Vewport hosts no AI model — you bring the agent.',
    h1: 'AI digital signage, run by your own agent.',
    definition:
      'Vewport is a digital-signage platform an external AI agent can drive end to end: a scoped REST API and a Model Context Protocol (MCP) server let your agent — Claude, ChatGPT, Zapier, n8n, or one you built — create media, build designs from a high-level spec, and publish them to screens. Vewport hosts no AI inference and has no built-in generator; you bring the agent, Vewport is the canvas and the system of record.',
    quickFacts: [
      { label: 'AI model', value: 'Bring your own agent — Claude, ChatGPT, Zapier, n8n' },
      { label: 'For agents', value: 'Scoped REST API + MCP server' },
      { label: 'Output', value: 'Ordinary media + designs, editable like any upload' },
      { label: 'Inference', value: 'None hosted — your agent, your key, your cost' },
    ],
    painPoints: [
      'Built-in "AI" signage tools lock you into one model and pass its cost through your bill.',
      'You already have an AI workflow — or an agent — but most signage tools can’t be driven by it.',
      'Content an agent generates elsewhere still has to be moved into the signage tool by hand.',
    ],
    capabilities: [
      {
        title: 'Build with an external agent',
        body: 'A scoped REST API lets an agent — Claude, ChatGPT, Zapier, n8n, or your own — create media, build designs from a high-level spec, and publish them to screens programmatically.',
      },
      {
        title: 'An MCP server, out of the box',
        body: 'Vewport ships a Model Context Protocol server that wraps the agent API as tools, so Claude Desktop, Claude Code, or Cursor can list screens, import media, build designs, and publish — no glue code.',
      },
      {
        title: 'Scoped keys, not master keys',
        body: 'Agents authenticate with API keys carrying explicit write/publish scopes (media:write, designs:write, screens:publish). A key without scopes is read-only; revoke the key and the agent is out.',
      },
      {
        title: 'Agent output is normal content',
        body: 'Everything the agent creates lands as ordinary media and designs — editable in the designer, schedulable in playlists, and governed by the same plan limits as content a person made.',
      },
    ],
    faqs: [
      {
        q: 'Does Vewport include built-in AI image generation?',
        a: 'No. Vewport hosts no AI model and has no Generate button. AI-made content comes from your own external agent, which builds and publishes through Vewport’s REST API and MCP server. You bring the AI; Vewport stores and places the result.',
      },
      {
        q: 'Can an AI agent build signage in Vewport automatically?',
        a: 'Yes. Vewport exposes a scoped REST API and a Model Context Protocol (MCP) server, so an external agent — Claude, ChatGPT, Zapier, n8n, or your own — can create media, build a design from a high-level spec, and publish it to a screen.',
      },
      {
        q: 'Where does the AI processing happen?',
        a: 'On your side. Your agent calls its own model with its own key, then sends the finished content to Vewport over the API. No inference runs on Vewport, and no prompt or model key passes through it.',
      },
      {
        q: 'What does it cost to use AI with Vewport?',
        a: 'Vewport does not charge for AI usage — your agent pays its own model provider directly. Vewport’s plans stay flat per workspace, with every feature on every tier.',
      },
    ],
    relatedDocs: [
      { slug: 'getting-started', label: 'Getting started' },
      { slug: 'admin-guide', label: 'Admin & API keys' },
    ],
  },
];

export const SOLUTION_SLUGS: ReadonlyArray<string> = SOLUTIONS.map((s) => s.slug);

export function isSolutionSlug(slug: string): boolean {
  return SOLUTION_SLUGS.includes(slug);
}

/** Look up a solution by slug. Throws on an unknown slug (build-time safety). */
export function getSolution(slug: string): LandingEntry {
  const solution = SOLUTIONS.find((s) => s.slug === slug);
  if (!solution) {
    throw new Error(`Unknown solution slug: ${slug}`);
  }
  return solution;
}
