/**
 * Pricing FAQ — the SINGLE source for both the visible <dl> (PricingFaqV2)
 * and the FAQPage JSON-LD emitted by the pricing route. Lifted out of
 * routes/pricing.tsx (where it was a local literal) so the rendered Q/A and
 * the structured data can never drift apart. Copy is verbatim — do not edit
 * the wording without an explicit content decision (Rule 1).
 */
export const PRICING_FAQS = [
  {
    q: 'What is the difference between the plans?',
    a: 'Only two things: screens and storage — plus the Free plan shows a small Vewport mark on the screen and runs for 1 month. Team members are unlimited on every plan, and every feature is identical on every plan: unlimited designs, compositions, playlists, video walls and recordings, and all editor tools, widgets, streaming, analytics, scheduling and the REST API.',
  },
  {
    q: 'What counts as a screen?',
    a: 'Each connected display is one screen. Pair it once with a 6-character code; the same screen can show different content on different schedules without using extra slots. On Custom, each screen also brings 5 GB of storage with it.',
  },
  {
    q: 'How does the Custom plan work?',
    a: 'Pick the number of screens — the price is screens × €5 per month. Each screen includes 5 GB of storage, so storage scales automatically; it is never sold separately. Team members are unlimited, same as every plan. Custom is self-serve, so you start in minutes without a sales call.',
  },
  {
    q: 'How many team members can I invite?',
    a: 'As many as you like — team membership is unlimited on every plan, including Free. There are no seats, no seat add-ons, and no per-seat fees; rivals that charge per user are charging for something Vewport gives you outright.',
  },
  {
    q: 'What counts toward my storage?',
    a: 'Storage covers everything you create in the workspace — uploaded media plus your designs, compositions, playlists and recordings. Media you reference in more than one place is counted once, not per use.',
  },
  {
    q: 'Can I change plans later?',
    a: 'Yes — upgrade, downgrade, or switch to Custom anytime from the dashboard. Annual plans pro-rate the difference; monthly plans take effect on the next billing date.',
  },
  {
    q: 'Can I self-host?',
    a: 'Self-hosting is coming — an Odoo distribution that runs the entire stack on your own infrastructure as a one-time purchase is in development (upcoming). Until then, Vewport is EU-hosted by default.',
  },
] as const;
