'use client';

import { useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { useUIStore } from '@/stores/uiStore';
import { cn } from '@/lib/utils';

interface AdvancedFieldsProps {
  children: ReactNode;
  /**
   * Persist the open/closed state per element type (design-audit §1
   * "persist collapse state per element type"). Reuses the same
   * uiStore.propertySectionOpen map PropertySection uses. Omit for
   * ephemeral local-only state.
   */
  persistKey?: string;
}

/**
 * Tier-3 disclosure for the properties panel: the everyday fields stay
 * visible; rarely-touched ones live behind a "Show more" toggle so the
 * common case isn't a wall of inputs (the user's core complaint —
 * "we are a streaming platform, keep it simple"). Default collapsed.
 */
export function AdvancedFields({
  children,
  persistKey,
}: AdvancedFieldsProps): JSX.Element {
  const persistedOpen = useUIStore((state) =>
    persistKey ? state.propertySectionOpen[persistKey] : undefined,
  );
  const setPersistedOpen = useUIStore((state) => state.setPropertySectionOpen);
  const [localOpen, setLocalOpen] = useState(false);

  const open = persistKey
    ? persistedOpen !== undefined
      ? persistedOpen
      : false
    : localOpen;

  const toggle = (): void => {
    if (persistKey) {
      setPersistedOpen(persistKey, !open);
    } else {
      setLocalOpen((v) => !v);
    }
  };

  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="flex w-full items-center justify-center gap-1 rounded-md py-1 text-2xs font-medium uppercase tracking-wide text-[color:var(--text-3)] outline-none hover:text-[color:var(--text-1)] focus-visible:ring-2 focus-visible:ring-accent-primary-muted"
      >
        <ChevronDown
          className={cn('h-3 w-3 transition-transform', open && 'rotate-180')}
        />
        {open ? 'Show less' : 'Show more'}
      </button>
      {open && <div className="space-y-2">{children}</div>}
    </div>
  );
}
