'use client';

import type { ComponentType } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { SelectionCoverageHint } from '@/lib/selection-coverage';

/**
 * One button in the {@link BulkActionBar}. `onSelect` runs the action
 * (the page wires it to a bulk api-client call); the bar only owns the
 * count, the layout, and the busy/clear affordances.
 */
export interface BulkBarAction {
  /** Stable key — also used as the button's data-testid suffix. */
  id: string;
  /** Visible button label (already localized by the caller). */
  label: string;
  /** Lucide icon component rendered before the label. */
  icon: ComponentType<{ className?: string }>;
  /** Red, destructive styling for irreversible actions (e.g. delete). */
  destructive?: boolean;
  /** Invoked when the operator clicks the action. */
  onSelect: () => void;
  /** Disable just this action (e.g. assign-playlist with no playlists). */
  disabled?: boolean;
}

interface BulkActionBarProps {
  /** Number of selected rows. The bar renders nothing when this is 0. */
  count: number;
  /** Action buttons, in display order. */
  actions: readonly BulkBarAction[];
  /** Clears the selection. */
  onClear: () => void;
  /** True while a bulk request is in flight — disables every control. */
  busy?: boolean;
  /** data-testid for the bar container. */
  testId?: string;
  /**
   * Select-all-matching honesty (Phase 5, ADR 192). When the operator has
   * selected every row currently loaded and more rows match the active
   * filters than are loaded, the caller computes this via
   * {@link selectionCoverageHint} and passes it through so the bar can say
   * so instead of implying the count covers every match.
   */
  coverageHint?: SelectionCoverageHint;
}

/**
 * Sticky toolbar shown above a list whenever ≥1 row is selected. Shows
 * the selected count, 2–4 resource-specific action buttons, and a
 * clear-selection control. Resource-agnostic — the page supplies the
 * actions and owns the bulk api calls; this component owns the chrome.
 *
 * Sticky to the top of the scroll container so the actions stay
 * reachable while the operator scrolls a long list. Sizing is rem-based
 * so it scales with browser zoom / a11y text scaling.
 */
export function BulkActionBar({
  count,
  actions,
  onClear,
  busy = false,
  testId = 'bulk-action-bar',
  coverageHint,
}: BulkActionBarProps): JSX.Element | null {
  const t = useTranslations('bulk');
  const tCommon = useTranslations('common');

  if (count === 0) return null;

  return (
    <div
      data-testid={testId}
      className="sticky top-0 z-20 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-accent-primary-muted/40 px-4 py-2 backdrop-blur"
    >
      <span
        className="text-xs font-semibold text-text-primary"
        data-testid={testId + '-count'}
      >
        {tCommon('selectedCount', { count })}
      </span>

      {coverageHint && (
        <span
          className="text-xs text-[color:var(--tone-warning-fg)]"
          data-testid={testId + '-coverage-hint'}
          role="status"
        >
          {coverageHint.kind === 'exact'
            ? t('coverageExact', {
                selected: coverageHint.selected,
                total: coverageHint.total,
              })
            : t('coverageApproximate', { selected: coverageHint.selected })}
        </span>
      )}

      <div className="ml-auto flex flex-wrap items-center gap-2">
        {actions.map((action) => {
          const Icon = action.icon;
          return (
            <button
              key={action.id}
              type="button"
              onClick={action.onSelect}
              disabled={busy || action.disabled}
              data-testid={testId + '-action-' + action.id}
              className={cn(
                'inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]',
                'disabled:cursor-not-allowed disabled:opacity-60',
                action.destructive
                  ? 'bg-[color:var(--tone-error-bg)] text-[color:var(--tone-error-fg)] hover:bg-[color:color-mix(in_oklch,var(--error-500)_24%,transparent)]'
                  : 'bg-bg-tertiary text-text-primary hover:bg-bg-secondary',
              )}
            >
              {busy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
              ) : (
                <Icon className="h-3.5 w-3.5" aria-hidden />
              )}
              {action.label}
            </button>
          );
        })}

        <button
          type="button"
          onClick={onClear}
          disabled={busy}
          data-testid={testId + '-clear'}
          className={cn(
            'inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs font-medium text-text-secondary transition-colors',
            'hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]',
            'disabled:cursor-not-allowed disabled:opacity-60',
          )}
        >
          <X className="h-3.5 w-3.5" aria-hidden />
          {t('clearSelection')}
        </button>
      </div>
    </div>
  );
}
