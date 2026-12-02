import { SectionHead } from '@/components/v3/SectionHead';
import { Panel } from '@/components/v3/Panel';
import { SupportMark } from '@/components/v3/SupportMark';
import { cn } from '@/lib/utils';
import { TIERS, UNIVERSAL_FEATURES, type Tier } from '@/lib/pricing';

/**
 * Compare every plan. THIS is the one place a check mark is functional: a ✓
 * (accent-fg) means included, an em-dash — (ink-3) means not — and they are far
 * more compact than the word. The differentiating rows render real values
 * (screens / storage / team members); the universal block renders the same ✓ down every
 * column to prove "every feature, every plan". The Professional column carries
 * the single faint accent-soft wash. Hairline row dividers, tabular cells.
 */

interface DiffRow {
  label: string;
  pick: (t: Tier) => string;
}

const DIFFERENTIATING_ROWS: DiffRow[] = [
  {
    label: 'Screens',
    pick: (t) => (t.quotas.screens === null ? 'Your choice' : String(t.quotas.screens)),
  },
  { label: 'Storage', pick: (t) => t.quotas.storage },
  {
    // Deliberately identical down the row: unlimited team membership is the
    // selling point against per-seat rivals, so it earns a headline row.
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
      t.quotas.freePeriodMonths === null ? '—' : `${t.quotas.freePeriodMonths} months`,
  },
];

export function ComparisonMatrix(): JSX.Element {
  return (
    <section className="border-t border-line/60 bg-bg-base">
      <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-16 lg:px-8 lg:py-24">
        <SectionHead
          title="Compare every plan."
          lead="You only choose screens and storage — team members are unlimited on every plan. Every feature is included everywhere — no asterisks, no surprises."
        />

        <Panel className="mt-8 overflow-x-auto p-0 [scrollbar-width:thin] [mask-image:linear-gradient(to_right,black_88%,transparent)] sm:mt-10 sm:[mask-image:none] [&>table]:snap-x sm:[&>table]:snap-none">
          <table className="w-full min-w-[40rem] table-fixed border-collapse text-sm">
            <thead>
              <tr className="border-b border-line">
                <th
                  scope="col"
                  className="t-label sticky left-0 z-10 w-36 bg-bg-base px-3 py-4 text-left text-ink-3 sm:w-48 sm:px-5"
                >
                  Feature
                </th>
                {TIERS.map((t) => (
                  <th
                    key={t.id}
                    scope="col"
                    className={cn(
                      't-card-title snap-start px-2 py-4 text-center sm:snap-align-none sm:px-3',
                      t.highlight ? 'bg-accent-soft text-accent-fg' : 'text-ink-1',
                    )}
                  >
                    {t.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {DIFFERENTIATING_ROWS.map((row) => (
                <tr
                  key={row.label}
                  className="border-t border-line/60 transition-colors hover:bg-bg-elevated"
                >
                  <th scope="row" className="sticky left-0 z-10 bg-bg-base px-3 py-3 text-left font-normal text-ink-2 sm:px-5">
                    {row.label}
                  </th>
                  {TIERS.map((t) => (
                    <td
                      key={t.id}
                      className={cn(
                        'snap-start px-2 py-3 text-center tnum sm:snap-align-none sm:px-3',
                        t.highlight ? 'bg-accent-soft text-ink-1' : 'text-ink-2',
                      )}
                    >
                      <Cell value={row.pick(t)} highlight={t.highlight} />
                    </td>
                  ))}
                </tr>
              ))}

              <tr className="hidden border-t border-line bg-bg-elevated/60 sm:table-row">
                <th
                  scope="row"
                  colSpan={TIERS.length + 1}
                  className="t-label px-5 py-3 text-left text-accent-fg"
                >
                  Included on every plan
                </th>
              </tr>
              {UNIVERSAL_FEATURES.map((feature) => (
                <tr
                  key={feature}
                  className="hidden border-t border-line/60 transition-colors hover:bg-bg-elevated sm:table-row"
                >
                  <th scope="row" className="sticky left-0 z-10 bg-bg-base px-3 py-3 text-left font-normal text-ink-2 sm:px-5">
                    {feature}
                  </th>
                  {TIERS.map((t) => (
                    <td
                      key={t.id}
                      className={cn(
                        'snap-start px-2 py-3 text-center sm:snap-align-none sm:px-3',
                        t.highlight && 'bg-accent-soft',
                      )}
                    >
                      <Cell value="✓" highlight={t.highlight} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>

        {/* Mobile-only: the all-✓ universal rows collapse to a compact 2-col
            check-list — same UNIVERSAL_FEATURES array, so content parity holds. */}
        <Panel className="mt-4 sm:hidden">
          <h3 className="t-label text-accent-fg">Included on every plan</h3>
          <ul className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 text-sm text-ink-2">
            {UNIVERSAL_FEATURES.map((feature) => (
              <li key={feature} className="flex min-w-0 items-center gap-2">
                <SupportMark included />
                <span className="min-w-0 break-words">{feature}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </section>
  );
}

function Cell({ value, highlight }: { value: string; highlight?: boolean }): JSX.Element {
  if (value === '✓') {
    return <SupportMark included />;
  }
  if (value === '—') {
    return <SupportMark included={false} />;
  }
  return <span className={highlight ? 'text-ink-1' : undefined}>{value}</span>;
}
