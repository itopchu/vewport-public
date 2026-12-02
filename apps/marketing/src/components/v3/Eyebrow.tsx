import { cn } from '@/lib/utils';

interface EyebrowProps {
  label: string;
  className?: string;
}

/**
 * A small text kicker above a section title (e.g. "Pricing"). Plain uppercase
 * label — no section numbers, no mono codes, no icon. Orients the reader; that
 * is its whole job. Used sparingly, only where a section benefits from a label
 * beyond its headline.
 */
export function Eyebrow({ label, className }: EyebrowProps): JSX.Element {
  return (
    <p className={cn('text-xs font-semibold uppercase tracking-wider text-accent-fg', className)}>
      {label}
    </p>
  );
}
