/**
 * Vertical landing-page content registry.
 *
 * One typed entry per industry vertical. Drives the shared
 * `routes/use-cases/vertical-page.tsx` renderer (hero → Quick Facts answer
 * block → pain points → capabilities → FAQ → related docs), the per-page
 * metadata, and the FAQPage/SoftwareApplication/Breadcrumb JSON-LD.
 *
 * Mirrors the proven `content/user-guide/registry.ts` pattern: a typed array
 * + a slug allowlist + a throwing lookup, so an unknown slug fails the build
 * rather than 404-ing at runtime.
 *
 * EVERY claim here must be literally true of the product (the same
 * content↔structured-data parity rule the JSON-LD builders enforce). No
 * fabricated customers, logos, or metrics — category trust + real capabilities
 * only (see apps/marketing/MARKETING-STRATEGY.md).
 */

export interface VerticalQuickFact {
  label: string;
  value: string;
}

export interface VerticalCapability {
  title: string;
  body: string;
}

export interface VerticalFaq {
  q: string;
  a: string;
}

export interface Vertical {
  /** URL slug under /use-cases/. Stable across locales. */
  slug: string;
  /** Small uppercase chip above the H1. */
  eyebrow: string;
  /** <title> + OG title. */
  metaTitle: string;
  /** <meta name="description">. */
  metaDescription: string;
  /** The visible H1 (outcome-led). */
  h1: string;
  /** A quotable "Vewport for X is …" sentence for AI answer engines. */
  definition: string;
  /** Machine-readable answer block — visible AND quotable. */
  quickFacts: VerticalQuickFact[];
  /** The status-quo pain this vertical feels. */
  painPoints: string[];
  /** What Vewport does about it. */
  capabilities: VerticalCapability[];
  /** Visible FAQ — also emitted as FAQPage JSON-LD (parity). */
  faqs: VerticalFaq[];
  /** Plan we point this vertical at. */
  recommendedTier: string;
  /** Related guides to cross-link (slugs must exist under /docs). */
  relatedDocs: ReadonlyArray<{ slug: string; label: string }>;
}

export const VERTICALS: ReadonlyArray<Vertical> = [
  {
    slug: 'restaurants',
    eyebrow: 'Restaurants & cafés',
    metaTitle: 'Digital signage for restaurants & cafés',
    metaDescription:
      'Run time-of-day menu boards, daily specials, and promotions on the screens you already own — flat pricing, no per-screen license, EU-hosted.',
    h1: 'Digital menu boards that change with the day.',
    definition:
      'Vewport for restaurants is a browser-based digital-signage CMS for menu boards and promotions: design once, schedule breakfast / lunch / dinner rotations, and run every location’s screens unattended on hardware you already own.',
    quickFacts: [
      { label: 'Best for', value: 'Cafés, bistros, and multi-location restaurant groups' },
      { label: 'Runs on', value: 'Any browser screen — smart TV, mini-PC, or a $35 Raspberry Pi' },
      { label: 'Typical setup', value: '3 designs (breakfast / lunch / dinner) × 1 playlist × 1 schedule' },
      { label: 'Recommended plan', value: 'Starter (3 screens) or Professional (10 screens)' },
    ],
    painPoints: [
      'It is 11:28 on a Tuesday and the board still shows yesterday’s soup, because changing it means finding the laptop in the back office.',
      'You raised the flat-white price 30 cents and now every printed board in every café is wrong until someone reprints them.',
      'Breakfast, lunch, and happy hour each want a different board, but a static sign only shows one.',
      'Per-screen pricing turns a third location into a budget meeting.',
      'A "no signal" screen over the till at the lunch rush is the first thing the queue reads.',
    ],
    capabilities: [
      {
        title: 'Time-of-day rotation',
        body: 'Breakfast, lunch, and dinner boards flip themselves on a schedule — configure it once and forget it.',
      },
      {
        title: 'One library, every location',
        body: 'Update a dish photo or price and it pushes to every café tonight; per-store overrides let a manager swap the daily soup.',
      },
      {
        title: 'Stays on without an operator',
        body: 'Offline-tolerant playback keeps the cached menu running if the Wi-Fi drops, then resyncs automatically.',
      },
      {
        title: 'No box to buy',
        body: 'Pair a screen with a 6-character code in any browser — no proprietary player, no per-device license.',
      },
    ],
    faqs: [
      {
        q: 'Do I need special hardware for a digital menu board?',
        a: 'No. Any modern browser works — a smart-TV browser, an old laptop on HDMI, or a $35 Raspberry Pi behind the TV. Pair it with a 6-character code; there is nothing to install.',
      },
      {
        q: 'Can the menu change automatically between breakfast, lunch, and dinner?',
        a: 'Yes. Schedules rotate designs by time of day, so the board switches itself without anyone touching it.',
      },
      {
        q: 'How does pricing work across several locations?',
        a: 'Flat per-workspace pricing with screens bundled — Starter includes 3 screens, Professional 10, and Custom lets you dial in exactly how many. There is no per-screen license.',
      },
      {
        q: 'What happens if the internet drops during service?',
        a: 'The screen keeps playing its cached schedule and resyncs when the connection returns — no blank "no signal" screen.',
      },
    ],
    recommendedTier: 'Professional',
    relatedDocs: [
      { slug: 'getting-started', label: 'Getting started' },
      { slug: 'schedules', label: 'Schedules & day-parting' },
      { slug: 'media-library', label: 'Media library' },
    ],
  },
  {
    slug: 'retail',
    eyebrow: 'Retail',
    metaTitle: 'Digital signage for retail stores',
    metaDescription:
      'Promote offers, update prices, and run window and in-store displays across every store from one workspace — flat pricing, EU-hosted, no per-screen license.',
    h1: 'In-store displays that update everywhere at once.',
    definition:
      'Vewport for retail is a browser-based digital-signage CMS for promotions, price displays, and window screens: push a campaign to every store at once, schedule it, and run it unattended on commodity hardware.',
    quickFacts: [
      { label: 'Best for', value: 'Single shops through to multi-store retail chains' },
      { label: 'Runs on', value: 'Any browser screen — window display, shelf screen, or kiosk tablet' },
      { label: 'Typical setup', value: 'A promo playlist per zone (window / till / aisle) on a schedule' },
      { label: 'Recommended plan', value: 'Professional (10 screens) or Custom' },
    ],
    painPoints: [
      'The summer sale starts Friday, and on Friday someone in each store has to remember to tape up the new poster — so it goes live at 9 in one shop and noon in another.',
      'A price drop means reprinting and couriering posters to thirty stores instead of changing one design.',
      'The window screen, the till screen, and the aisle screen each want different content, and right now that is three separate jobs.',
      'Per-screen pricing makes covering a window plus three in-store displays per shop a number nobody wants to approve.',
      'Swapping seasonal artwork eats the hours that should be spent on the floor.',
    ],
    capabilities: [
      {
        title: 'Push a campaign chain-wide',
        body: 'Change the artwork once and every store updates tonight, so a promotion looks the same in every shop.',
      },
      {
        title: 'Sales that start and end themselves',
        body: 'Schedule a promotion to go live Friday and come down Sunday night — no one has to remember to swap it.',
      },
      {
        title: 'Per-store overrides',
        body: 'Run the chain-wide campaign, then let a store manager layer in a local offer.',
      },
      {
        title: 'Runs on hardware you own',
        body: 'Any browser screen pairs with a 6-character code; offline-tolerant playback keeps it live if the connection drops.',
      },
    ],
    faqs: [
      {
        q: 'Can I launch the same promotion in every store at once?',
        a: 'Yes. Update the design or playlist once and it pushes to every paired screen across every store, so the campaign is consistent everywhere.',
      },
      {
        q: 'Can a sale turn itself on and off on set dates?',
        a: 'Yes. Schedules start and end content automatically, so a weekend sale goes live and comes down without staff intervention.',
      },
      {
        q: 'What hardware do window and in-store screens need?',
        a: 'Any modern browser — a smart TV, a mini-PC, or a Raspberry Pi behind the display. No proprietary player and no per-device license.',
      },
      {
        q: 'How is it priced for a multi-store chain?',
        a: 'Flat per-workspace pricing with screens bundled; Professional includes 10 screens and Custom lets you set exactly how many. There is no per-screen bill.',
      },
    ],
    recommendedTier: 'Professional',
    relatedDocs: [
      { slug: 'getting-started', label: 'Getting started' },
      { slug: 'playlists', label: 'Playlists' },
      { slug: 'schedules', label: 'Schedules' },
    ],
  },
  {
    slug: 'office',
    eyebrow: 'Office & corporate',
    metaTitle: 'Digital signage for offices',
    metaDescription:
      'Lobby welcome screens, meeting-room signage, and internal comms across every floor and site — from one workspace, EU-hosted by default.',
    h1: 'Lobby, meeting-room, and internal-comms screens, handled.',
    definition:
      'Vewport for offices is a browser-based digital-signage CMS for reception welcome screens, meeting-room displays, and internal communications — managed centrally and run unattended on existing screens.',
    quickFacts: [
      { label: 'Best for', value: 'Offices, campuses, and multi-site companies' },
      { label: 'Runs on', value: 'Any browser screen — lobby TV, meeting-room display, hallway panel' },
      { label: 'Security', value: 'Two-factor authentication and verified domains; EU-hosted by default' },
      { label: 'Recommended plan', value: 'Professional or Custom' },
    ],
    painPoints: [
      'The lobby screen still welcomes a partner who visited in March, because the file lives on one person’s laptop and they are on holiday.',
      'A floor-wide announcement — a fire drill at 15:00, a town hall moved — has no fast channel that actually reaches every screen.',
      'IT will not approve a new SaaS unless access is properly controlled and the data stays in the EU.',
      'Per-screen pricing makes wiring up reception, the canteen, and every meeting-room display hard to sign off.',
    ],
    capabilities: [
      {
        title: 'Reception & visitor welcome',
        body: 'Greet visitors and meetings by name from a design anyone on the team can edit in a browser.',
      },
      {
        title: 'Internal comms, pushed instantly',
        body: 'Announcements, KPIs, and safety messages update on every screen across every floor at once.',
      },
      {
        title: 'Built for IT',
        body: 'Role-based access with two-factor authentication and verified domains on every tier, EU hosting by default, and a self-host option via Odoo.',
      },
      {
        title: 'Central management across sites',
        body: 'One workspace runs every building’s screens; offline-tolerant playback keeps them live if the network blips.',
      },
    ],
    faqs: [
      {
        q: 'Does it meet IT security and EU data-residency requirements?',
        a: 'Yes. Role-based access, two-factor authentication, and verified domains are included on every tier (even Free), the platform is EU-hosted by default, and a self-host distribution via Odoo is available when compliance requires it.',
      },
      {
        q: 'Can non-technical staff update the screens?',
        a: 'Yes. Content is edited in a browser-based designer; updating the lobby message or an announcement is a matter of editing a design and publishing.',
      },
      {
        q: 'What hardware do lobby and meeting-room screens need?',
        a: 'Any modern browser — a smart TV, a mini-PC, or a small player behind the display. Pair it with a 6-character code; nothing to install.',
      },
      {
        q: 'How is it priced for a whole building?',
        a: 'Flat per-workspace pricing with screens bundled; Professional includes 10 screens and Custom lets you set exactly how many — no per-screen license.',
      },
    ],
    recommendedTier: 'Professional',
    relatedDocs: [
      { slug: 'getting-started', label: 'Getting started' },
      { slug: 'admin-guide', label: 'Admin & team' },
      { slug: 'compositions', label: 'Compositions' },
    ],
  },
  {
    slug: 'gyms',
    eyebrow: 'Gyms & fitness',
    metaTitle: 'Digital signage for gyms & fitness studios',
    metaDescription:
      'Show class schedules, membership promotions, and member announcements on studio and lobby screens — flat pricing, no per-screen license, runs on any browser.',
    h1: 'Class schedules and promos on every studio screen.',
    definition:
      'Vewport for gyms is a browser-based digital-signage CMS for class timetables, membership promotions, and studio announcements — scheduled to the day and run unattended on the screens you already have.',
    quickFacts: [
      { label: 'Best for', value: 'Gyms, boutique studios, and multi-club operators' },
      { label: 'Runs on', value: 'Any browser screen — lobby TV, studio display, or tablet' },
      { label: 'Typical setup', value: 'A timetable design plus a promo playlist on a weekly schedule' },
      { label: 'Recommended plan', value: 'Starter or Professional' },
    ],
    painPoints: [
      'Monday’s 18:30 spin class moved to 19:00, and the printed timetable by the door still says 18:30 all week.',
      'The joining offer, the PT promo, and the new class all want airtime, but one laminated poster shows one of them.',
      'Per-screen pricing makes putting a screen in the lobby of all four clubs an expense nobody wants to defend.',
      'A studio screen goes dark on Saturday and nobody notices until a member mentions it on Monday.',
    ],
    capabilities: [
      {
        title: 'Weekly timetable on a schedule',
        body: 'Publish the class timetable and schedule changes ahead of time so the board is always current.',
      },
      {
        title: 'Rotate membership promotions',
        body: 'Cycle joining offers, personal-training promos, and class highlights in a playlist instead of one static sign.',
      },
      {
        title: 'One library across clubs',
        body: 'Update a promotion once and it appears on every club’s screens; runs on the cheap hardware already on the wall.',
      },
      {
        title: 'Stays on by itself',
        body: 'Offline-tolerant playback keeps the cached timetable running through a network blip and resyncs automatically.',
      },
    ],
    faqs: [
      {
        q: 'Can I update the class timetable every week without a designer?',
        a: 'Yes. Edit the timetable design in a browser and publish; you can also schedule next week’s version ahead of time so it switches over on its own.',
      },
      {
        q: 'Can I run different content across multiple clubs?',
        a: 'Yes. One workspace manages every club’s screens, with chain-wide content plus per-location overrides.',
      },
      {
        q: 'What hardware do studio screens need?',
        a: 'Any modern browser — a smart TV, a mini-PC, or a tablet. Pair it with a 6-character code; nothing to install.',
      },
      {
        q: 'How is it priced for several clubs?',
        a: 'Flat per-workspace pricing with screens bundled; Professional includes 10 screens and Custom lets you choose exactly how many.',
      },
    ],
    recommendedTier: 'Professional',
    relatedDocs: [
      { slug: 'getting-started', label: 'Getting started' },
      { slug: 'schedules', label: 'Schedules' },
      { slug: 'playlists', label: 'Playlists' },
    ],
  },
  {
    slug: 'healthcare',
    eyebrow: 'Healthcare & clinics',
    metaTitle: 'Digital signage for clinics & healthcare',
    metaDescription:
      'Waiting-room information, wayfinding, and patient messaging on clinic screens — EU-hosted by default, run unattended on existing displays.',
    h1: 'Calm, current waiting-room and wayfinding screens.',
    definition:
      'Vewport for healthcare is a browser-based digital-signage CMS for waiting-room information, wayfinding, and patient messaging — EU-hosted by default, managed centrally, and run unattended on existing screens.',
    quickFacts: [
      { label: 'Best for', value: 'Clinics, practices, and multi-site healthcare groups' },
      { label: 'Runs on', value: 'Any browser screen — waiting-room TV, reception, corridor panel' },
      { label: 'Compliance', value: 'EU data residency by default; two-factor authentication; self-host via Odoo' },
      { label: 'Recommended plan', value: 'Professional or Custom' },
    ],
    painPoints: [
      'The waiting-room screen still lists the flu-clinic dates from two winters ago, because updating it means walking a USB stick from room to room.',
      'Wayfinding to the new wing is a laminated A4 taped to the wall, and nobody owns keeping it current.',
      'Procurement will not touch a US-hosted SaaS, so most signage tools are off the table before the demo.',
      'Per-screen pricing makes covering reception, each waiting room, and the corridors across every site hard to approve.',
    ],
    capabilities: [
      {
        title: 'Waiting-room information',
        body: 'Opening hours, health messaging, and announcements stay current — edited in a browser and published in seconds.',
      },
      {
        title: 'Wayfinding',
        body: 'Build directory and wayfinding designs once and run them on corridor and reception screens across the site.',
      },
      {
        title: 'Built for compliance',
        body: 'EU data residency by default, two-factor authentication and verified domains on every tier, and a self-host distribution via Odoo when the data must stay on your own infrastructure.',
      },
      {
        title: 'Central, unattended operation',
        body: 'One workspace runs every site’s screens; offline-tolerant playback keeps them live through a network outage.',
      },
    ],
    faqs: [
      {
        q: 'Is patient and content data kept in the EU?',
        a: 'Yes. Vewport is EU-hosted by default. For stricter requirements, a self-host distribution via Odoo runs the whole stack on your own infrastructure.',
      },
      {
        q: 'Can it run on-premises / self-hosted?',
        a: 'Yes. Alongside the EU-hosted SaaS, an Odoo self-host distribution lets you run the platform entirely on your own infrastructure when compliance requires it.',
      },
      {
        q: 'What hardware do waiting-room screens need?',
        a: 'Any modern browser — a smart TV, a mini-PC, or a small player behind the display. Pair it with a 6-character code; nothing to install.',
      },
      {
        q: 'How is it priced across multiple sites?',
        a: 'Flat per-workspace pricing with screens bundled; Professional includes 10 screens and Custom lets you dial in exactly how many — no per-screen license.',
      },
    ],
    recommendedTier: 'Custom',
    relatedDocs: [
      { slug: 'getting-started', label: 'Getting started' },
      { slug: 'admin-guide', label: 'Admin & team' },
      { slug: 'screens-and-pairing', label: 'Screens & pairing' },
    ],
  },
  {
    slug: 'education',
    eyebrow: 'Schools & campuses',
    metaTitle: 'Digital signage for schools & campuses',
    metaDescription:
      'Run hallway notices, cafeteria menus, event boards, and emergency messages across every screen on campus — flat pricing, EU-hosted by default.',
    h1: 'Campus screens that keep students in the loop.',
    definition:
      'Vewport for education is a browser-based digital-signage CMS for schools and campuses: run hallway notices, cafeteria menus, schedules, and event boards across every building from one workspace — on the screens and players you already own.',
    quickFacts: [
      { label: 'Best for', value: 'Schools, colleges, universities, and multi-campus districts' },
      { label: 'Runs on', value: 'Any browser screen — hallway TV, lab display, or a Raspberry Pi' },
      { label: 'Typical setup', value: 'A playlist per zone (entrance / cafeteria / department) on a schedule' },
      { label: 'Recommended plan', value: 'Professional (10 screens) or Custom' },
    ],
    painPoints: [
      'The cafeteria menu and the exam timetable on the hallway board went out of date the morning after they were printed.',
      'Every department wants its own screen, but IT cannot log into a dozen of them each week to swap the content.',
      'Per-screen pricing makes covering the entrance, the library, the cafeteria, and each department block expensive fast.',
      'A snow-day closure or a lockdown notice has to hit every screen on campus at once, then clear itself afterwards.',
    ],
    capabilities: [
      {
        title: 'One workspace, every building',
        body: 'Manage entrance, cafeteria, library, and department screens from a single account; roles let each team edit only its own content.',
      },
      {
        title: 'Schedule the school day',
        body: 'Bell-schedule rotations, lunch menus, and event countdowns flip themselves by time of day and day of week.',
      },
      {
        title: 'Push to every screen at once',
        body: 'A campus-wide notice or emergency message can take over every screen, then restore the normal loop automatically when it is cleared.',
      },
      {
        title: 'No box, no per-device license',
        body: 'Pair any browser screen with a 6-character code; staff access is role-based, with two-factor authentication on every tier.',
      },
    ],
    faqs: [
      {
        q: 'Can different departments manage their own screens?',
        a: 'Yes. Roles (Owner / Admin / Editor / Viewer) let each team edit its own content while IT keeps overall control, all in one workspace.',
      },
      {
        q: 'Can we push an emergency or weather message to all screens?',
        a: 'Yes. A priority message can take over every screen at once and then restore the normal schedule automatically when it is cleared.',
      },
      {
        q: 'What hardware do campus screens need?',
        a: 'Any modern browser — a hallway smart TV, a lab PC, or a small player behind the display. Pair it with a 6-character code; nothing to install.',
      },
      {
        q: 'How is it priced for a whole campus?',
        a: 'Flat per-workspace pricing with screens bundled; Professional includes 10 screens and Custom lets you dial in exactly how many — no per-screen license.',
      },
    ],
    recommendedTier: 'Custom',
    relatedDocs: [
      { slug: 'getting-started', label: 'Getting started' },
      { slug: 'schedules', label: 'Schedules' },
      { slug: 'screens-and-pairing', label: 'Screens & pairing' },
    ],
  },
  {
    slug: 'hospitality',
    eyebrow: 'Hotels & hospitality',
    metaTitle: 'Digital signage for hotels & hospitality',
    metaDescription:
      'Run lobby welcome screens, event-day directories, wayfinding, and outlet menus across the property from one workspace — flat pricing, EU-hosted, no per-screen license.',
    h1: 'Lobby and event screens that always look on-brand.',
    definition:
      'Vewport for hospitality is a browser-based digital-signage CMS for hotels and venues: run lobby welcome screens, daily event directories, wayfinding, and outlet menus across the whole property from one workspace, on hardware you already own.',
    quickFacts: [
      { label: 'Best for', value: 'Hotels, resorts, conference venues, and hospitality groups' },
      { label: 'Runs on', value: 'Any browser screen — lobby TV, meeting-room display, or kiosk' },
      { label: 'Typical setup', value: 'A playlist per area (lobby / events / F&B) on a daily schedule' },
      { label: 'Recommended plan', value: 'Professional (10 screens) or Custom' },
    ],
    painPoints: [
      'At 7am the duty manager retypes the day’s conferences into the lobby directory by hand, room by room, before the first delegates arrive.',
      'Each property edits its own lobby screen, so the welcome slide looks different — and a little off-brand — at every site.',
      'Per-screen pricing adds up fast across a lobby, the meeting-room corridor, the bar, and the restaurant.',
      'A frozen or "no signal" screen in the lobby is the first thing a guest sees at check-in.',
    ],
    capabilities: [
      {
        title: 'Daily event directories',
        body: 'Schedule the day’s meetings and functions to appear by time, then roll over automatically the next morning.',
      },
      {
        title: 'On-brand, centrally managed',
        body: 'Design once and reuse across every property; roles keep edits in the right hands.',
      },
      {
        title: 'Wayfinding and outlet menus',
        body: 'Run directional screens and restaurant or bar menus from the same workspace as the lobby boards.',
      },
      {
        title: 'Stays on for arriving guests',
        body: 'Offline-tolerant playback keeps the lobby loop running through a network drop and resyncs on its own.',
      },
    ],
    faqs: [
      {
        q: 'Can we run different content in the lobby, meeting rooms, and restaurant?',
        a: 'Yes. Group screens by area and assign each its own playlist and schedule, all from one workspace.',
      },
      {
        q: 'How do event-day directories stay current?',
        a: 'Schedule each day’s functions to appear by time of day; the board updates itself and rolls over the next morning without manual retyping.',
      },
      {
        q: 'What hardware do property screens need?',
        a: 'Any modern browser — a lobby smart TV, a meeting-room display, or a kiosk tablet. Pair it with a 6-character code; nothing to install.',
      },
      {
        q: 'How is it priced across a property or a group of hotels?',
        a: 'Flat per-workspace pricing with screens bundled; Professional includes 10 screens and Custom lets you dial in exactly how many — no per-screen license.',
      },
    ],
    recommendedTier: 'Custom',
    relatedDocs: [
      { slug: 'getting-started', label: 'Getting started' },
      { slug: 'schedules', label: 'Schedules' },
      { slug: 'playlists', label: 'Playlists' },
    ],
  },
];

export const VERTICAL_SLUGS: ReadonlyArray<string> = VERTICALS.map((v) => v.slug);

export function isVerticalSlug(slug: string): boolean {
  return VERTICAL_SLUGS.includes(slug);
}

/** Look up a vertical by slug. Throws on an unknown slug (build-time safety). */
export function getVertical(slug: string): Vertical {
  const vertical = VERTICALS.find((v) => v.slug === slug);
  if (!vertical) {
    throw new Error(`Unknown vertical slug: ${slug}`);
  }
  return vertical;
}
