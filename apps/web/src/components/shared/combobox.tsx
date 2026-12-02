'use client';

import { useMemo, useRef, useState, type ReactNode } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { cva, type VariantProps } from 'class-variance-authority';
import { Check, ChevronsUpDown, Loader2, Search } from 'lucide-react';
import { Input } from '@/components/shared/input';
import { cn } from '@/lib/utils';

/**
 * Minimal reusable combobox — a button that opens a filterable list in a
 * token-styled popover. No third-party combobox primitive existed in the
 * shared UI; this is the first one, built on the already-vendored Radix
 * Popover + the shared `Input` (for the typeahead filter) so it inherits
 * the focus-ring / token styling everything else uses.
 *
 * Generic over the option value `T` so callers keep their own union type
 * (e.g. a `Locale`) end-to-end with no `any`.
 *
 * Two filtering modes:
 *  - STATIC (default): the typed query matches each option's `keywords`
 *    (case-insensitive substring) client-side — the locale/template pickers.
 *  - SERVER (when `onSearchChange` is provided): the internal client-side
 *    filter is SKIPPED — `options` are rendered as-is because the server
 *    already filtered — and each keystroke fires `onSearchChange(query)`.
 *    Pass `loading` to show a "Searching…" row while the fetch is in flight.
 */

const triggerVariants = cva(
  cn(
    'inline-flex w-full items-center gap-2 rounded-md border border-border bg-bg-tertiary text-left text-sm text-text-primary transition-colors',
    'hover:border-[color:var(--border-2)] hover:bg-bg-elevated',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary-muted focus-visible:border-border-focus',
    'disabled:cursor-not-allowed disabled:opacity-50',
  ),
  {
    variants: {
      // Touch floor (MOBILE.md §3) — the trigger is the whole control's hit
      // area, so both sizes clear 44px below `lg` and stay dense on pointer.
      size: {
        sm: 'h-9 px-2.5 max-lg:h-11',
        md: 'h-10 px-3 max-lg:h-11',
      },
    },
    defaultVariants: {
      size: 'md',
    },
  },
);

export interface ComboboxOption<T extends string> {
  /** Stable value passed back to `onChange`. */
  value: T;
  /** Primary label rendered in the trigger and the row. */
  label: ReactNode;
  /** Optional secondary line rendered under the label inside the row. */
  description?: ReactNode;
  /** Optional leading node (emoji flag, icon) shown in trigger + row. */
  leading?: ReactNode;
  /** Lowercased searchable text the typed query matches against. */
  keywords: string;
  /** When true the row is shown but cannot be selected. */
  disabled?: boolean;
}

export interface ComboboxProps<T extends string>
  extends VariantProps<typeof triggerVariants> {
  value: T;
  options: ReadonlyArray<ComboboxOption<T>>;
  onChange: (value: T) => void;
  /** Accessible label for the trigger button. */
  ariaLabel: string;
  /** Placeholder for the typeahead filter input. */
  searchPlaceholder: string;
  /** Copy shown when the query matches no option. */
  emptyText: string;
  disabled?: boolean;
  className?: string;
  /** Optional test id forwarded to the trigger. */
  'data-testid'?: string;
  /**
   * SERVER-search mode. When provided, the internal client-side `keywords`
   * filter is skipped (`options` are rendered verbatim — the server already
   * filtered) and this is called with the current input value on every change.
   * The caller debounces + fetches and feeds the results back as `options`.
   */
  onSearchChange?: (query: string) => void;
  /**
   * Force SERVER-search mode even with no `onSearchChange` wired (rare). When
   * omitted, server mode turns on automatically as soon as `onSearchChange` is
   * provided.
   */
  manualFiltering?: boolean;
  /** Render a "Searching…" spinner row (server mode, fetch in flight). */
  loading?: boolean;
  /** Copy for the searching row (server mode). Defaults to "Searching…". */
  loadingText?: string;
}

export function Combobox<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  searchPlaceholder,
  emptyText,
  size,
  disabled = false,
  className,
  'data-testid': dataTestId,
  onSearchChange,
  manualFiltering,
  loading = false,
  loadingText = 'Searching…',
}: ComboboxProps<T>): JSX.Element {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);

  // Server-search mode: the parent owns filtering (via `onSearchChange`), so
  // the internal `keywords` filter is bypassed. Auto-on when a search handler
  // is wired, or forced via `manualFiltering`.
  const serverFiltered = manualFiltering === true || onSearchChange !== undefined;

  const selected = options.find((o) => o.value === value);

  const filtered = useMemo(() => {
    if (serverFiltered) return options;
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => o.keywords.includes(q));
  }, [options, query, serverFiltered]);

  const handleSearchChange = (next: string): void => {
    setQuery(next);
    onSearchChange?.(next);
  };

  const handleSelect = (next: T): void => {
    onChange(next);
    setOpen(false);
  };

  const handleOpenChange = (next: boolean): void => {
    setOpen(next);
    if (!next) {
      setQuery('');
      // Reset the parent's server search so the next open starts unfiltered.
      onSearchChange?.('');
    }
  };

  return (
    <Popover.Root open={open} onOpenChange={handleOpenChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={ariaLabel}
          disabled={disabled}
          data-testid={dataTestId}
          className={cn(triggerVariants({ size }), className)}
        >
          {selected?.leading && (
            <span aria-hidden className="shrink-0 text-lg leading-none">
              {selected.leading}
            </span>
          )}
          <span className="block min-w-0 flex-1 truncate font-medium">
            {selected?.label ?? ''}
          </span>
          <ChevronsUpDown
            className="h-4 w-4 shrink-0 text-text-secondary"
            aria-hidden
          />
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            searchRef.current?.focus();
          }}
          className={cn(
            'z-popover w-[var(--radix-popover-trigger-width)] min-w-[12rem] overflow-hidden rounded-md border border-border bg-bg-elevated p-1 text-text-primary shadow-lg',
            'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
          )}
        >
          <div className="relative p-1">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-text-tertiary"
              aria-hidden
            />
            <Input
              ref={searchRef}
              type="text"
              value={query}
              onChange={(event) => handleSearchChange(event.target.value)}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              className="h-9 pl-8"
            />
          </div>
          <div
            role="listbox"
            aria-label={ariaLabel}
            className="mt-1 max-h-64 overflow-y-auto"
          >
            {loading ? (
              <p className="flex items-center justify-center gap-2 px-3 py-6 text-center text-sm text-text-tertiary">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                {loadingText}
              </p>
            ) : filtered.length === 0 ? (
              <p className="px-3 py-6 text-center text-sm text-text-tertiary">
                {emptyText}
              </p>
            ) : (
              filtered.map((option) => {
                const isActive = option.value === value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    disabled={option.disabled}
                    data-testid={'combobox-option-' + option.value}
                    onClick={() => handleSelect(option.value)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-sm px-2.5 py-2 text-left text-sm outline-none transition-colors',
                      'hover:bg-bg-tertiary focus-visible:bg-bg-tertiary',
                      'disabled:cursor-not-allowed disabled:opacity-50',
                      isActive ? 'text-text-primary' : 'text-text-secondary',
                    )}
                  >
                    {option.leading && (
                      <span aria-hidden className="shrink-0 text-lg leading-none">
                        {option.leading}
                      </span>
                    )}
                    <span className="block min-w-0 flex-1">
                      <span className="block truncate font-medium">
                        {option.label}
                      </span>
                      {option.description && (
                        <span className="block truncate text-2xs text-text-tertiary">
                          {option.description}
                        </span>
                      )}
                    </span>
                    {isActive && (
                      <Check
                        className="h-4 w-4 shrink-0 text-accent-primary"
                        aria-hidden
                      />
                    )}
                  </button>
                );
              })
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
