'use client';

import Link from 'next/link';
import { useMemo, useState, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { ScreenStatus } from '@vewport/shared-types';
import { CollapsibleSection } from '@/components/shared/collapsible-section';
import { Badge, type BadgeTone } from '@/components/shared/badge';
import { Input } from '@/components/shared/input';
import {
  DataCard,
  DataCardStack,
  DataTableScroller,
  type DataCardField,
} from '@/components/shared/DataCardStack';
import { ScreenActivityTimeline } from '@/components/analytics/ScreenActivityTimeline';
import { useIsDesktopViewport } from '@/hooks/useIsDesktopViewport';
import { screenStatusBadgeKey } from '@/lib/format-analytics';
import { cn } from '@/lib/utils';
import type { ScreenWithUptime } from '@/hooks/useAnalytics';

/** Above this many screens, a name filter earns its keep. */
const SEARCH_VISIBLE_THRESHOLD = 10;

/** Rows rendered per group before the "Show all" affordance takes over. */
const INITIAL_ROW_CAP = 15;

/** Below this 24h uptime, an otherwise-online screen still counts as
 *  "needs attention" (flaky, not just fully down). */
const LOW_UPTIME_ATTENTION_THRESHOLD_PERCENT = 90;

function statusTone(status: ScreenStatus): BadgeTone {
  switch (status) {
    case ScreenStatus.ONLINE:
      return 'success';
    case ScreenStatus.OFFLINE:
    case ScreenStatus.ERROR:
      return 'error';
    case ScreenStatus.PAIRING:
      return 'neutral';
  }
}

function needsAttention(row: ScreenWithUptime): boolean {
  if (
    row.screen.status === ScreenStatus.OFFLINE ||
    row.screen.status === ScreenStatus.ERROR
  ) {
    return true;
  }
  return (
    row.uptimePercent !== null &&
    row.uptimePercent < LOW_UPTIME_ATTENTION_THRESHOLD_PERCENT
  );
}

interface ScreensSectionProps {
  screens: ScreenWithUptime[];
  emptyLabel: string;
}

/**
 * The Analytics overview's screens list, redesigned to stay usable and fast
 * past 100 screens (Analytics-redesign, 2026-08):
 *
 * - Screens split into a "needs attention" group (offline/error/low-uptime,
 *   open by default) and a "healthy" group (collapsed behind a count).
 * - Each group renders at most {@link INITIAL_ROW_CAP} rows until "Show all"
 *   is clicked, so a huge fleet doesn't dump hundreds of DOM rows at once.
 * - The per-row activity timeline is NOT mounted for every row up front —
 *   attention rows show it always (there are few, and it's the point), but
 *   healthy rows only mount it once the row is expanded on demand.
 * - A single {@link ScreenActivityTimeline} instance per row, gated by
 *   {@link useIsDesktopViewport} so the mobile card and desktop table
 *   representations (both always mounted, CSS picks one — see
 *   `DataCardStack`) never BOTH mount a live-fetching timeline at once.
 */
export function ScreensSection({
  screens,
  emptyLabel,
}: ScreensSectionProps): JSX.Element {
  const t = useTranslations('analytics');
  const [search, setSearch] = useState('');
  const [showAllAttention, setShowAllAttention] = useState(false);
  const [showAllHealthy, setShowAllHealthy] = useState(false);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const isDesktop = useIsDesktopViewport();

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return screens;
    return screens.filter((row) => row.screen.name.toLowerCase().includes(q));
  }, [screens, search]);

  const { attention, healthy } = useMemo(() => {
    const attentionRows: ScreenWithUptime[] = [];
    const healthyRows: ScreenWithUptime[] = [];
    for (const row of filtered) {
      (needsAttention(row) ? attentionRows : healthyRows).push(row);
    }
    // Worst-first: unknown uptime (-1) sorts alongside 0%, both ahead of any
    // measured value, since "we don't even know" is itself worth a look.
    attentionRows.sort(
      (a, b) => (a.uptimePercent ?? -1) - (b.uptimePercent ?? -1),
    );
    healthyRows.sort((a, b) => a.screen.name.localeCompare(b.screen.name));
    return { attention: attentionRows, healthy: healthyRows };
  }, [filtered]);

  const toggleExpanded = (id: string): void => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  if (screens.length === 0) {
    return <p className="text-sm text-text-secondary">{emptyLabel}</p>;
  }

  return (
    <div className="flex flex-col gap-4">
      {screens.length > SEARCH_VISIBLE_THRESHOLD && (
        <div className="relative max-w-sm">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-tertiary"
          />
          <Input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('overview.searchPlaceholder')}
            aria-label={t('overview.searchAriaLabel')}
            className="pl-9"
            data-testid="analytics-screens-search"
          />
        </div>
      )}

      <CollapsibleSection
        title={t('overview.needsAttentionTitle')}
        badge={
          <Badge tone="warning" data-testid="analytics-attention-count">
            {attention.length}
          </Badge>
        }
        defaultOpen
        testId="analytics-screens-attention"
      >
        <ScreenGroupRows
          rows={attention}
          expanded={showAllAttention}
          onShowAll={() => setShowAllAttention(true)}
          alwaysShowTimeline
          expandedIds={expandedIds}
          onToggleExpand={toggleExpanded}
          emptyLabel={t('overview.needsAttentionEmpty')}
          isDesktop={isDesktop}
        />
      </CollapsibleSection>

      <CollapsibleSection
        title={t('overview.healthyTitle')}
        badge={
          <Badge tone="success" data-testid="analytics-healthy-count">
            {healthy.length}
          </Badge>
        }
        testId="analytics-screens-healthy"
      >
        <ScreenGroupRows
          rows={healthy}
          expanded={showAllHealthy}
          onShowAll={() => setShowAllHealthy(true)}
          alwaysShowTimeline={false}
          expandedIds={expandedIds}
          onToggleExpand={toggleExpanded}
          emptyLabel={t('overview.healthyEmpty')}
          isDesktop={isDesktop}
        />
      </CollapsibleSection>
    </div>
  );
}

interface ScreenGroupRowsProps {
  rows: ScreenWithUptime[];
  /** Whether "Show all" has already been clicked for this group. */
  expanded: boolean;
  onShowAll: () => void;
  /** Attention rows always mount their timeline; healthy rows mount it only
   *  once individually expanded via {@link expandedIds}. */
  alwaysShowTimeline: boolean;
  expandedIds: ReadonlySet<string>;
  onToggleExpand: (id: string) => void;
  emptyLabel: string;
  isDesktop: boolean;
}

function ScreenGroupRows({
  rows,
  expanded,
  onShowAll,
  alwaysShowTimeline,
  expandedIds,
  onToggleExpand,
  emptyLabel,
  isDesktop,
}: ScreenGroupRowsProps): JSX.Element {
  const t = useTranslations('analytics');
  const tStatus = useTranslations('analytics.statusBadge');
  const tCommon = useTranslations('common');
  const locale = useLocale();

  const percentFormatter = useMemo(
    () =>
      new Intl.NumberFormat(locale, {
        style: 'percent',
        maximumFractionDigits: 0,
      }),
    [locale],
  );

  if (rows.length === 0) {
    return <p className="text-sm text-text-secondary">{emptyLabel}</p>;
  }

  const visible = expanded ? rows : rows.slice(0, INITIAL_ROW_CAP);
  const remaining = rows.length - visible.length;

  const isRowExpanded = (id: string): boolean =>
    alwaysShowTimeline || expandedIds.has(id);

  /**
   * Renders either the "show activity" toggle (collapsed) or the real,
   * fetching `ScreenActivityTimeline` (expanded) — but the real component
   * only when `mountHere` is true. Both the mobile-card and desktop-table
   * call sites render the same collapsed button (harmless duplicate static
   * markup, one copy always CSS-hidden), but pass `mountHere` keyed to
   * {@link isDesktop} so exactly ONE of the two ever mounts the timeline.
   */
  const timelineSlot = (
    row: ScreenWithUptime,
    mountHere: boolean,
  ): ReactNode => {
    if (!isRowExpanded(row.screen.id)) {
      return (
        <button
          type="button"
          onClick={() => onToggleExpand(row.screen.id)}
          data-testid={`analytics-expand-timeline-${row.screen.id}`}
          className="min-h-11 text-xs font-medium text-accent-text hover:underline lg:min-h-0"
        >
          {t('overview.showActivity')}
        </button>
      );
    }
    return mountHere ? (
      <ScreenActivityTimeline
        screenId={row.screen.id}
        defaultGranularity="recent2h"
        compact
      />
    ) : null;
  };

  const fieldsFor = (row: ScreenWithUptime): DataCardField[] => [
    {
      label: t('overview.colStatus'),
      value: (
        <Badge tone={statusTone(row.screen.status)} size="xs">
          {tStatus(screenStatusBadgeKey(row.screen.status))}
        </Badge>
      ),
    },
    {
      label: t('overview.colUptime24h'),
      value:
        row.uptimePercent === null
          ? tCommon('dashPlaceholder')
          : percentFormatter.format(row.uptimePercent / 100),
    },
    {
      label: t('overview.colRecent2h'),
      block: true,
      value: timelineSlot(row, !isDesktop),
    },
  ];

  return (
    <div className="flex flex-col gap-3">
      <DataCardStack data-testid="analytics-screen-cards">
        {visible.map((row) => (
          <DataCard
            key={row.screen.id}
            title={
              <Link
                href={'/analytics/screens/' + row.screen.slug}
                className="inline-flex items-center text-[color:var(--tone-brand-fg)] hover:underline max-lg:min-h-11"
              >
                {row.screen.name}
              </Link>
            }
            fields={fieldsFor(row)}
          />
        ))}
      </DataCardStack>
      <DataTableScroller className="rounded-md border border-border">
        <table className="w-full text-left text-sm">
          <thead className="bg-bg-tertiary/40 text-text-secondary">
            <tr>
              <th className="px-4 py-2 font-medium">{t('overview.colName')}</th>
              <th className="px-4 py-2 font-medium">{t('overview.colStatus')}</th>
              <th className="px-4 py-2 font-medium">
                {t('overview.colUptime24h')}
              </th>
              <th className="px-4 py-2 font-medium">{t('overview.colRecent2h')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {visible.map((row) => (
              <tr key={row.screen.id} className="hover:bg-bg-tertiary/30">
                <td className="px-4 py-2">
                  <Link
                    href={'/analytics/screens/' + row.screen.slug}
                    className="text-[color:var(--tone-brand-fg)] hover:underline"
                  >
                    {row.screen.name}
                  </Link>
                </td>
                <td className="px-4 py-2">
                  <Badge tone={statusTone(row.screen.status)} size="xs">
                    {tStatus(screenStatusBadgeKey(row.screen.status))}
                  </Badge>
                </td>
                <td className="px-4 py-2 font-mono text-xs text-text-primary">
                  {row.uptimePercent === null
                    ? tCommon('dashPlaceholder')
                    : percentFormatter.format(row.uptimePercent / 100)}
                </td>
                <td className="px-4 py-2">
                  <div className="min-w-[7.5rem] max-w-[12rem]">
                    {timelineSlot(row, isDesktop)}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </DataTableScroller>

      {remaining > 0 && (
        <button
          type="button"
          onClick={onShowAll}
          data-testid="analytics-screens-show-all"
          className={cn(
            'self-start rounded-md border border-border px-3 text-xs font-medium text-text-primary',
            'min-h-11 transition-colors hover:bg-bg-tertiary lg:min-h-9',
          )}
        >
          {t('overview.showAllScreens', { count: rows.length })}
        </button>
      )}
    </div>
  );
}
