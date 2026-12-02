import type { ReactNode } from 'react';
import { OverflowMenu, type OverflowMenuItem } from '@/components/shared/OverflowMenu';

export interface PageHeaderProps {
  title: string;
  description?: string;
  /**
   * The one action the page exists for. Pinned — always visible, never inside
   * a scrolling container, never collapsed (MOBILE.md §3b rule 1).
   */
  primaryAction?: ReactNode;
  /**
   * Everything else. Inline from `lg` up, collapsed into a single overflow
   * menu below it (§3b rule 3). Pass descriptors, not JSX, so the header can
   * decide the presentation per breakpoint.
   */
  secondaryActions?: OverflowMenuItem[];
  /** Accessible name for the collapsed menu, e.g. "More media actions". */
  secondaryActionsLabel?: string;
  /**
   * Status chrome that belongs beside the actions (a storage ring, a count).
   * Hidden below `lg` by default — it is never the primary task.
   */
  aside?: ReactNode;
  /**
   * Legacy free-form actions. Still supported for headers with a single
   * control, but a page with a clear primary task must use `primaryAction` +
   * `secondaryActions` instead (§3b).
   */
  actions?: ReactNode;
}

/** Renders one descriptor inline (the `lg`+ presentation). */
function InlineAction({ item }: { item: OverflowMenuItem }): JSX.Element {
  const cls =
    'inline-flex h-10 items-center gap-2 rounded-md border border-border bg-bg-tertiary px-3 text-sm font-medium text-text-primary transition-colors hover:bg-bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)] disabled:cursor-not-allowed disabled:opacity-50';
  if (item.href) {
    return (
      <a href={item.href} className={cls} data-testid={item.testId}>
        {item.icon}
        {item.label}
      </a>
    );
  }
  return (
    <button
      type="button"
      onClick={item.onSelect}
      disabled={item.disabled}
      className={cls}
      data-testid={item.testId}
    >
      {item.icon}
      {item.label}
    </button>
  );
}

export function PageHeader({
  title,
  description,
  primaryAction,
  secondaryActions,
  secondaryActionsLabel,
  aside,
  actions,
}: PageHeaderProps): JSX.Element {
  const hasStructured = Boolean(primaryAction || secondaryActions?.length || aside);

  return (
    // Mobile density: the header is pure chrome sitting above every page's real
    // content, so its spacing and title step down on phones and relax at `sm`.
    <div className="mb-4 flex flex-col gap-3 border-b border-border pb-4 sm:mb-6 sm:gap-4 sm:pb-6 lg:flex-row lg:items-center lg:justify-between">
      <div className="min-w-0">
        <h1 className="font-display text-xl font-bold text-text-primary sm:text-2xl">
          {title}
        </h1>
        {description && (
          // §3b rule 4: no explanatory prose on phones. The description is
          // orientation for a first-time desktop visitor, not something a
          // returning user on a 390px screen should pay a row of chrome for.
          <p className="mt-1 hidden text-sm text-text-secondary sm:block">
            {description}
          </p>
        )}
      </div>

      {hasStructured ? (
        // §3b rules 1–3. NOT a scroll rail — that pattern is explicitly
        // rejected, because it ordered the primary action off-screen. The
        // primary control is pinned; the secondaries collapse into one menu
        // below `lg` and expand inline above it.
        <div className="flex items-center gap-2 sm:gap-3 lg:shrink-0">
          {aside && <div className="hidden lg:flex lg:items-center">{aside}</div>}

          {secondaryActions && secondaryActions.length > 0 && (
            <>
              <div className="hidden items-center gap-2 lg:flex">
                {secondaryActions.map((item) => (
                  <InlineAction key={item.key} item={item} />
                ))}
              </div>
              <div className="lg:hidden">
                <OverflowMenu
                  items={secondaryActions}
                  label={secondaryActionsLabel ?? 'More actions'}
                  testId="page-header-overflow"
                />
              </div>
            </>
          )}

          {/* `flex-1` on phones so the primary action is unmissable and
              comfortably thumb-sized; natural width once there is room. */}
          {primaryAction && (
            <div className="flex-1 sm:flex-none [&>*]:w-full sm:[&>*]:w-auto">
              {primaryAction}
            </div>
          )}
        </div>
      ) : (
        actions && (
          <div className="flex flex-wrap items-center gap-3 max-lg:[&>*]:shrink-0">
            {actions}
          </div>
        )
      )}
    </div>
  );
}
