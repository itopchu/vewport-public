'use client';

import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * The card-stack half of the "tables must cardify" contract
 * ([`docs/MOBILE.md`](../../../../../docs/MOBILE.md) §4).
 *
 * A data table encodes meaning in column alignment. On a phone that alignment
 * is gone, and wrapping the table in `overflow-x-auto` does not rescue it —
 * the columns are still off-screen and, worse, so is the **actions column**,
 * because it sits last. That is not a cosmetic problem: a QA pass on
 * 2026-08-01 found every API-key "Revoke", every enrollment-token "Revoke" and
 * every screen-group "Delete" button parked outside the scroll viewport at
 * 390px, i.e. genuinely impossible to tap.
 *
 * These primitives are the recipe MOBILE.md §9 asks for ("lift the
 * card-stack/row split into a documented recipe"), modelled on the proven
 * `team/TeamPageClient.tsx` `MobileCard` split. Render BOTH halves; CSS picks
 * one, so only one is ever in the accessibility tree:
 *
 * ```tsx
 * <DataCardStack data-testid="api-key-cards">
 *   {rows.map((r) => <DataCard key={r.id} title={r.name} fields={…} actions={…} />)}
 * </DataCardStack>
 * <DataTableScroller className="rounded-md border border-border">
 *   <table>…</table>
 * </DataTableScroller>
 * ```
 *
 * ⚠ **The breakpoint is `lg`, not `md`.** MOBILE.md §4's original "cardify at
 * `md`" predates the §3 `DECIDED 2026-07-29` touch floor, which releases at
 * `lg`. Splitting at `md` would leave 768–1024px showing a horizontally-panned
 * table whose row actions are 28px — a viewport that gets touch sizing
 * everywhere else. Keeping both on `lg` means one rule: **touch gets cards,
 * pointer gets the table.**
 */
export function DataCardStack({
  children,
  className,
  'data-testid': testId,
}: {
  children: ReactNode;
  className?: string;
  'data-testid'?: string;
}): JSX.Element {
  return (
    <div data-testid={testId} className={cn('flex flex-col gap-3 lg:hidden', className)}>
      {children}
    </div>
  );
}

/**
 * The table half of the split. Keeps `overflow-x-auto` as a safety net for
 * very wide pointer viewports, but is `hidden` below `lg` so it can never be
 * the only way to reach a control.
 */
export function DataTableScroller({
  children,
  className,
  'data-testid': testId,
}: {
  children: ReactNode;
  className?: string;
  'data-testid'?: string;
}): JSX.Element {
  return (
    <div data-testid={testId} className={cn('hidden overflow-x-auto lg:block', className)}>
      {children}
    </div>
  );
}

export interface DataCardField {
  /** The column header this value came from. */
  label: ReactNode;
  value: ReactNode;
  /**
   * Render the value on its own line under the label instead of opposite it.
   * Use for long free text (descriptions) that would otherwise squeeze the
   * label into a two-line wrap.
   */
  block?: boolean;
}

export interface DataCardProps {
  /** The row's identifying column — rendered as the card heading. */
  title: ReactNode;
  /** Secondary identifier under the title (original filename, key prefix, …). */
  subtitle?: ReactNode;
  /** Status pill(s), rendered beside the title. */
  badge?: ReactNode;
  /** Leading control, typically a selection checkbox. */
  lead?: ReactNode;
  /** The remaining columns, as label/value pairs. */
  fields?: DataCardField[];
  /**
   * Row actions. Rendered as a wrapping footer row so each control keeps its
   * full width — `Button` already carries `max-lg:h-11`, so actions placed
   * here clear the 44px floor without any per-call-site classes.
   */
  actions?: ReactNode;
  className?: string;
  'data-testid'?: string;
}

/**
 * One record as a single-column card: title (+ optional badge/subtitle), a
 * definition list of the remaining columns, and a footer action row.
 *
 * Fields use `<dl>`/`<dt>`/`<dd>` rather than divs so the label→value
 * relationship survives without the table's column headers.
 */
export function DataCard({
  title,
  subtitle,
  badge,
  lead,
  fields,
  actions,
  className,
  'data-testid': testId,
}: DataCardProps): JSX.Element {
  return (
    <div
      data-testid={testId}
      className={cn(
        'rounded-lg border border-[color:var(--border-1)] bg-[color:var(--surface-1)] p-4',
        className,
      )}
    >
      <div className="flex items-start gap-3">
        {lead}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="min-w-0 truncate font-medium text-text-primary">{title}</p>
            {badge}
          </div>
          {subtitle != null && (
            <p className="mt-0.5 truncate text-xs text-text-tertiary">{subtitle}</p>
          )}
        </div>
      </div>

      {fields != null && fields.length > 0 && (
        <dl className="mt-3 flex flex-col gap-1.5 text-xs">
          {fields.map((field, i) => (
            <div
              key={i}
              className={cn(
                'gap-2',
                field.block ? 'flex flex-col' : 'flex items-baseline justify-between',
              )}
            >
              <dt className="shrink-0 text-text-tertiary">{field.label}</dt>
              <dd
                className={cn(
                  'min-w-0 text-text-secondary',
                  field.block ? 'break-words' : 'truncate text-right',
                )}
              >
                {field.value}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {actions != null && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[color:var(--border-1)] pt-3">
          {actions}
        </div>
      )}
    </div>
  );
}
