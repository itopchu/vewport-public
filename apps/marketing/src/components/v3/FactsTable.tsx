import { cn } from '@/lib/utils';
import { QUICK_FACTS } from '@/lib/seo/facts';
import { Panel } from './Panel';

/**
 * The honest, verifiable alternative to the fabricated "190,000 screens" stat
 * band competitors use (and which Vewport, in beta, cannot fake). Renders the
 * canonical `QUICK_FACTS` as a clean label/value spec table with hairline row
 * dividers — sourced from `lib/seo/facts` so it can never drift from `/llms.txt`.
 * Tabular numerals keep the values aligned; no icons, no codes.
 */
export function FactsTable({ className }: { className?: string }): JSX.Element {
  return (
    <Panel className={cn(className)}>
      <dl className="-m-5 divide-y divide-line sm:-m-6">
        {QUICK_FACTS.map((fact) => (
          <div
            key={fact.label}
            className="flex flex-col gap-1 px-5 py-3 transition-colors hover:bg-bg-elevated sm:flex-row sm:items-baseline sm:gap-5 sm:px-6 sm:py-3.5"
          >
            <dt className="w-32 shrink-0 text-sm font-medium text-ink-3 sm:w-40">{fact.label}</dt>
            <dd className="tnum text-sm text-ink-1">{fact.value}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}
