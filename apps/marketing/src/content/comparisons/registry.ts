/**
 * Competitor comparison content registry.
 *
 * High-intent BOFU pages ("Vewport vs Yodeck", "Yodeck alternative"). Seeded
 * from the honest differentiator + counter-positioning tables in
 * apps/marketing/MARKETING-STRATEGY.md. Drives the shared
 * `routes/comparisons/comparison-page.tsx` renderer + Breadcrumb/FAQPage JSON-LD.
 *
 * GUARDRAILS (non-negotiable — see MARKETING-STRATEGY.md §7):
 *  - Every claim must be literally true and is dated via `verifiedOn`; competitor
 *    facts are list-level and change, so the page shows the date and invites the
 *    reader to re-check.
 *  - We state where the competitor may fit BETTER (`counterPositioning`) — no
 *    dishonest one-sided table.
 *  - We never emit Review/Product/Rating schema ABOUT a competitor (only
 *    Breadcrumb + our own FAQPage); we never fabricate competitor quotes.
 *  - Vewport claims mirror pricing.ts + the live product (no invented features).
 */

/** A single head-to-head row. `vewport` is us; `competitor` is them. */
export interface ComparisonRow {
  dimension: string;
  vewport: string;
  competitor: string;
}

export interface ComparisonFaq {
  q: string;
  a: string;
}

export interface Comparison {
  /** URL slug under /compare/. */
  slug: string;
  /** Competitor display name. */
  competitor: string;
  metaTitle: string;
  metaDescription: string;
  /** Visible H1. */
  h1: string;
  /** Lead paragraph — honest framing of the comparison. */
  intro: string;
  /** Human-readable date the competitor facts were last checked. */
  verifiedOn: string;
  /** The honest head-to-head rows. */
  rows: ComparisonRow[];
  /** Where the competitor may genuinely be the better pick (no dishonest table). */
  counterPositioning: string[];
  faqs: ComparisonFaq[];
}

/**
 * Shared Vewport-side facts, mirrored from pricing.ts + MARKETING-STRATEGY.md so
 * every comparison states us consistently. Competitor cells are per-entry.
 */
const VEWPORT = {
  pricing: 'Flat per-workspace pricing with screens bundled — Free, €15 (3 screens), €50 (10 screens), or Custom from €5/screen. No per-screen license.',
  hardware: 'Any modern browser — smart TV, laptop, Raspberry Pi, kiosk tablet. 6-character pairing, no app to install, no proprietary box.',
  hosting: 'EU-hosted by default; self-hostable via an Odoo distribution.',
  minimums: 'Start free on 1 screen; no Enterprise screen minimum.',
  offline: 'Offline-tolerant playback: the screen keeps running its cached schedule if the connection drops, then resyncs.',
} as const;

export const COMPARISONS: ReadonlyArray<Comparison> = [
  {
    slug: 'yodeck',
    competitor: 'Yodeck',
    metaTitle: 'Vewport vs Yodeck — a flat-priced, no-lock-in alternative',
    metaDescription:
      'Comparing Vewport and Yodeck for digital signage: flat per-workspace pricing vs per-screen, any browser vs a Yodeck player, and EU hosting. Facts as of June 2026.',
    h1: 'Vewport vs Yodeck',
    intro:
      'Looking for a Yodeck alternative? Both run digital signage on small, cheap hardware. The core difference is the pricing model and the player: Vewport is flat per-workspace pricing on any browser with no proprietary box, where Yodeck prices per screen and leans on its own Raspberry-Pi player. Competitor facts below are list-level as of June 2026 — re-check before you buy.',
    verifiedOn: 'June 2026',
    rows: [
      { dimension: 'Pricing model', vewport: VEWPORT.pricing, competitor: 'Priced per screen / player, monthly or annual; list prices rose in 2026.' },
      { dimension: 'Hardware', vewport: VEWPORT.hardware, competitor: 'Optimised around the Yodeck Player (a provided/again-billed Raspberry Pi); other devices are secondary.' },
      { dimension: 'Hosting & data residency', vewport: VEWPORT.hosting, competitor: 'Cloud SaaS; no first-class EU self-host distribution.' },
      { dimension: 'Getting started', vewport: VEWPORT.minimums, competitor: 'Generous free tier for 1 screen; scales per screen after.' },
      { dimension: 'Offline playback', vewport: VEWPORT.offline, competitor: 'Player caches content and plays offline as well.' },
    ],
    counterPositioning: [
      'Yodeck is a mature, widely-deployed product with a large template gallery and years of operational history — Vewport is in public beta.',
      'If you specifically want a single vendor to ship and warranty the player hardware, Yodeck’s provided-player model is a genuine convenience; Vewport is deliberately hardware-agnostic and does not sell devices.',
    ],
    faqs: [
      {
        q: 'Is Vewport a good Yodeck alternative?',
        a: 'If per-screen pricing or being tied to a specific player is your pain, yes: Vewport uses flat per-workspace pricing with screens bundled and runs on any browser-equipped screen with no proprietary box. If you want a vendor-shipped, warrantied player, Yodeck’s model may suit you better.',
      },
      {
        q: 'Do I have to buy Vewport hardware to switch?',
        a: 'No. Vewport runs in any modern browser — a smart TV, an old laptop, a Raspberry Pi, or a kiosk tablet — paired with a 6-character code. There is no Vewport device to buy and no per-device license.',
      },
      {
        q: 'How does pricing compare?',
        a: 'Vewport is flat per workspace with screens bundled (Free, €15/3 screens, €50/10 screens, or Custom from €5/screen). Yodeck prices per screen. For a multi-screen fleet the flat model is usually more predictable; always price your exact screen count on both.',
      },
    ],
  },
  {
    slug: 'screencloud',
    competitor: 'ScreenCloud',
    metaTitle: 'Vewport vs ScreenCloud — flat pricing, any screen, EU-hosted',
    metaDescription:
      'Comparing Vewport and ScreenCloud for digital signage: flat per-workspace pricing, no per-device player, and EU hosting by default. Facts as of June 2026.',
    h1: 'Vewport vs ScreenCloud',
    intro:
      'Considering a ScreenCloud alternative? Both are browser-friendly cloud signage platforms. Vewport’s wedge is price and access: flat per-workspace pricing with no per-device player, and EU hosting by default. Competitor facts below are list-level as of June 2026; re-check before purchasing.',
    verifiedOn: 'June 2026',
    rows: [
      { dimension: 'Pricing model', vewport: VEWPORT.pricing, competitor: 'Per-screen pricing; higher tiers and an Enterprise plan for larger fleets.' },
      { dimension: 'Hardware', vewport: VEWPORT.hardware, competitor: 'Runs on many devices but promotes its own ScreenCloud OS / player hardware.' },
      { dimension: 'Entry / minimums', vewport: VEWPORT.minimums, competitor: 'Enterprise tier has commonly carried a screen minimum (~25 screens).' },
      { dimension: 'Hosting & data residency', vewport: VEWPORT.hosting, competitor: 'Cloud SaaS; no first-class EU self-host distribution.' },
      { dimension: 'Offline playback', vewport: VEWPORT.offline, competitor: 'Caches content for offline playback.' },
    ],
    counterPositioning: [
      'ScreenCloud is an established platform with a deep app/integration marketplace and a large customer base; Vewport is a public-beta challenger.',
      'If your team relies on a specific ScreenCloud integration or its managed player hardware, that ecosystem is a real advantage today.',
    ],
    faqs: [
      {
        q: 'Is Vewport a good ScreenCloud alternative?',
        a: 'If you want flat per-workspace pricing, no per-device player, and EU hosting, Vewport is a strong fit. If you depend on a specific ScreenCloud integration or its managed hardware, weigh that ecosystem too.',
      },
      {
        q: 'Is there a screen minimum to get started?',
        a: 'No. Vewport starts free on 1 screen and scales with bundled-screen plans or a Custom builder — there is no Enterprise screen minimum.',
      },
      {
        q: 'Where is my data hosted?',
        a: 'Vewport is EU-hosted by default, and a self-host distribution via Odoo runs the whole stack on your own infrastructure when compliance requires it.',
      },
    ],
  },
  {
    slug: 'optisigns',
    competitor: 'OptiSigns',
    metaTitle: 'Vewport vs OptiSigns — bundled-screen pricing, EU-hosted',
    metaDescription:
      'Comparing Vewport and OptiSigns for digital signage: flat per-workspace pricing with bundled screens, any browser, and EU hosting by default. Facts as of June 2026.',
    h1: 'Vewport vs OptiSigns',
    intro:
      'Evaluating an OptiSigns alternative? Both run on a wide range of devices. Vewport differs on the commercial model — flat per-workspace pricing with screens bundled rather than a per-screen monthly fee — plus EU hosting by default. Competitor facts below are list-level as of June 2026; re-check before buying.',
    verifiedOn: 'June 2026',
    rows: [
      { dimension: 'Pricing model', vewport: VEWPORT.pricing, competitor: 'Per-screen monthly pricing, with a Pro/Enterprise split for advanced features.' },
      { dimension: 'Hardware', vewport: VEWPORT.hardware, competitor: 'Broad device support; also sells/recommends player hardware.' },
      { dimension: 'Entry / minimums', vewport: VEWPORT.minimums, competitor: 'Enterprise tiers can carry screen minimums for the best per-screen rate.' },
      { dimension: 'Hosting & data residency', vewport: VEWPORT.hosting, competitor: 'Cloud SaaS; no first-class EU self-host distribution.' },
      { dimension: 'Operator depth', vewport: 'Compositions, playlists, video walls, scheduling (incl. sleep/blanking), HLS livestream, proof-of-play — included on every plan.', competitor: 'Strong feature set; some capabilities split across Pro/Enterprise add-ons.' },
    ],
    counterPositioning: [
      'OptiSigns has a large app/integration library and a long track record; Vewport is in public beta.',
      'If a specific OptiSigns app integration is core to your use case, that breadth is a real advantage today.',
    ],
    faqs: [
      {
        q: 'Is Vewport a good OptiSigns alternative?',
        a: 'If predictable flat pricing with bundled screens and EU hosting matter to you, Vewport fits well. If you rely on a particular OptiSigns integration, factor that in.',
      },
      {
        q: 'Does every feature come with the plan, or as add-ons?',
        a: 'On Vewport every feature — designer, compositions, playlists, video walls, scheduling, HLS livestream, analytics, and the REST API — is included on every plan. The only things that differ by plan are screens and storage; team members are unlimited on every plan.',
      },
      {
        q: 'Can I move my screens without a per-device license?',
        a: 'Yes. There is no per-device license or MAC lock; re-pair a new screen with a 6-character code in seconds.',
      },
    ],
  },
  {
    slug: 'rise-vision',
    competitor: 'Rise Vision',
    metaTitle: 'Vewport vs Rise Vision — flat-priced, EU-hosted alternative',
    metaDescription:
      'Comparing Vewport and Rise Vision for digital signage: flat per-workspace pricing, EU hosting, and a browser player vs Rise Vision’s education focus. Facts as of June 2026.',
    h1: 'Vewport vs Rise Vision',
    intro:
      'Looking for a Rise Vision alternative? Rise Vision is a long-established platform, especially popular in schools. Vewport’s difference is the commercial model and hosting: flat per-workspace pricing with screens bundled, EU hosting by default, and a browser player with no per-device license. Competitor facts below are list-level as of June 2026 — re-check before you buy.',
    verifiedOn: 'June 2026',
    rows: [
      { dimension: 'Pricing model', vewport: VEWPORT.pricing, competitor: 'A free tier plus paid plans; paid pricing scales with the number of displays.' },
      { dimension: 'Hardware', vewport: VEWPORT.hardware, competitor: 'Runs on media players and Chrome devices; recommends specific player hardware.' },
      { dimension: 'Hosting & data residency', vewport: VEWPORT.hosting, competitor: 'Cloud SaaS, US-based; no first-class EU self-host distribution.' },
      { dimension: 'Best known for', vewport: 'A general-purpose platform across restaurants, retail, offices, gyms, healthcare and more.', competitor: 'Especially strong in K-12 education, with a large template library.' },
      { dimension: 'Offline playback', vewport: VEWPORT.offline, competitor: 'Caches content for offline playback as well.' },
    ],
    counterPositioning: [
      'Rise Vision is mature and exceptionally well-established in education, with a big template gallery and a large install base; Vewport is in public beta.',
      'If you run school signage and want education-specific templates and an active community, Rise Vision is a proven, strong fit.',
    ],
    faqs: [
      {
        q: 'Is Vewport a good Rise Vision alternative?',
        a: 'If you want flat per-workspace pricing, EU hosting, and a browser player with no per-device license, yes. If you specifically need Rise Vision’s education template library and community, weigh that too.',
      },
      {
        q: 'Where is my data hosted?',
        a: 'Vewport is EU-hosted by default, with an Odoo self-host distribution when compliance requires it.',
      },
      {
        q: 'Do I need specific hardware?',
        a: 'No. Vewport runs in any modern browser — a smart TV, mini-PC, Raspberry Pi, or tablet — paired with a 6-character code.',
      },
    ],
  },
  {
    slug: 'novisign',
    competitor: 'NoviSign',
    metaTitle: 'Vewport vs NoviSign — flat pricing, EU-hosted, any browser',
    metaDescription:
      'Comparing Vewport and NoviSign for digital signage: flat per-workspace pricing, EU hosting, and a browser player with no per-device license. Facts as of June 2026.',
    h1: 'Vewport vs NoviSign',
    intro:
      'Considering a NoviSign alternative? NoviSign is an established player with strong interactive/touch templates. Vewport’s wedge is the commercial model and access: flat per-workspace pricing, EU hosting by default, and a browser player with no per-device license. Competitor facts below are list-level as of June 2026; re-check before purchasing.',
    verifiedOn: 'June 2026',
    rows: [
      { dimension: 'Pricing model', vewport: VEWPORT.pricing, competitor: 'Per-screen subscription, billed monthly or annually.' },
      { dimension: 'Hardware', vewport: VEWPORT.hardware, competitor: 'Android, Windows, and ChromeOS player apps you install per display.' },
      { dimension: 'Hosting & data residency', vewport: VEWPORT.hosting, competitor: 'Cloud SaaS; no first-class EU self-host distribution.' },
      { dimension: 'Strength', vewport: 'Designer, compositions, playlists, video walls, scheduling, HLS and analytics on every plan.', competitor: 'Interactive / touch templates and a long-standing widget gallery.' },
      { dimension: 'Offline playback', vewport: VEWPORT.offline, competitor: 'Player apps cache content for offline playback.' },
    ],
    counterPositioning: [
      'NoviSign is mature, with strong interactive/touch building blocks and years of operational history; Vewport is in public beta.',
      'If touch-interactive kiosks are central to your use case, NoviSign’s interactive toolkit is a genuine advantage today.',
    ],
    faqs: [
      {
        q: 'Is Vewport a good NoviSign alternative?',
        a: 'If flat per-workspace pricing, EU hosting, and a browser player with no per-device license matter to you, Vewport fits well. If interactive/touch kiosks are core, weigh NoviSign’s interactive toolkit.',
      },
      {
        q: 'Do I have to install a player app?',
        a: 'No. Vewport runs in any modern browser; pair a screen with a 6-character code — there is no app to install and no per-device license.',
      },
      {
        q: 'How is account access secured?',
        a: 'Vewport includes two-factor authentication and verified domains on every tier, including Free, and is EU-hosted by default.',
      },
    ],
  },
  {
    slug: 'telemetrytv',
    competitor: 'TelemetryTV',
    metaTitle: 'Vewport vs TelemetryTV — flat pricing, EU-hosted, any browser',
    metaDescription:
      'Comparing Vewport and TelemetryTV for digital signage: flat per-workspace pricing with bundled screens, EU hosting, and a browser player. Facts as of June 2026.',
    h1: 'Vewport vs TelemetryTV',
    intro:
      'Evaluating a TelemetryTV alternative? TelemetryTV is known for dashboards and enterprise integrations. Vewport differs on the commercial model — flat per-workspace pricing with screens bundled rather than per-screen — plus EU hosting by default. Competitor facts below are list-level as of June 2026; re-check before buying.',
    verifiedOn: 'June 2026',
    rows: [
      { dimension: 'Pricing model', vewport: VEWPORT.pricing, competitor: 'Per-device monthly subscription, billed by the number of screens.' },
      { dimension: 'Hardware', vewport: VEWPORT.hardware, competitor: 'Browser and dedicated player support; promotes recommended devices.' },
      { dimension: 'Hosting & data residency', vewport: VEWPORT.hosting, competitor: 'Cloud SaaS; no first-class EU self-host distribution.' },
      { dimension: 'Strength', vewport: 'Designer, scheduling, video walls, HLS and proof-of-play included on every plan.', competitor: 'Data dashboards and a broad set of enterprise integrations.' },
      { dimension: 'Offline playback', vewport: VEWPORT.offline, competitor: 'Caches content for offline playback.' },
    ],
    counterPositioning: [
      'TelemetryTV has a strong dashboard / data-integration story and enterprise device-fleet management; Vewport is a public-beta challenger.',
      'If live data dashboards and a specific enterprise integration are central, TelemetryTV’s breadth there is a real advantage.',
    ],
    faqs: [
      {
        q: 'Is Vewport a good TelemetryTV alternative?',
        a: 'If predictable flat pricing with bundled screens and EU hosting matter most, Vewport fits well. If you rely on TelemetryTV’s dashboards or a particular enterprise integration, factor that in.',
      },
      {
        q: 'How does pricing compare?',
        a: 'Vewport is flat per workspace with screens bundled (Free, €15/3 screens, €50/10 screens, or Custom from €5/screen); TelemetryTV bills per device. Price your exact screen count on both.',
      },
      {
        q: 'Can it show live data?',
        a: 'Vewport plays HLS livestreams and web/dashboard URLs as content; for purpose-built BI dashboards, compare your specific data sources on both platforms.',
      },
    ],
  },
  {
    slug: 'pickcel',
    competitor: 'Pickcel',
    metaTitle: 'Vewport vs Pickcel — flat pricing, EU-hosted, any browser',
    metaDescription:
      'Comparing Vewport and Pickcel for digital signage: flat per-workspace pricing, EU hosting, and a browser player with no per-device license. Facts as of June 2026.',
    h1: 'Vewport vs Pickcel',
    intro:
      'Looking for a Pickcel alternative? Pickcel runs on a broad range of operating systems and ships a wide app library. Vewport’s difference is the commercial model and hosting: flat per-workspace pricing, EU hosting by default, and a browser player with no per-device license. Competitor facts below are list-level as of June 2026; re-check before you buy.',
    verifiedOn: 'June 2026',
    rows: [
      { dimension: 'Pricing model', vewport: VEWPORT.pricing, competitor: 'Per-screen subscription, billed monthly or annually.' },
      { dimension: 'Hardware', vewport: VEWPORT.hardware, competitor: 'Player apps across Android, Windows, ChromeOS, Fire TV and more, installed per display.' },
      { dimension: 'Hosting & data residency', vewport: VEWPORT.hosting, competitor: 'Cloud SaaS; no first-class EU self-host distribution.' },
      { dimension: 'Strength', vewport: 'Every feature on every plan — designer, compositions, playlists, video walls, scheduling, HLS, analytics, API.', competitor: 'Broad OS support and a large built-in app/widget library.' },
      { dimension: 'Offline playback', vewport: VEWPORT.offline, competitor: 'Player apps cache content for offline playback.' },
    ],
    counterPositioning: [
      'Pickcel supports an unusually broad set of player operating systems and ships many built-in apps; if you need a specific OS or app, that breadth is an advantage.',
      'Pickcel is an established product with a wide customer base; Vewport is in public beta.',
    ],
    faqs: [
      {
        q: 'Is Vewport a good Pickcel alternative?',
        a: 'If you want flat per-workspace pricing, EU hosting, and a browser player with no per-device license, Vewport is a strong fit. If you depend on a specific OS player or Pickcel app, weigh that breadth.',
      },
      {
        q: 'What hardware does Vewport need?',
        a: 'Any modern browser — a smart TV, mini-PC, Raspberry Pi, or tablet — paired with a 6-character code. There is no per-device license.',
      },
      {
        q: 'Where is my data hosted?',
        a: 'Vewport is EU-hosted by default, with an Odoo self-host distribution when compliance requires it.',
      },
    ],
  },
  {
    slug: 'xibo',
    competitor: 'Xibo',
    metaTitle: 'Vewport vs Xibo — managed, EU-hosted alternative to self-hosting',
    metaDescription:
      'Comparing Vewport and Xibo for digital signage: a managed, EU-hosted, browser-based platform vs Xibo’s open-source self-hosted CMS. Facts as of June 2026.',
    h1: 'Vewport vs Xibo',
    intro:
      'Looking for a Xibo alternative? Xibo is a mature open-source signage CMS you can self-host for free, or run via its paid cloud. Vewport is a fully managed alternative: nothing to install or maintain, EU-hosted by default, a browser player with no per-device license, and flat per-workspace pricing. Competitor facts below are list-level as of June 2026; re-check before deciding.',
    verifiedOn: 'June 2026',
    rows: [
      { dimension: 'Pricing model', vewport: VEWPORT.pricing, competitor: 'Open-source CMS you can self-host for free, or a paid cloud subscription.' },
      { dimension: 'Setup & maintenance', vewport: 'Managed SaaS — nothing to install or maintain; start in minutes.', competitor: 'Self-hosting means you run and maintain the CMS server, players, and upgrades yourself.' },
      { dimension: 'Hosting & data residency', vewport: VEWPORT.hosting, competitor: 'Self-host the open-source CMS on your own infrastructure, or use Xibo’s cloud.' },
      { dimension: 'Hardware / player', vewport: VEWPORT.hardware, competitor: 'Windows and Android player software you install (and license, for the Windows player) per display.' },
      { dimension: 'Offline playback', vewport: VEWPORT.offline, competitor: 'Players cache content and play offline.' },
    ],
    counterPositioning: [
      'Xibo is open-source: if you want full control, no SaaS fee, and you are happy to run and maintain the server yourself, self-hosted Xibo is a genuinely strong option.',
      'Xibo is mature, with a large community and a deep feature set built over many years; Vewport is a public-beta managed platform.',
    ],
    faqs: [
      {
        q: 'Is Vewport a good Xibo alternative?',
        a: 'If you want a managed, no-maintenance platform — EU-hosted, browser-based, flat-priced — Vewport fits. If you specifically want to self-host open-source software and run it yourself, Xibo is a strong choice; Vewport also offers an Odoo self-host distribution if self-hosting is the goal but you want a managed product.',
      },
      {
        q: 'Is Vewport open-source?',
        a: 'Vewport is a managed platform, not an open-source project. It does offer a self-host distribution via Odoo that runs the whole stack on your own infrastructure if data residency or control is the requirement.',
      },
      {
        q: 'Do I have to maintain a server with Vewport?',
        a: 'No. The SaaS is fully managed — there is nothing to install or maintain, and screens pair in any browser with a 6-character code.',
      },
    ],
  },
  {
    slug: 'raydiant',
    competitor: 'Raydiant',
    metaTitle: 'Vewport vs Raydiant — flat-priced, EU-hosted, no per-device lock-in',
    metaDescription:
      'Comparing Vewport and Raydiant for digital signage: flat per-workspace pricing, EU hosting, and a browser player with no per-device license. Facts as of June 2026.',
    h1: 'Vewport vs Raydiant',
    intro:
      'Considering a Raydiant alternative? Raydiant focuses on in-location "experience" with an app marketplace and US-based support. Vewport’s difference is the commercial model and hosting: flat per-workspace pricing with screens bundled, EU hosting by default, and a browser player with no per-device license. Raydiant has repositioned its product recently, so check their current site; competitor facts below are list-level as of June 2026.',
    verifiedOn: 'June 2026',
    rows: [
      { dimension: 'Pricing model', vewport: VEWPORT.pricing, competitor: 'Subscription pricing; larger deployments are typically quote-based.' },
      { dimension: 'Hardware', vewport: VEWPORT.hardware, competitor: 'Promotes its own player device alongside other supported hardware.' },
      { dimension: 'Hosting & data residency', vewport: VEWPORT.hosting, competitor: 'US-based cloud SaaS; no first-class EU self-host distribution.' },
      { dimension: 'Approach', vewport: 'Built-in widgets (clock, weather, QR, table) and HLS included on every plan, plus a REST API.', competitor: 'A marketplace of "experience" apps and integrations.' },
      { dimension: 'Offline playback', vewport: VEWPORT.offline, competitor: 'Caches content for offline playback.' },
    ],
    counterPositioning: [
      'Raydiant centres on retail/in-location "experiences" with an app marketplace and US-based support; if those apps are core to you, that ecosystem is an advantage.',
      'Raydiant has repositioned its product line recently — check their current site for exact plans; Vewport is a public-beta challenger.',
    ],
    faqs: [
      {
        q: 'Is Vewport a good Raydiant alternative?',
        a: 'If flat per-workspace pricing, EU hosting, and a browser player with no per-device license matter to you, Vewport fits well. If a specific Raydiant experience app is central, factor that in.',
      },
      {
        q: 'Is there a per-device license?',
        a: 'No. Vewport runs in any browser and pairs with a 6-character code — there is no per-device license or vendor box required.',
      },
      {
        q: 'Where is my data hosted?',
        a: 'Vewport is EU-hosted by default, with an Odoo self-host distribution when compliance requires it.',
      },
    ],
  },
];

export const COMPARISON_SLUGS: ReadonlyArray<string> = COMPARISONS.map((c) => c.slug);

export function isComparisonSlug(slug: string): boolean {
  return COMPARISON_SLUGS.includes(slug);
}

/** Look up a comparison by slug. Throws on unknown (build-time safety). */
export function getComparison(slug: string): Comparison {
  const comparison = COMPARISONS.find((c) => c.slug === slug);
  if (!comparison) {
    throw new Error(`Unknown comparison slug: ${slug}`);
  }
  return comparison;
}
