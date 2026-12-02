import { cn } from '@/lib/utils';
import { Panel } from '../Panel';
import { CONTENT_MODEL } from '@/content/user-guide/registry';

interface ContentModelRowsProps {
  /** Localized header for the analogy column (i18n `modelAnalogyLabel`). */
  analogyLabel: string;
  className?: string;
}

/**
 * The "book analogy" content model rendered as a clean label/value spec table —
 * one hairline-divided row per layer (Media → Design → … → Schedule). The
 * everyday analogy sits in its own right-hand column under a SINGLE header
 * (`analogyLabel`), so the word is shown once rather than repeated on every row.
 * Mirrors the {@link FactsTable} surface: no decorative icons or step numbers.
 */
export function ContentModelRows({ analogyLabel, className }: ContentModelRowsProps): JSX.Element {
  return (
    <Panel className={cn(className)}>
      <div className="-m-5 sm:-m-6">
        {/* Single header for the analogy column — replaces the per-row prefix. */}
        <div className="flex justify-end border-b border-line px-5 py-2.5 sm:px-6">
          <span className="text-xs font-medium uppercase tracking-wider text-ink-3">
            {analogyLabel}
          </span>
        </div>
        <dl className="divide-y divide-line">
          {CONTENT_MODEL.map((step) => (
            <div
              key={step.layer}
              className="flex flex-col gap-1.5 px-5 py-3.5 transition-colors hover:bg-bg-elevated sm:flex-row sm:items-baseline sm:gap-6 sm:px-6 sm:py-4"
            >
              <dt className="w-36 shrink-0 t-card-title text-ink-1">{step.layer}</dt>
              <dd className="flex flex-1 flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
                <span className="text-sm text-ink-2">{step.what}</span>
                <span className="t-meta shrink-0 text-ink-3 sm:text-right">{step.analogy}</span>
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </Panel>
  );
}
