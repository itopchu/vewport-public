'use client';

import { ChevronDown, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface CollapsibleSectionProps {
  title: string;
  icon?: LucideIcon;
  badge?: ReactNode;
  description?: string;
  defaultOpen?: boolean;
  testId?: string;
  /** Optional accent on the wrapper (e.g. danger zone). */
  tone?: 'default' | 'danger';
  className?: string;
  children: ReactNode;
}

// Native <details>/<summary> wrapped in a Card-styled shell. Free Space/Enter
// toggling, focus management, and a11y semantics; no new runtime dep.
export function CollapsibleSection({
  title,
  icon: Icon,
  badge,
  description,
  defaultOpen = false,
  testId,
  tone = 'default',
  className,
  children,
}: CollapsibleSectionProps): JSX.Element {
  return (
    <details
      data-testid={testId}
      open={defaultOpen}
      className={cn(
        'group rounded-lg border bg-[color:var(--surface-1)]',
        tone === 'danger'
          ? 'border-[color:var(--error-500)]/30'
          : 'border-[color:var(--border-1)]',
        className,
      )}
    >
      <summary
        className={cn(
          'flex cursor-pointer list-none items-center gap-3 rounded-lg px-5 py-4',
          'outline-none transition-colors',
          'hover:bg-[color:var(--surface-2)]/40',
          'focus-visible:ring-2 focus-visible:ring-[color:color-mix(in_oklch,var(--accent)_30%,transparent)]',
          '[&::-webkit-details-marker]:hidden',
        )}
      >
        {Icon && (
          <Icon
            className={cn(
              'h-4 w-4 shrink-0',
              tone === 'danger'
                ? 'text-[color:var(--tone-error-fg)]'
                : 'text-text-tertiary',
            )}
            aria-hidden
          />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3
              className={cn(
                'truncate font-display text-base font-semibold',
                tone === 'danger'
                  ? 'text-[color:var(--tone-error-fg)]'
                  : 'text-text-primary',
              )}
            >
              {title}
            </h3>
            {badge}
          </div>
          {description && (
            <p className="mt-0.5 truncate text-xs text-text-secondary">
              {description}
            </p>
          )}
        </div>
        <ChevronDown
          className="h-4 w-4 shrink-0 text-text-tertiary transition-transform duration-200 group-open:rotate-180"
          aria-hidden
        />
      </summary>
      <div className="border-t border-[color:var(--border-1)]/70 px-5 py-5">
        {children}
      </div>
    </details>
  );
}
