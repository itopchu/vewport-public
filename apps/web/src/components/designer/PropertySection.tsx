'use client';

import { useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { useUIStore } from '@/stores/uiStore';
import { cn } from '@/lib/utils';

interface PropertySectionProps {
  title: string;
  defaultOpen?: boolean;
  persistKey?: string;
  /**
   * Tier-1 "always-visible essentials" mode: no collapse affordance, the
   * header renders as a static heading and children are always shown.
   * (Properties-panel 3-tier rebuild — design-audit §1.)
   */
  alwaysOpen?: boolean;
  children: ReactNode;
}

export function PropertySection({
  title,
  defaultOpen = true,
  persistKey,
  alwaysOpen = false,
  children,
}: PropertySectionProps): JSX.Element {
  const persistedOpen = useUIStore((state) =>
    persistKey ? state.propertySectionOpen[persistKey] : undefined,
  );
  const setPersistedOpen = useUIStore((state) => state.setPropertySectionOpen);
  const [localOpen, setLocalOpen] = useState(defaultOpen);

  const open = persistKey
    ? persistedOpen !== undefined
      ? persistedOpen
      : defaultOpen
    : localOpen;

  const handleToggle = (): void => {
    if (persistKey) {
      setPersistedOpen(persistKey, !open);
    } else {
      setLocalOpen((v) => !v);
    }
  };

  if (alwaysOpen) {
    return (
      <section className="border-b border-border">
        <h3 className="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-text-secondary">
          {title}
        </h3>
        <div className="space-y-2 px-3 pb-3">{children}</div>
      </section>
    );
  }

  return (
    <section className="border-b border-border">
      <button
        type="button"
        onClick={handleToggle}
        aria-expanded={open}
        className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-text-secondary hover:text-text-primary"
      >
        <span>{title}</span>
        <ChevronDown
          className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-180')}
        />
      </button>
      {open && <div className="space-y-2 px-3 pb-3">{children}</div>}
    </section>
  );
}

interface FieldRowProps {
  label: string;
  children: ReactNode;
}

export function FieldRow({ label, children }: FieldRowProps): JSX.Element {
  return (
    <label className="grid grid-cols-[5rem_1fr] items-center gap-2 text-xs text-text-secondary">
      <span>{label}</span>
      <div>{children}</div>
    </label>
  );
}
