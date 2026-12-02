'use client';

/**
 * App-Router error boundary for the root segment. Pairs with
 * global-error.tsx (which catches errors that escape the root layout)
 * to fully suppress Next.js 15's Pages-Router `/_error` shim. Without
 * BOTH files, `pnpm build` fails at /500 prerender with:
 *
 *   Error: <Html> should not be imported outside of pages/_document.
 *   Error occurred prerendering page "/500".
 *
 * This boundary catches errors thrown INSIDE a route segment (after
 * the root layout has rendered). The locale-scoped routes already
 * inherit it via App Router error-boundary nesting.
 *
 * Per Next.js docs:
 *   https://nextjs.org/docs/app/api-reference/file-conventions/error
 */

import { useEffect } from 'react';

interface ErrorBoundaryProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function ErrorBoundary({ error, reset }: ErrorBoundaryProps): JSX.Element {
  useEffect(() => {
    // eslint-disable-next-line no-console
    console.error('[app-error]', error);
  }, [error]);

  return (
    <main className="min-h-screen bg-bg-base text-ink-1">
      <div className="mx-auto flex min-h-screen max-w-prose flex-col items-center justify-center px-4 py-16 text-center sm:px-6">
        <p className="font-display text-5xl font-semibold tracking-tight text-ink-1">
          Something went wrong
        </p>
        <p className="mt-3 max-w-prose text-sm text-ink-2 sm:text-base">
          The page didn&rsquo;t render correctly. Please try again, or head
          back to the homepage if the problem persists.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            type="button"
            onClick={reset}
            className="inline-flex items-center rounded-md border border-line px-4 py-2.5 text-sm font-medium text-ink-1 transition-colors hover:bg-bg-elevated"
          >
            Try again
          </button>
          <a
            href="/"
            className="inline-flex items-center rounded-md bg-accent px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-accent-hover"
          >
            Vewport homepage
          </a>
        </div>
      </div>
    </main>
  );
}
