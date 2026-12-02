'use client';

import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * Shared empty-state shape used by all dashboard list pages.
 *
 * Layout: 32px Lucide icon, semibold heading, single-line description,
 * primary CTA, optional secondary link. The wrapper is purposely
 * generic — pages provide a `data-testid` and any layout class
 * overrides via the props below so existing test selectors keep
 * matching.
 */

export interface EmptyStatePrimaryCta {
  label: string;
  onClick?: () => void;
  /**
   * If provided, the CTA renders as a Link via `asChild` instead of a
   * button (kept simple here — pages that need a Link wrap the
   * EmptyState themselves).
   */
  href?: string;
  icon?: LucideIcon;
  testId?: string;
}

export interface EmptyStateSecondaryCta {
  label: string;
  onClick?: () => void;
  href?: string;
  testId?: string;
}

export interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  /**
   * Primary call-to-action. Optional because some empty states (e.g.
   * recordings) are purely informational — no action is appropriate.
   */
  primaryCta?: EmptyStatePrimaryCta;
  secondaryCta?: EmptyStateSecondaryCta;
  /**
   * Forwarded onto the outer wrapper so existing tests that look up
   * the empty state by its page-specific testid keep working.
   */
  testId?: string;
  className?: string;
  /**
   * Optional extra slot rendered below the CTAs (e.g. inline chips
   * or hints). Most pages should leave this unset.
   */
  footer?: ReactNode;
}

import Link from 'next/link';
import { Button } from '@/components/shared/button';

export function EmptyState({
  icon: Icon,
  title,
  description,
  primaryCta,
  secondaryCta,
  testId,
  className,
  footer,
}: EmptyStateProps): JSX.Element {
  const PrimaryIcon = primaryCta?.icon;
  return (
    <div
      data-testid={testId}
      className={cn(
        'flex flex-col items-center gap-4 rounded-xl border border-dashed border-border bg-bg-secondary/30 p-10 text-center',
        className,
      )}
    >
      <Icon aria-hidden className="h-8 w-8 text-text-tertiary" />
      <div className="space-y-1">
        <h3 className="font-display text-lg font-semibold text-text-primary">
          {title}
        </h3>
        <p className="mx-auto max-w-md text-sm text-text-secondary">
          {description}
        </p>
      </div>
      {(primaryCta || secondaryCta) && (
        <div className="flex flex-wrap items-center justify-center gap-3">
          {primaryCta && (
            primaryCta.href ? (
              <Button asChild data-testid={primaryCta.testId}>
                <Link href={primaryCta.href}>
                  {PrimaryIcon && <PrimaryIcon className="h-4 w-4" aria-hidden />}
                  {primaryCta.label}
                </Link>
              </Button>
            ) : (
              <Button
                onClick={primaryCta.onClick}
                data-testid={primaryCta.testId}
              >
                {PrimaryIcon && <PrimaryIcon className="h-4 w-4" aria-hidden />}
                {primaryCta.label}
              </Button>
            )
          )}
          {secondaryCta && (
            secondaryCta.href ? (
              <Button
                variant="link"
                asChild
                data-testid={secondaryCta.testId}
              >
                <Link href={secondaryCta.href}>{secondaryCta.label}</Link>
              </Button>
            ) : (
              <Button
                variant="link"
                onClick={secondaryCta.onClick}
                data-testid={secondaryCta.testId}
              >
                {secondaryCta.label}
              </Button>
            )
          )}
        </div>
      )}
      {footer}
    </div>
  );
}

export interface NoMatchStateProps {
  /** Pre-translated "nothing matches the current search/filters" copy. */
  message: string;
  /** Omit to hide the action entirely (no filters are active). */
  onClearFilters?: () => void;
  /** Required when `onClearFilters` is set. */
  clearFiltersLabel?: string;
  testId?: string;
  className?: string;
}

/**
 * The lighter sibling of `EmptyState` for the "items exist, but none match
 * the current search/filters" case (Phase 5, ADR 192 — search recovery).
 * Promoted from the identical inline block that had been hand-copied across
 * Screens/Designs/Playlists/Compositions/Schedules/Video-walls (Rule 14 —
 * reuse before build): a centered message plus, only when a filter is
 * actually active, a "Clear filters" text action so recovering from a
 * dead-end search never requires hunting down each control by hand.
 */
export function NoMatchState({
  message,
  onClearFilters,
  clearFiltersLabel,
  testId,
  className,
}: NoMatchStateProps): JSX.Element {
  return (
    <div
      data-testid={testId}
      className={cn(
        'flex flex-col items-center gap-2 p-10 text-center text-sm text-text-secondary',
        className,
      )}
    >
      <span>{message}</span>
      {onClearFilters && (
        <button
          type="button"
          onClick={onClearFilters}
          data-testid={testId ? `${testId}-clear-filters` : undefined}
          className="text-xs font-medium text-accent-text transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
        >
          {clearFiltersLabel}
        </button>
      )}
    </div>
  );
}
