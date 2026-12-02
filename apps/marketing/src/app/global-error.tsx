'use client';

/**
 * Root global-error boundary for the App Router. Required to suppress
 * Next.js 15's Pages-Router `/_error` fallback, which imports `<Html>`
 * from `next/document` and crashes `pnpm build` with:
 *
 *   Error: <Html> should not be imported outside of pages/_document.
 *   Error occurred prerendering page "/404".
 *
 * Once this file exists, Next emits the App-Router error page and
 * skips the Pages-Router shim entirely. Counterintuitive but
 * documented:
 *   https://nextjs.org/docs/app/api-reference/file-conventions/error
 *   https://github.com/vercel/next.js/issues/55785
 *
 * This boundary catches errors thrown OUTSIDE the [locale] segment —
 * typically Next.js framework errors during root layout render. The
 * locale-scoped error.tsx still handles errors inside [locale]/.
 *
 * Must render its own <html> + <body> because it replaces the root
 * layout entirely when it fires.
 */

import { useEffect } from 'react';

interface GlobalErrorProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function GlobalError({ error, reset }: GlobalErrorProps): JSX.Element {
  useEffect(() => {
    // eslint-disable-next-line no-console
    console.error('[global-error]', error);
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: '#0b0b0f',
          color: '#f5f5f5',
          fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
        }}
      >
        <div
          style={{
            maxWidth: '32rem',
            padding: '2rem',
            textAlign: 'center',
          }}
        >
          <h1
            style={{
              fontSize: '1.875rem',
              fontWeight: 600,
              marginBottom: '0.75rem',
            }}
          >
            Something went wrong
          </h1>
          <p
            style={{
              fontSize: '0.9375rem',
              opacity: 0.7,
              marginBottom: '1.5rem',
            }}
          >
            We hit an unexpected error rendering this page. Try again, or
            head back to the homepage.
          </p>
          <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'center' }}>
            <button
              type="button"
              onClick={reset}
              style={{
                padding: '0.5rem 1rem',
                borderRadius: '0.375rem',
                border: '1px solid rgba(255,255,255,0.2)',
                background: 'transparent',
                color: 'inherit',
                cursor: 'pointer',
                fontSize: '0.875rem',
              }}
            >
              Try again
            </button>
            <a
              href="/"
              style={{
                padding: '0.5rem 1rem',
                borderRadius: '0.375rem',
                background: '#265fe0',
                color: 'white',
                textDecoration: 'none',
                fontSize: '0.875rem',
              }}
            >
              Go home
            </a>
          </div>
        </div>
      </body>
    </html>
  );
}
