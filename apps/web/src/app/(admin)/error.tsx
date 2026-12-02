'use client';

/**
 * Section-level error boundary for the platform-owner console `(admin)`
 * group (Phase 4, ADR 191). Without this file a render throw anywhere under
 * `/admin` bubbled to the root `app/error.tsx`, which replaces the ENTIRE
 * page — losing the admin shell (header, theme toggle, user menu) an
 * on-call staffer needs to navigate away from the failure.
 *
 * Deliberately does not depend on next-intl even though the `errors`
 * namespace now exists (Phase 4, ADR 191): the platform-admin console
 * settled English-only (Phase 6 decision) as an internal staff tool, and an
 * error boundary must never itself fail to render. Plain English strings,
 * same approach as `app/error.tsx`.
 */
import { useEffect } from 'react';
import Link from 'next/link';
import { AlertTriangle, RotateCcw, ArrowLeft } from 'lucide-react';
import { Button } from '@/components/shared/button';

export default function AdminError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}): JSX.Element {
  useEffect(() => {
    console.error('[admin-error]', error.digest ?? '', error);
  }, [error]);

  return (
    <div
      role="alert"
      className="flex min-h-screen flex-col items-center justify-center bg-bg-primary px-6 text-center text-text-primary"
    >
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-status-error/10 text-status-error">
        <AlertTriangle aria-hidden className="h-6 w-6" />
      </div>
      <h1 className="mt-4 font-display text-lg font-semibold">Something went wrong</h1>
      <p className="mt-2 max-w-md text-sm text-text-secondary">
        The admin console hit an unexpected error. Try again, or go back to the console home.
      </p>
      {error.digest && (
        <p className="mt-1 font-mono text-xs text-text-tertiary">ref: {error.digest}</p>
      )}
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        <Button onClick={reset}>
          <RotateCcw aria-hidden className="h-4 w-4" />
          Try again
        </Button>
        <Link
          href="/admin"
          className="inline-flex h-10 items-center gap-2 rounded-md border border-border px-4 text-sm font-medium text-text-secondary transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--surface-base)]"
        >
          <ArrowLeft aria-hidden className="h-4 w-4" />
          Console home
        </Link>
      </div>
    </div>
  );
}
