'use client';

import { useUIStore, type ViewMode } from '@/stores/uiStore';

export type { ViewMode };

/**
 * Per-section list view mode with sticky persistence. Each `section`
 * id keeps its own choice (persisted in the UI store / localStorage),
 * so Designs and Media are independent.
 *
 * `hydrated` is false during the pre-hydration paint; render the
 * `fallback` mode until then to avoid an SSR/CSR layout flip.
 */
export function useViewMode(
  section: string,
  fallback: ViewMode = 'details',
): { viewMode: ViewMode; setViewMode: (mode: ViewMode) => void; hydrated: boolean } {
  const hydrated = useUIStore((s) => s.hydrated);
  const stored = useUIStore((s) => s.viewModes[section]);
  const set = useUIStore((s) => s.setViewMode);
  return {
    viewMode: hydrated ? stored ?? fallback : fallback,
    setViewMode: (mode) => set(section, mode),
    hydrated,
  };
}
