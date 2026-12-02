'use client';

import { useCallback, useEffect, useState } from 'react';
import type { ScreenDiagnostic } from '@vewport/shared-types';
import { getScreenDiagnostics } from '@/lib/screens-api';
import { formatErrorMessage } from '@/lib/utils';

export interface UseScreenDiagnosticsResult {
  diagnostics: ScreenDiagnostic[];
  loading: boolean;
  error: string | null;
  /** Re-fetch the diagnostics list. */
  refresh: () => void;
}

/**
 * Loads the most recent crash diagnostics for a screen, newest first.
 * Backs the "Recent issues" panel on the screen-detail page.
 *
 * Mirrors the detail page's bare `useState` + `useEffect` fetch style
 * (the web app does not use TanStack Query). The request is aborted on
 * unmount / id change so a slow response can't write into a stale screen.
 */
export function useScreenDiagnostics(
  screenId: string | undefined,
): UseScreenDiagnosticsResult {
  const [diagnostics, setDiagnostics] = useState<ScreenDiagnostic[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  // Bumping this triggers a re-fetch via the effect dependency.
  const [reloadToken, setReloadToken] = useState(0);

  const refresh = useCallback(() => {
    setReloadToken((token) => token + 1);
  }, []);

  useEffect(() => {
    if (!screenId) {
      setDiagnostics([]);
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    const load = async (): Promise<void> => {
      try {
        const rows = await getScreenDiagnostics(screenId);
        if (cancelled) return;
        setDiagnostics(rows);
      } catch (err: unknown) {
        if (cancelled) return;
        setError(formatErrorMessage(err));
        setDiagnostics([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [screenId, reloadToken]);

  return { diagnostics, loading, error, refresh };
}
