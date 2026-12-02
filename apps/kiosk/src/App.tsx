import { useEffect } from 'react';
import type { KioskAppContext } from '@vewport/shared-types';
import { useKioskBridge } from './bridge';
import { applyTheme, DEMO_CONTEXT } from './theme';
import { QuickServe } from './templates/quick-serve/QuickServe';

/**
 * Kiosk runtime root. Connects to the host bridge, resolves the order-view
 * context (or a standalone demo), applies the theme, and dispatches to the
 * template the operator chose. Templates are looked up by `context.templateId`;
 * Tier 1 ships `quick-serve`.
 */
export function App(): JSX.Element {
  const { mode, context, send, ping } = useKioskBridge();
  const demo = mode === 'standalone';
  const effective: KioskAppContext | null = demo ? DEMO_CONTEXT : context;

  useEffect(() => {
    applyTheme(effective?.theme ?? null);
  }, [effective?.theme]);

  if (!effective) {
    return (
      <main className="k-app">
        <div className="k-empty">Connecting…</div>
      </main>
    );
  }

  const templateId = effective.templateId ?? 'quick-serve';
  if (templateId === 'quick-serve') {
    return <QuickServe context={effective} send={send} ping={ping} demo={demo} />;
  }
  return (
    <main className="k-app">
      <div className="k-empty">Unknown kiosk template &ldquo;{templateId}&rdquo;.</div>
    </main>
  );
}
