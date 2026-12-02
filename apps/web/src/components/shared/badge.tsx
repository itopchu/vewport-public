'use client';

import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * Generic semantic Badge.
 *
 * Consumes the Phase A semantic scales (--neutral-/--brand-/--success-
 * /--warning-/--error-/--info-) directly via arbitrary CSS-var values
 * so we do not need to thread every new token through tailwind.config.
 *
 * Density-first: the `xs` size is for inline data-table pills, the
 * `sm` size is the default capsule pill (matches the look the
 * `<StatusBadge>` was hand-rolling). No padding bumps, no wrapping —
 * stay dense per the "more with less space" rule.
 */

export type BadgeTone =
  | 'neutral'
  | 'brand'
  | 'success'
  | 'warning'
  | 'error'
  | 'info';

export type BadgeSize = 'xs' | 'sm';

export interface BadgeProps
  extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  tone?: BadgeTone;
  size?: BadgeSize;
  /** Render a small leading dot in the tone's 500-weight color. */
  dot?: boolean;
  /** Optional leading icon node (lucide icon, etc.). */
  icon?: ReactNode;
  className?: string;
  children: ReactNode;
}

interface ToneTokens {
  bg: string;
  text: string;
  /** 500-weight scale color used by the leading dot. */
  dot: string;
}

const TONE_TOKENS: Record<BadgeTone, ToneTokens> = {
  neutral: {
    bg: 'bg-[color:var(--tone-neutral-bg)]',
    text: 'text-[color:var(--tone-neutral-fg)]',
    dot: 'bg-[var(--neutral-500)]',
  },
  brand: {
    bg: 'bg-[color:var(--tone-brand-bg)]',
    text: 'text-[color:var(--tone-brand-fg)]',
    dot: 'bg-[var(--brand-500)]',
  },
  success: {
    bg: 'bg-[color:var(--tone-success-bg)]',
    text: 'text-[color:var(--tone-success-fg)]',
    dot: 'bg-[var(--success-500)]',
  },
  warning: {
    bg: 'bg-[color:var(--tone-warning-bg)]',
    text: 'text-[color:var(--tone-warning-fg)]',
    dot: 'bg-[var(--warning-500)]',
  },
  error: {
    bg: 'bg-[color:var(--tone-error-bg)]',
    text: 'text-[color:var(--tone-error-fg)]',
    dot: 'bg-[var(--error-500)]',
  },
  info: {
    bg: 'bg-[color:var(--tone-info-bg)]',
    text: 'text-[color:var(--tone-info-fg)]',
    dot: 'bg-[var(--info-500)]',
  },
};

const SIZE_CLASSES: Record<BadgeSize, string> = {
  xs: 'text-3xs px-1.5 py-0.5 rounded gap-1',
  sm: 'text-xs px-2 py-0.5 rounded-full gap-1.5',
};

export function Badge({
  tone = 'neutral',
  size = 'sm',
  dot = false,
  icon,
  className,
  children,
  ...rest
}: BadgeProps): JSX.Element {
  const tokens = TONE_TOKENS[tone];

  return (
    <span
      {...rest}
      className={cn(
        'inline-flex items-center font-medium leading-none whitespace-nowrap',
        SIZE_CLASSES[size],
        tokens.bg,
        tokens.text,
        className,
      )}
      data-tone={tone}
      data-size={size}
    >
      {dot && (
        <span
          aria-hidden="true"
          className={cn('inline-block h-1.5 w-1.5 rounded-full', tokens.dot)}
        />
      )}
      {icon && (
        <span aria-hidden="true" className="inline-flex items-center">
          {icon}
        </span>
      )}
      {children}
    </span>
  );
}
