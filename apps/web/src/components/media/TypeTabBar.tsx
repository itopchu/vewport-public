'use client';

import type { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { TYPE_TABS, type TypeTab } from './media-type-tabs';

interface TypeTabBarProps {
  widgetsTab: boolean;
  typeTab: TypeTab;
  onSelectType: (id: TypeTab) => void;
  onSelectWidgets: () => void;
  tagFilter: string;
  onTagFilter: (tag: string) => void;
  allTags: string[];
  tTabs: ReturnType<typeof useTranslations>;
  tToolbar: ReturnType<typeof useTranslations>;
}

/**
 * The media type-tab segmented control + tag-filter select. Extracted so the
 * identical control renders for both the widgets-tab toolbar and the
 * file-manager toolbar without duplicating markup. Kept outside the route module so Next only sees valid page exports.
 */
export function TypeTabBar({
  widgetsTab,
  typeTab,
  onSelectType,
  onSelectWidgets,
  tagFilter,
  onTagFilter,
  allTags,
  tTabs,
  tToolbar,
}: TypeTabBarProps): JSX.Element {
  return (
    <>
      {/* The 44px touch floor widens these chips past 390px, and the parent
          clips rather than scrolls — which truncated the Widgets "soon" badge.
          Scroll the strip as a peeking rail below `sm` so every chip stays
          reachable; children must not shrink or they'd re-compress under 44px. */}
      {/* On phones this strip now renders only INSIDE the filter sheet
          (MOBILE.md §3b rule 7), where there is vertical room — so it wraps
          instead of scrolling. The old `max-sm:overflow-x-auto` peeking rail
          existed because the strip had to share the toolbar row; it doesn't
          any more, and a wrapped strip shows every type at once. */}
      <div className="flex items-center gap-1 rounded-md border border-border bg-bg-tertiary p-0.5 max-sm:min-w-0 max-sm:max-w-full max-sm:flex-wrap">
        {TYPE_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => onSelectType(tab.id)}
            data-testid={`media-tab-${tab.id}`}
            className={cn(
              // py-1 is ~26px; give the type chips the 44px touch floor below
              // `sm` while keeping the dense desktop height (MOBILE.md §3).
              'rounded px-3 py-1 text-xs font-medium transition-colors max-lg:inline-flex max-lg:h-11 max-lg:min-w-11 max-lg:items-center max-lg:justify-center',
              !widgetsTab && typeTab === tab.id
                ? 'bg-accent-primary text-[color:var(--accent-on)]'
                : 'text-text-secondary hover:text-text-primary',
            )}
          >
            {tTabs(tab.labelKey)}
          </button>
        ))}
        <button
          type="button"
          onClick={onSelectWidgets}
          data-testid="media-tab-widgets"
          className={cn(
            'inline-flex items-center gap-1.5 rounded px-3 py-1 text-xs font-medium transition-colors max-lg:h-11',
            widgetsTab
              ? 'bg-accent-primary text-[color:var(--accent-on)]'
              : 'text-text-secondary hover:text-text-primary',
          )}
        >
          {tTabs('widgets')}
          <span
            className={cn(
              'rounded-full px-1.5 py-0.5 text-4xs font-semibold uppercase tracking-wide',
              widgetsTab
                ? 'bg-white/20 text-white'
                : 'bg-[var(--tone-info-bg)] text-[var(--tone-info-fg)]',
            )}
          >
            {tTabs('widgetsSoonBadge')}
          </span>
        </button>
      </div>

      <select
        value={tagFilter}
        onChange={(e) => onTagFilter(e.target.value)}
        aria-label={tToolbar('tagFilterAriaLabel')}
        data-testid="media-tag-filter"
        className="h-10 max-lg:h-11 rounded-md border border-border bg-bg-tertiary px-3 text-sm text-text-primary outline-none focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted"
      >
        <option value="all">{tToolbar('tagFilterAll')}</option>
        {allTags.map((tag) => (
          <option key={tag} value={tag}>
            {tag}
          </option>
        ))}
      </select>
    </>
  );
}

