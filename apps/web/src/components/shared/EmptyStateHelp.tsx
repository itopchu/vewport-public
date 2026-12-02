'use client';

/**
 * EmptyStateHelp — the "New here?" footer for the major list empty states
 * (item 6). Drops into <EmptyState footer={…}>. Gives a first-time
 * operator two low-pressure escape hatches when a section is empty:
 *
 *   - "Learn more" → deep-links to the relevant USER-GUIDE topic via the
 *     in-app /help route (which links out to docs/USER-GUIDE/*).
 *   - "Take the tour" → (re)launches a tour so they can see how this
 *     section fits the Media→Design→…→Screen pipeline.
 *
 * Strings come in pre-translated from the caller (next-intl), so this stays
 * i18n-agnostic and easy to test.
 */

import Link from 'next/link';
import { BookOpen, Compass } from 'lucide-react';
import { useUIStore } from '@/stores/uiStore';
import type { TourId } from '@/stores/uiStore';

export interface EmptyStateHelpProps {
  /** Pre-translated "New here?" lead-in label. */
  prompt: string;
  /** Pre-translated "Learn more" link label. */
  learnMoreLabel: string;
  /** Target for the learn-more link (e.g. `/help#designs`). */
  learnMoreHref: string;
  /** Optional tour to (re)launch. Omit to hide the tour button. */
  tourId?: TourId;
  /** Pre-translated tour button label (required when tourId is set). */
  tourLabel?: string;
  testId?: string;
}

export function EmptyStateHelp({
  prompt,
  learnMoreLabel,
  learnMoreHref,
  tourId,
  tourLabel,
  testId,
}: EmptyStateHelpProps): JSX.Element {
  const launchTour = useUIStore((s) => s.launchTour);
  return (
    <div
      data-testid={testId}
      className="mt-1 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-xs text-[color:var(--text-3)]"
    >
      <span>{prompt}</span>
      <Link
        href={learnMoreHref}
        className="inline-flex min-h-[var(--touch-target-min)] items-center gap-1 font-medium text-[color:var(--accent-text)] underline-offset-4 hover:underline lg:min-h-0"
        data-testid={testId ? `${testId}-learn-more` : undefined}
      >
        <BookOpen className="h-3.5 w-3.5" aria-hidden />
        {learnMoreLabel}
      </Link>
      {tourId && tourLabel ? (
        <button
          type="button"
          onClick={() => launchTour(tourId, { restart: true })}
          className="inline-flex min-h-[var(--touch-target-min)] items-center gap-1 font-medium text-[color:var(--accent-text)] underline-offset-4 hover:underline lg:min-h-0"
          data-testid={testId ? `${testId}-tour` : undefined}
        >
          <Compass className="h-3.5 w-3.5" aria-hidden />
          {tourLabel}
        </button>
      ) : null}
    </div>
  );
}
