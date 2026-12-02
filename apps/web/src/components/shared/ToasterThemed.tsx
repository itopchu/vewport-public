'use client';

import { useUIStore } from '@/stores/uiStore';
import { Toaster } from '@/lib/notify';

/**
 * Renders sonner's <Toaster> with the theme read from `uiStore` instead of
 * a hardcoded 'dark' (ADR 191). Light-theme users were previously getting
 * dark toast cards because the root layout is a server component and can't
 * read the persisted theme itself — this is the client boundary for that.
 * Per-severity duration/closeButton defaults live in the `notify` facade
 * (lib/notify.ts), not here; this only owns the Toaster's own chrome.
 */
export function ToasterThemed(): JSX.Element {
  const theme = useUIStore((s) => s.theme);

  return (
    <Toaster
      theme={theme}
      position="bottom-right"
      visibleToasts={4}
      closeButton={false}
      toastOptions={{
        style: {
          background: 'var(--bg-elevated)',
          border: '1px solid var(--border-default)',
          color: 'var(--text-primary)',
        },
      }}
    />
  );
}
