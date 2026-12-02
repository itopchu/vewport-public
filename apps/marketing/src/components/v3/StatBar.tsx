import { cn } from '@/lib/utils';

export interface Stat {
  /** A REAL number/figure — tabular numerals. Never a fabricated count. */
  value: string;
  label: string;
}

/**
 * A hairline-divided row of big tabular-numeral figures with mono captions.
 * Uses the `gap-px` + `bg-line` cell trick so the dividers are crisp 1px
 * instrument seams. Only substantiated numbers belong here.
 */
export function StatBar({ stats, className }: { stats: Stat[]; className?: string }): JSX.Element {
  return (
    <dl
      className={cn(
        'grid grid-cols-2 gap-px overflow-hidden rounded-md border border-line bg-line sm:grid-cols-3',
        className,
      )}
    >
      {stats.map((stat) => (
        <div key={stat.label} className="flex flex-col gap-1.5 bg-bg-raised p-4 sm:p-5">
          <dd className="t-stat whitespace-nowrap text-ink-1">{stat.value}</dd>
          <dt className="text-xs font-medium uppercase tracking-wider text-ink-3">{stat.label}</dt>
        </div>
      ))}
    </dl>
  );
}
