'use client';

import { AlertTriangle, RotateCcw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn, formatErrorMessage } from '@/lib/utils';
import { Button } from '@/components/shared/button';

/**
 * Shared failed-query surface: friendly message + guidance + a retry
 * button wired to TanStack Query's `refetch`. Built for Phase 4 (ADR 191)
 * to replace the ~72 retry-less `isError` branches that either rendered
 * nothing actionable or piped `err.message` straight to the user.
 *
 * Scope per `docs/UI_DESIGN_SYSTEM.md` §5.6 ("Notification surfaces"):
 * this is the **inline, section-scoped** failure surface — a failed list/
 * detail query the user is looking at right now, not a toast (fire-and-
 * forget) or a banner (org-wide persistent condition). Severity styling
 * uses the `--tone-*` pairs directly, never `--accent` as foreground text.
 */

const DEFAULT_MESSAGE = "Couldn't load this. Please try again.";

export type QueryErrorVariant = 'error' | 'warning';

const VARIANT_STYLES: Record<QueryErrorVariant, string> = {
  error:
    'border-[color:color-mix(in_oklch,var(--error-500)_40%,transparent)] bg-[color:var(--tone-error-bg)] text-[color:var(--tone-error-fg)]',
  warning:
    'border-[color:color-mix(in_oklch,var(--warning-500)_40%,transparent)] bg-[color:var(--tone-warning-bg)] text-[color:var(--tone-warning-fg)]',
};

export interface QueryErrorProps {
  /**
   * Friendly, user-facing summary. Defaults to a generic retry prompt.
   * Never pass `err.message`/`formatErrorMessage(err)` here — use the
   * `error` prop instead, which renders as a secondary detail line.
   */
  message?: string;
  /** Retry handler — typically a TanStack Query `refetch`. */
  onRetry: () => void;
  /** Optional one-line hint on what to try next. */
  guidance?: string;
  /**
   * Optional raw error/unknown, rendered as a de-emphasized detail line
   * below the friendly message — never as the primary text.
   */
  error?: unknown;
  variant?: QueryErrorVariant;
  className?: string;
  testId?: string;
}

export function QueryError({
  message = DEFAULT_MESSAGE,
  onRetry,
  guidance,
  error,
  variant = 'error',
  className,
  testId,
}: QueryErrorProps): JSX.Element {
  const t = useTranslations('common');
  const detail = error !== undefined ? formatErrorMessage(error) : null;

  return (
    <div
      role="alert"
      data-testid={testId}
      className={cn(
        'flex flex-col items-start gap-3 rounded-md border px-4 py-3 text-sm',
        VARIANT_STYLES[variant],
        className,
      )}
    >
      <div className="flex items-start gap-3">
        <AlertTriangle aria-hidden className="mt-0.5 h-[1.125rem] w-[1.125rem] shrink-0" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-medium" data-testid={testId ? `${testId}-message` : undefined}>
            {message}
          </p>
          {guidance && <p className="opacity-90">{guidance}</p>}
          {detail && (
            <p
              className="text-xs opacity-70"
              data-testid={testId ? `${testId}-detail` : undefined}
            >
              {detail}
            </p>
          )}
        </div>
      </div>
      <Button size="sm" variant="secondary" onClick={onRetry} data-testid={testId ? `${testId}-retry` : undefined}>
        <RotateCcw aria-hidden className="h-4 w-4" />
        {t('retry')}
      </Button>
    </div>
  );
}
