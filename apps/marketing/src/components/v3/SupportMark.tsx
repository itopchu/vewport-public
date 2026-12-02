import { cn } from '@/lib/utils';

interface SupportMarkProps {
  included: boolean;
  /** Accessible label for the included state. */
  includedLabel?: string;
  /** Accessible label for the excluded state. */
  excludedLabel?: string;
  className?: string;
}

/**
 * The shared included-vs-not cell mark for the comparison and compatibility
 * tables: an accent check for yes, a muted em-dash for no — the one place a
 * glyph is more compact than words. Standardized here (the two tables had
 * drifted: a text check in one, a lucide icon in the other) on a single
 * text-glyph treatment with consistent a11y labels.
 */
export function SupportMark({
  included,
  includedLabel = 'Included',
  excludedLabel = 'Not included',
  className,
}: SupportMarkProps): JSX.Element {
  return included ? (
    <span className={cn('text-accent-fg', className)} aria-label={includedLabel}>
      ✓
    </span>
  ) : (
    <span className={cn('text-ink-3', className)} aria-label={excludedLabel}>
      —
    </span>
  );
}
