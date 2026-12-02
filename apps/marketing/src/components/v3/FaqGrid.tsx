import { cn } from '@/lib/utils';
import { Panel } from './Panel';

interface FaqItem {
  q: string;
  a: string;
}

interface FaqGridProps {
  items: ReadonlyArray<FaqItem>;
  /** Hover affordance on the panels (used on the home FAQ). */
  interactive?: boolean;
  className?: string;
}

/**
 * The shared question/answer panel grid used by both the home and pricing FAQs.
 * Each item is a hairline Panel with the question as a card title and the answer
 * below. Consumers own their own SectionHead (their leads/cross-links differ).
 */
export function FaqGrid({ items, interactive, className }: FaqGridProps): JSX.Element {
  return (
    <dl className={cn('grid gap-3 sm:gap-4 md:grid-cols-2', className)}>
      {items.map((item) => (
        <Panel key={item.q} as="div" interactive={interactive}>
          <dt className="t-card-title text-ink-1">{item.q}</dt>
          <dd className="mt-2 text-sm leading-relaxed text-ink-2">{item.a}</dd>
        </Panel>
      ))}
    </dl>
  );
}
