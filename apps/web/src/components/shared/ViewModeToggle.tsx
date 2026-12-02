'use client';

import { List, LayoutGrid } from 'lucide-react';
import type { ViewMode } from '@/stores/uiStore';
import { cn } from '@/lib/utils';

interface ViewModeToggleProps {
  value: ViewMode;
  onChange: (mode: ViewMode) => void;
  /** For data-testid scoping, e.g. "designs" -> view-mode-designs-icons. */
  section: string;
}

const OPTIONS: { mode: ViewMode; label: string; Icon: typeof List }[] = [
  { mode: 'details', label: 'Details', Icon: List },
  { mode: 'icons', label: 'Icons', Icon: LayoutGrid },
];

/**
 * Windows-Explorer-style view switcher. Two modes: a dense Details
 * list and an Icons grid of visual previews. Compact, rem-based,
 * keyboard reachable. The chosen mode is owned/persisted by the
 * caller (see `useViewMode`), so this stays a pure controlled toggle.
 */
export function ViewModeToggle({ value, onChange, section }: ViewModeToggleProps): JSX.Element {
  return (
    <div
      role="group"
      aria-label="View mode"
      className="flex items-center gap-0.5 rounded-md border border-border bg-bg-tertiary p-0.5"
    >
      {OPTIONS.map(({ mode, label, Icon }) => {
        const active = value === mode;
        return (
          <button
            key={mode}
            type="button"
            aria-pressed={active}
            title={label + ' view'}
            data-testid={`view-mode-${section}-${mode}`}
            onClick={() => onChange(mode)}
            className={cn(
              // h-7 stays on pointer devices; below `lg` the label is hidden so
              // the segment is icon-only — give it the 44px touch floor
              // (MOBILE.md §3, M2).
              'flex h-7 items-center gap-1.5 rounded px-2 text-xs font-medium transition-colors',
              'max-lg:h-11 max-lg:min-w-11 max-lg:justify-center',
              active
                ? 'bg-accent-primary text-[color:var(--accent-on)]'
                : 'text-text-secondary hover:text-text-primary',
            )}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline">{label}</span>
          </button>
        );
      })}
    </div>
  );
}
