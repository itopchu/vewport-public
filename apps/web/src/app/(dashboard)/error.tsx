'use client';

/**
 * Section-level error boundary for the whole authenticated dashboard. Nested
 * under `(dashboard)/layout.tsx`, so a render throw in any section degrades to
 * a recoverable card in the content pane while the sidebar + topbar stay
 * mounted — instead of the app-level `app/error.tsx` replacing the entire
 * shell. Route-specific boundaries (e.g. `compositions/[id]/error.tsx`)
 * override this with a tighter "back" target.
 */
import { SectionError } from '@/components/shared/section-error';

export default function DashboardError(props: {
  error: Error & { digest?: string };
  reset: () => void;
}): JSX.Element {
  return <SectionError {...props} />;
}
