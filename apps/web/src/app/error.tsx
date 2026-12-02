'use client';

import { useEffect, useMemo } from 'react';
import { Button } from '@/components/shared/button';
import {
  getBoundaryMessages,
  readLocaleFromDocumentCookie,
  formatBoundary,
} from '@/i18n/boundary-messages';

/**
 * Root error boundary. Because it can catch errors originating anywhere in
 * the tree — including inside `NextIntlClientProvider` itself — it must NOT
 * depend on next-intl runtime context. It localises from the cookie-pinned
 * locale (`COOKIE_NAME`) via the provider-free `boundary-messages` bundle,
 * falling back to English when the locale/messages can't resolve. Every
 * lookup is total, so the boundary itself can never throw.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}): JSX.Element {
  useEffect(() => {
    // eslint-disable-next-line no-console
    console.error('Unhandled route error:', error);
  }, [error]);

  // Error boundaries only render on the client, so `document.cookie` is
  // available; resolving in a memo keeps it stable across re-renders and
  // gracefully defaults to English if the cookie is absent/unreadable.
  const t = useMemo(() => getBoundaryMessages(readLocaleFromDocumentCookie()).error, []);

  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="max-w-md text-center">
        <p className="font-mono text-sm text-status-error">{t.eyebrow}</p>
        <h1 className="mt-2 font-display text-3xl font-bold">{t.title}</h1>
        <p className="mt-2 text-sm text-text-secondary">{error.message || t.description}</p>
        {error.digest && (
          <p className="mt-1 font-mono text-xs text-text-tertiary">
            {formatBoundary(t.reference, { digest: error.digest })}
          </p>
        )}
        <div className="mt-6 flex justify-center gap-3">
          <Button variant="primary" onClick={reset}>
            {t.tryAgain}
          </Button>
        </div>
      </div>
    </div>
  );
}
