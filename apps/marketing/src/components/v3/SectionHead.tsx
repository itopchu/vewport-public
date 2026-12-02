import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { Eyebrow } from './Eyebrow';

interface SectionHeadProps {
  /** Optional small text kicker (no numbers). Omit it for the cleanest heads. */
  eyebrow?: string;
  title: ReactNode;
  lead?: ReactNode;
  /** Default is LEFT. Centered is reserved for the hero + final CTA. */
  align?: 'left' | 'center';
  /** Right-side slot (a link/CTA) that creates a split header row when left-aligned. */
  actions?: ReactNode;
  className?: string;
}

/**
 * Section header — an optional plain eyebrow, a real second-tier `.t-h2` title,
 * and an optional ≤38rem lead. Left-aligned by default. No section numbering,
 * no decorative icon — the hierarchy is carried by type and spacing alone.
 */
export function SectionHead({
  eyebrow,
  title,
  lead,
  align = 'left',
  actions,
  className,
}: SectionHeadProps): JSX.Element {
  const centered = align === 'center';
  return (
    <div
      className={cn(
        'flex flex-col gap-4 sm:gap-5',
        centered ? 'items-center text-center' : 'items-start',
        actions && !centered && 'sm:flex-row sm:items-end sm:justify-between sm:gap-8',
        className,
      )}
    >
      <div className={cn('flex flex-col gap-3', centered && 'items-center')}>
        {eyebrow !== undefined && <Eyebrow label={eyebrow} />}
        <h2 className="t-h2 text-ink-1">{title}</h2>
        {lead !== undefined && (
          <p className={cn('t-lead mt-1 text-ink-2', centered ? 'max-w-2xl' : 'max-w-[38rem]')}>
            {lead}
          </p>
        )}
      </div>
      {actions !== undefined && <div className="shrink-0">{actions}</div>}
    </div>
  );
}
