'use client';

/**
 * In-pane error boundary UI shared by the route-scoped `error.tsx` files
 * under `(dashboard)/`. Unlike the app-level `app/error.tsx`, these render
 * INSIDE the dashboard layout (the sidebar + topbar stay mounted), so a
 * render-time throw in one section — a malformed composition payload, a null
 * playlist field, a stale design ref after a live-binding fan-out — degrades
 * to a recoverable card in the content pane instead of replacing the whole
 * shell and forcing a full reload.
 *
 * Next.js requires every `error.tsx` to be a client component accepting
 * `{ error, reset }`. Each route's file is a thin wrapper that delegates here
 * with a context-appropriate "back" target. Copy reuses the existing
 * `errors.*` i18n namespace (title/description/tryAgain/home) so no new keys
 * are needed across the 10 locales.
 */
import { useEffect } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { AlertTriangle, RotateCcw, ArrowLeft } from 'lucide-react';
import { Button } from '@/components/shared/button';

interface SectionErrorProps {
  error: Error & { digest?: string };
  reset: () => void;
  /** Where the secondary "back" link points. Defaults to the dashboard. */
  backHref?: string;
  /** Label for the secondary "back" link. Defaults to errors.home. */
  backLabel?: string;
}

export function SectionError({
  error,
  reset,
  backHref = '/dashboard',
  backLabel,
}: SectionErrorProps): JSX.Element {
  const t = useTranslations('errors');

  useEffect(() => {
    // Surface the boundary hit so a 24/7 dashboard left open on a wall TV
    // still leaves a trace in the console / Sentry breadcrumb stream.
    console.error('[section-error]', error.digest ?? '', error);
  }, [error]);

  return (
    <div
      role="alert"
      className="flex min-h-[60vh] flex-col items-center justify-center px-6 text-center"
    >
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-status-error/10 text-status-error">
        <AlertTriangle aria-hidden className="h-6 w-6" />
      </div>
      <h1 className="mt-4 font-display text-lg font-semibold text-text-primary">
        {t('title')}
      </h1>
      <p className="mt-2 max-w-md text-sm text-text-secondary">
        {t('description')}
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        <Button onClick={reset}>
          <RotateCcw aria-hidden className="h-4 w-4" />
          {t('tryAgain')}
        </Button>
        <Link
          href={backHref}
          className="inline-flex h-10 items-center gap-2 rounded-md border border-border px-4 text-sm font-medium text-text-secondary transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--surface-0)]"
        >
          <ArrowLeft aria-hidden className="h-4 w-4" />
          {backLabel ?? t('home')}
        </Link>
      </div>
    </div>
  );
}
