interface FaqItem {
  q: string;
  a: string;
}

const FAQS: FaqItem[] = [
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
    a: 'As many as you like — team membership is unlimited on every plan, including Free. There are no seats, no seat add-ons, and no per-seat fees.',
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
    a: 'Yes — Vewport has an Odoo distribution that runs the entire stack on your infrastructure as a one-time purchase. See the Odoo section for details.',
  },
];

export function PricingFaq(): JSX.Element {
  return (
    <section id="faq" className="border-t border-line/60 bg-bg-base scroll-mt-20">
      <div className="mx-auto max-w-screen px-4 py-16 sm:px-6 lg:px-8 lg:py-24">
        <div className="mx-auto max-w-2xl text-center">
          <h2 className="font-display text-3xl font-semibold tracking-tight text-ink-1 sm:text-4xl">
            Common questions.
          </h2>
        </div>
        <dl className="mx-auto mt-10 grid max-w-4xl gap-3 md:mt-14 md:grid-cols-2">
          {FAQS.map((faq) => (
            <div key={faq.q} className="surface-card p-5">
              <dt className="font-display text-base font-semibold text-ink-1">
                {faq.q}
              </dt>
              <dd className="mt-2 text-sm leading-relaxed text-ink-2">{faq.a}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
