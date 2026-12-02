import { SectionHead } from '@/components/v3/SectionHead';
import { Panel } from '@/components/v3/Panel';
import { UNIVERSAL_FEATURES } from '@/lib/pricing';

/**
 * The differentiator, made visible: only two things are metered. The two
 * dials sit up top as their own cards; everything else is shown as a grid of
 * capabilities that are simply INCLUDED on every plan, with no quota. Team
 * members are unlimited on every plan — they are called out in the lead, not
 * metered. We avoid the blanket word "Unlimited" on capabilities that are not
 * a quantity — "Included · no quotas" is the honest framing there. The example
 * meter figures are tabular so they read as real, aligned numbers.
 */

interface Meter {
  label: string;
  /** Illustrative example value (Professional plan). */
  example: string;
  /** Plain-language hint. */
  hint: string;
  /** Illustrative fill, 0–1 — communicates "this is the dial you turn". */
  fill: number;
}

const METERS: Meter[] = [
  { label: 'Screens', example: '10', hint: 'Each connected display. Bundled per plan; dial any number on Custom.', fill: 0.62 },
  { label: 'Storage', example: '50 GB', hint: 'For all your media and content. On Custom it scales with screens.', fill: 0.5 },
];

export function LimitsRail(): JSX.Element {
  return (
    <section className="border-t border-line/60 bg-bg-base">
      <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
        <SectionHead
          title="Only two things are metered."
          lead="Pricing is flat: you pay for screens and storage — nothing else. Team members are unlimited on every plan, and every tool, widget, and integration is included, with no quota and no upsell."
        />

        {/* The two dials — the only things you choose. */}
        <ul className="mt-8 grid grid-cols-2 gap-2 sm:grid-cols-2 sm:gap-4">
          {METERS.map((meter) => (
            <Panel as="li" interactive key={meter.label} className="flex min-w-0 flex-col p-4 sm:p-6">
              <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
                <span className="t-card-title text-ink-1">{meter.label}</span>
                <span className="tnum text-xl font-semibold text-accent-fg sm:text-2xl">{meter.example}</span>
              </div>
              <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-bg-inset">
                <div
                  className="h-full rounded-full bg-accent"
                  style={{ width: `${Math.round(meter.fill * 100)}%` }}
                  aria-hidden
                />
              </div>
              <p className="mt-3 text-xs text-ink-3">{meter.hint}</p>
            </Panel>
          ))}
        </ul>
        <p className="mt-3 text-xs text-ink-3">
          Example figures shown — the Professional plan. Dial them to any size on Custom.
        </p>

        {/* Everything else — included, no quota. */}
        <Panel className="mt-5 p-5 sm:p-7">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <h3 className="t-card-title text-ink-1">Everything else is included</h3>
            <span className="text-xs font-semibold uppercase tracking-wider text-accent-fg">
              No quotas · on every plan
            </span>
          </div>
          <ul className="mt-5 grid grid-cols-2 gap-x-5 gap-y-2.5 text-sm text-ink-2 sm:grid-cols-2 lg:grid-cols-3">
            {UNIVERSAL_FEATURES.map((feature) => (
              <li
                key={feature}
                className="flex min-w-0 items-center gap-2.5 border-b border-line/50 pb-3 last:border-0"
              >
                <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-fg" />
                <span>{feature}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </section>
  );
}
