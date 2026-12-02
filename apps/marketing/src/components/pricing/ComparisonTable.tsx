import { Check } from 'lucide-react';
import { TIERS, UNIVERSAL_FEATURES, type Tier } from '@/lib/pricing';

interface Row {
  label: string;
  pick: (t: Tier) => string | boolean;
}

/**
 * The headline quota rows. The only real levers are screens, storage,
 * the Free-only watermark, and the Free-only time limit; team members
 * are deliberately shown as an all-Unlimited row (the selling point
 * against per-seat rivals). Everything else is identical across all
 * four plans and is rendered as the "Included on every plan" block
 * below.
 */
const DIFFERENTIATING_ROWS: Row[] = [
  {
    label: 'Screens',
    pick: (t) => (t.quotas.screens === null ? 'Your choice' : String(t.quotas.screens)),
  },
  {
    label: 'Storage',
    pick: (t) => t.quotas.storage,
  },
  {
    label: 'Team members',
    pick: () => 'Unlimited',
  },
  {
    label: 'On-screen watermark',
    pick: (t) => (t.quotas.watermark ? 'Yes' : '—'),
  },
  {
    label: 'Free-period limit',
    pick: (t) =>
      t.quotas.freePeriodMonths === null
        ? '—'
        : `${t.quotas.freePeriodMonths} months`,
  },
];

export function ComparisonTable(): JSX.Element {
  return (
    <section className="border-t border-line/60 bg-bg-base">
      <div className="mx-auto max-w-screen px-4 py-16 sm:px-6 lg:px-8 lg:py-24">
        <div className="mx-auto max-w-2xl text-center">
          <h2 className="font-display text-3xl font-semibold tracking-tight text-ink-1 sm:text-4xl">
            Compare every plan, side by side.
          </h2>
          <p className="mt-3 text-base text-ink-2">
            You only choose screens and storage — team members are unlimited on
            every plan. Every feature is included everywhere — no asterisks, no
            surprises.
          </p>
        </div>

        <div className="surface-card mx-auto mt-10 overflow-x-auto md:mt-14">
          <table className="w-full min-w-[44rem] table-fixed text-sm">
            <thead>
              <tr className="border-b border-line text-left">
                <th
                  scope="col"
                  className="w-44 px-4 py-3.5 font-mono text-[0.6875rem] font-medium uppercase tracking-wider text-ink-3"
                >
                  Feature
                </th>
                {TIERS.map((t) => (
                  <th
                    key={t.id}
                    scope="col"
                    className={
                      'px-3 py-3.5 text-center font-display text-base font-semibold ' +
                      (t.highlight ? 'text-accent-fg' : 'text-ink-1')
                    }
                  >
                    {t.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {DIFFERENTIATING_ROWS.map((row, i) => (
                <tr
                  key={row.label}
                  className={i > 0 ? 'border-t border-line/60' : undefined}
                >
                  <th
                    scope="row"
                    className="px-4 py-2.5 text-left font-normal text-ink-2"
                  >
                    {row.label}
                  </th>
                  {TIERS.map((t) => {
                    const value = row.pick(t);
                    return (
                      <td
                        key={t.id}
                        className={
                          'px-3 py-2.5 text-center text-sm ' +
                          (t.highlight ? 'text-ink-1' : 'text-ink-2')
                        }
                      >
                        <Cell value={value} />
                      </td>
                    );
                  })}
                </tr>
              ))}

              {/* Everything below is identical across all four plans. */}
              <tr className="border-t border-line bg-bg-raised/40">
                <th
                  scope="row"
                  colSpan={TIERS.length + 1}
                  className="px-4 py-2.5 text-left font-mono text-[0.6875rem] font-medium uppercase tracking-wider text-accent-fg"
                >
                  Included on every plan
                </th>
              </tr>
              {UNIVERSAL_FEATURES.map((feature) => (
                <tr key={feature} className="border-t border-line/60">
                  <th
                    scope="row"
                    className="px-4 py-2.5 text-left font-normal text-ink-2"
                  >
                    {feature}
                  </th>
                  {TIERS.map((t) => (
                    <td
                      key={t.id}
                      className={
                        'px-3 py-2.5 text-center text-sm ' +
                        (t.highlight ? 'text-ink-1' : 'text-ink-2')
                      }
                    >
                      <Cell value={true} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

function Cell({ value }: { value: string | boolean }): JSX.Element {
  if (value === true) {
    return (
      <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-accent-soft text-accent-fg">
        <Check className="h-3.5 w-3.5" aria-label="Included" />
      </span>
    );
  }
  if (value === '—') {
    return <span className="text-ink-3" aria-label="Not applicable">—</span>;
  }
  return <span>{value}</span>;
}
