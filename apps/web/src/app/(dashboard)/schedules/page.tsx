'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { BarChart3, CalendarDays, List, PartyPopper, Plus, Upload } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import {
  ScheduleContentType,
  ScheduleRecurrence,
  ScheduleTargetType,
  type ScheduleRule,
} from '@vewport/shared-types';
import { PageHeader } from '@/components/shared/PageHeader';
import { Button } from '@/components/shared/button';
import { Card } from '@/components/shared/card';
import { QueryError } from '@/components/shared/query-error';
import { EmptyState } from '@/components/shared/empty-state';
import { Input } from '@/components/shared/input';
import { Select } from '@/components/shared/select';
import { DateTimeField, isDateTimeFieldValid } from '@/components/schedules/DateTimeField';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import {
  CollectionToolbar,
  type ActiveFilterChip,
} from '@/components/shared/CollectionToolbar';
import { SortableColumnHeader } from '@/components/shared/SortableColumnHeader';
import { NoMatchState } from '@/components/shared/empty-state';
import { MilestoneDialog } from '@/components/shared/MilestoneDialog';
import { downloadScheduleIcs, type ListSchedulesResponse } from '@/lib/schedules-api';
import { contentTypeKey } from '@/lib/format-schedule';
import { formatErrorMessage } from '@/lib/utils';
import { sortRows, type SortAccessors } from '@/lib/sort';
import { useUndoableAction } from '@/hooks/useUndoableAction';
import { useSectionSort } from '@/hooks/useSectionSort';
import {
  schedulesKeys,
  useCreateSchedule,
  useDeleteSchedule,
  useScheduleGroupOptions,
  useSchedulePlaylistOptions,
  useSchedulesList,
  useScheduleScreenOptions,
} from '@/hooks/useSchedules';
import { useAuthStore } from '@/stores/authStore';
import { useUIStore } from '@/stores/uiStore';
import { ScheduleCalendar } from '@/components/schedules/ScheduleCalendar';
import { RecurrenceDetailFields } from '@/components/schedules/RecurrenceDetailFields';
import { ImportIcsDialog } from '@/components/schedules/ImportIcsDialog';
import { ScheduleCard } from '@/components/schedules/ScheduleCard';
import { ScheduleRow } from '@/components/schedules/ScheduleRow';
import { Next24hStrip } from '@/components/schedules/Next24hStrip';
import { useViewMode } from '@/hooks/useViewMode';

type RecurrenceFilter = 'all' | ScheduleRecurrence;
type ContentTypeFilter = 'all' | ScheduleContentType;

type RecurrenceChipKey =
  | 'recurrenceAlways'
  | 'recurrenceDaily'
  | 'recurrenceWeekly'
  | 'recurrenceMonthly'
  | 'recurrenceOnce';

type ContentChipKey = 'playlist' | 'livestream' | 'sleep';

interface RecurrenceOption {
  value: RecurrenceFilter;
  /** Translation key under `schedules.statusBadge`, or 'all' for the
   *  pan-namespace `schedules.filters.all` fallback. */
  labelKey: RecurrenceChipKey | 'all';
}

interface ContentOption {
  value: ContentTypeFilter;
  /** Translation key under `schedules.contentType`, or 'all'. */
  labelKey: ContentChipKey | 'all';
}

const RECURRENCE_OPTIONS: ReadonlyArray<RecurrenceOption> = [
  { value: 'all', labelKey: 'all' },
  { value: ScheduleRecurrence.ALWAYS, labelKey: 'recurrenceAlways' },
  { value: ScheduleRecurrence.DAILY, labelKey: 'recurrenceDaily' },
  { value: ScheduleRecurrence.WEEKLY, labelKey: 'recurrenceWeekly' },
  { value: ScheduleRecurrence.MONTHLY, labelKey: 'recurrenceMonthly' },
  { value: ScheduleRecurrence.ONCE, labelKey: 'recurrenceOnce' },
];

const CONTENT_OPTIONS: ReadonlyArray<ContentOption> = [
  { value: 'all', labelKey: 'all' },
  { value: ScheduleContentType.PLAYLIST, labelKey: 'playlist' },
  { value: ScheduleContentType.LIVESTREAM, labelKey: 'livestream' },
  { value: ScheduleContentType.SLEEP, labelKey: 'sleep' },
];

/** Column accessors for the Schedules list sort (Phase 5, ADR 192).
 *  `useSchedulesList` requests one 100-row page with no "load more" — the
 *  list has never exposed pagination beyond that snapshot — so sorting the
 *  loaded set is stable and matches exactly what the operator can see. */
const SCHEDULE_SORT_ACCESSORS: SortAccessors<ScheduleRule> = {
  name: (s) => s.name,
  recurrence: (s) => s.recurrence,
  priority: (s) => s.priority,
};

/**
 * Friendly "Repeats" ordering, used by the create dialog's recurrence
 * dropdown. ALWAYS first (the most common starting point), then the
 * increasing-cadence rules, then ONCE. Each option renders a plain-language
 * label + one-line description from `schedules.repeats.*` rather than the raw
 * enum value. The editor reuses the same constant.
 */
const RECURRENCE_CHOICES: ReadonlyArray<ScheduleRecurrence> = [
  ScheduleRecurrence.ALWAYS,
  ScheduleRecurrence.DAILY,
  ScheduleRecurrence.WEEKLY,
  ScheduleRecurrence.MONTHLY,
  ScheduleRecurrence.ONCE,
];

/** i18n key suffix (under `schedules.repeats`) for a recurrence value. */
function repeatsKey(r: ScheduleRecurrence): string {
  switch (r) {
    case ScheduleRecurrence.ALWAYS:
      return 'always';
    case ScheduleRecurrence.DAILY:
      return 'daily';
    case ScheduleRecurrence.WEEKLY:
      return 'weekly';
    case ScheduleRecurrence.MONTHLY:
      return 'monthly';
    case ScheduleRecurrence.ONCE:
      return 'once';
  }
}

export default function SchedulesPage(): JSX.Element {
  const router = useRouter();
  const t = useTranslations('schedules');
  const tPage = useTranslations('schedules.page');
  const tActions = useTranslations('schedules.actions');
  const tTabs = useTranslations('schedules.tabs');
  const tToolbar = useTranslations('schedules.toolbar');
  const tFilters = useTranslations('schedules.filters');
  const tCount = useTranslations('schedules.count');
  const tEmpty = useTranslations('schedules.empty');
  const tStatus = useTranslations('schedules.statusBadge');
  const tContentType = useTranslations('schedules.contentType');
  const tToasts = useTranslations('schedules.toasts');
  const tCommon = useTranslations('common');

  const orgId = useAuthStore((s) => s.activeOrgId);
  const queryClient = useQueryClient();
  const {
    data: schedules = [],
    isLoading: loading,
    isError,
    error: queryError,
    refetch: refetchSchedules,
  } = useSchedulesList();
  const deleteMut = useDeleteSchedule();

  const [tab, setTab] = useState<'list' | 'calendar'>('list');
  // List-tab-only view switch. Details (dense rows) is the default;
  // Icons is the card grid. Sticky per section. Never applies to the
  // calendar tab — that's a different paradigm.
  const { viewMode, setViewMode } = useViewMode('schedules', 'details');
  const { sort, toggleSort } = useSectionSort('schedules');
  const { run: runUndoableDelete } = useUndoableAction();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  // Peak-end milestone (Phase 5, ADR 192): the first schedule a workspace
  // ever creates gets a one-time celebration — schedules go live immediately
  // (ADR 184 default-active resolver), so "created" IS "live" here. The
  // detail-page redirect that normally follows creation is deferred to the
  // dialog's CTA.
  const isMilestoneSeen = useUIStore((s) => s.isMilestoneSeen);
  const markMilestoneSeen = useUIStore((s) => s.markMilestoneSeen);
  const tMilestones = useTranslations('milestones.firstSchedule');
  const [pendingMilestoneScheduleId, setPendingMilestoneScheduleId] =
    useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [recurrenceFilter, setRecurrenceFilter] = useState<RecurrenceFilter>('all');
  const [contentFilter, setContentFilter] = useState<ContentTypeFilter>('all');

  const filtersActive = search.trim() !== '' || recurrenceFilter !== 'all' || contentFilter !== 'all';
  const visibleSchedules = useMemo(() => {
    const q = search.trim().toLowerCase();
    return schedules.filter((s) =>
      (!q || s.name.toLowerCase().includes(q)) &&
      (recurrenceFilter === 'all' || s.recurrence === recurrenceFilter) &&
      (contentFilter === 'all' || s.contentType === contentFilter),
    );
  }, [schedules, search, recurrenceFilter, contentFilter]);
  const sortedSchedules = useMemo(
    () => sortRows(visibleSchedules, sort, SCHEDULE_SORT_ACCESSORS),
    [visibleSchedules, sort],
  );
  const clearFilters = (): void => {
    setSearch('');
    setRecurrenceFilter('all');
    setContentFilter('all');
  };

  // Phase 4 #3 (ADR 191): undo replaces the confirm dialog for this
  // reversible row delete — same pattern as the Playlists list page.
  // `apply`/`restore` patch the exact `useSchedulesList()` cache entry
  // (the RAW `ListSchedulesResponse` the query caches, not the `select`ed
  // sorted array the hook returns) so the row disappears immediately;
  // `commit` reuses `useDeleteSchedule` as-is. `listKey` is computed inside
  // the handler (not at render time) so a delete never fires against a
  // stale org id captured on an earlier render.
  const handleDelete = (id: string): void => {
    const schedule = schedules.find((s) => s.id === id);
    if (!schedule) return;
    const listKey = schedulesKeys.list(orgId);
    runUndoableDelete({
      id,
      apply: () => {
        queryClient.setQueryData<ListSchedulesResponse>(listKey, (prev) =>
          prev ? { ...prev, data: prev.data.filter((row) => row.id !== id) } : prev,
        );
      },
      restore: () => {
        queryClient.setQueryData<ListSchedulesResponse>(listKey, (prev) =>
          prev ? { ...prev, data: [schedule, ...prev.data] } : prev,
        );
      },
      commit: () => deleteMut.mutateAsync(id),
      message: tToasts('undoDeleted'),
      undoLabel: tCommon('undo'),
      errorMessage: tToasts('undoDeleteFailed'),
      onCommitError: () => {
        void queryClient.invalidateQueries({ queryKey: schedulesKeys.all(orgId) });
      },
    });
  };

  const handleExport = async (schedule: ScheduleRule): Promise<void> => {
    try {
      const blob = await downloadScheduleIcs(schedule.id);
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      const slug =
        schedule.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 64) || schedule.id;
      a.href = url;
      a.download = 'schedule-' + slug + '.ics';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      window.alert(tToasts('exportFailed', { message: msg }));
    }
  };

  const refreshList = async (): Promise<void> => {
    await queryClient.invalidateQueries({
      queryKey: schedulesKeys.all(orgId),
    });
  };

  // Label lookups for the filter chips. The `all` chip lives under
  // `schedules.filters.all`; everything else lives under the badge or
  // content-type namespace, so we keep the resolver inline rather than
  // forcing every label into one namespace.
  const recurrenceChipLabel = (opt: RecurrenceOption): string =>
    opt.labelKey === 'all' ? tFilters('all') : tStatus(opt.labelKey);
  const contentChipLabel = (opt: ContentOption): string =>
    opt.labelKey === 'all' ? tFilters('all') : tContentType(opt.labelKey);

  // MOBILE.md §3b rule 7 (same shape as /media): with the filter controls
  // collapsed behind the toolbar's Filters sheet, the applied state still has
  // to be visible — and clearable — without reopening it. Only non-default
  // values become chips.
  const activeFilterChips: ActiveFilterChip[] = [];
  if (recurrenceFilter !== 'all') {
    const opt = RECURRENCE_OPTIONS.find((o) => o.value === recurrenceFilter);
    if (opt) {
      activeFilterChips.push({
        key: 'recurrence',
        label: recurrenceChipLabel(opt),
        onClear: () => setRecurrenceFilter('all'),
      });
    }
  }
  if (contentFilter !== 'all') {
    const opt = CONTENT_OPTIONS.find((o) => o.value === contentFilter);
    if (opt) {
      activeFilterChips.push({
        key: 'content',
        label: contentChipLabel(opt),
        onClear: () => setContentFilter('all'),
      });
    }
  }

  return (
    <div>
      <PageHeader
        title={tPage('title')}
        description={tPage('description')}
        // MOBILE.md §3b: one pinned primary action; the ICS import and the
        // analytics cross-sell collapse into the overflow below `lg`.
        primaryAction={
          <Button
            onClick={() => setDialogOpen(true)}
            data-testid="schedule-new-button"
            className="inline-flex items-center gap-2"
          >
            <Plus className="h-4 w-4" aria-hidden />
            {tActions('new')}
          </Button>
        }
        secondaryActionsLabel={tCommon('moreActions')}
        secondaryActions={[
          {
            key: 'import-ics',
            label: tActions('importIcs'),
            icon: <Upload className="h-4 w-4 shrink-0" aria-hidden />,
            onSelect: () => setImportOpen(true),
            testId: 'schedule-import-button',
          },
          {
            key: 'analytics',
            label: tActions('viewAnalytics'),
            icon: <BarChart3 className="h-4 w-4 shrink-0" aria-hidden />,
            href: '/analytics',
            testId: 'schedules-flow-cta',
          },
        ]}
      />

      {toast && (
        <div
          className="mb-4 rounded-md border border-status-success/30 bg-status-success/10 p-3 text-sm text-status-success"
          data-testid="schedule-toast"
          role="status"
        >
          {toast}
        </div>
      )}

      {!loading && schedules.length > 0 && <Next24hStrip schedules={schedules} />}

      <div className="mb-4 flex flex-wrap items-center gap-2 border-b border-border">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setTab('list')}
            data-testid="schedules-tab-list"
            className={
              'flex items-center gap-2 px-4 py-2 text-sm max-lg:min-h-11 ' +
              (tab === 'list'
                ? 'border-b-2 border-accent-primary text-text-primary'
                : 'text-text-tertiary hover:text-text-primary')
            }
          >
            <List className="h-3.5 w-3.5" />
            {tTabs('list')}
          </button>
          <button
            type="button"
            onClick={() => setTab('calendar')}
            data-testid="schedules-tab-calendar"
            className={
              'flex items-center gap-2 px-4 py-2 text-sm max-lg:min-h-11 ' +
              (tab === 'calendar'
                ? 'border-b-2 border-accent-primary text-text-primary'
                : 'text-text-tertiary hover:text-text-primary')
            }
          >
            <CalendarDays className="h-3.5 w-3.5" />
            {tTabs('calendar')}
          </button>
        </div>
      </div>

      {isError && (
        <QueryError
          testId="schedules-error"
          error={queryError}
          onRetry={() => void refetchSchedules()}
          className="mb-4"
        />
      )}

      {loading ? (
        <p className="text-sm text-text-tertiary">{t('loading')}</p>
      ) : tab === 'list' ? (
        schedules.length === 0 ? (
          <EmptyState
            testId="schedules-empty"
            icon={CalendarDays}
            title={tEmpty('noneTitle')}
            description={tEmpty('noneDescription')}
            primaryCta={{
              label: tActions('new'),
              icon: Plus,
              onClick: () => setDialogOpen(true),
              testId: 'schedules-empty-cta',
            }}
            secondaryCta={{
              label: tEmpty('importCta'),
              onClick: () => setImportOpen(true),
            }}
          />
        ) : (
          <Card className="overflow-hidden p-0">
            <CollectionToolbar
              search={search}
              onSearchChange={setSearch}
              searchPlaceholder={tToolbar('searchPlaceholder')}
              searchAriaLabel={tToolbar('searchAriaLabel')}
              searchTestId="schedules-search"
              viewMode={viewMode}
              onViewModeChange={setViewMode}
              viewSection="schedules"
              collapseFiltersOnMobile
              activeFilters={activeFilterChips}
              filterSheetTitle={tCommon('filters')}
              filters={
                /* Two compact selects, not the former 10-chip wall: every
                   option was rendered as an always-visible pill in the
                   toolbar, which wrapped into a multi-row pile on phones and
                   crowded the row on desktop. A select shows one value and
                   holds the rest behind the control; below `lg` both live in
                   the toolbar's Filters sheet (stacked, labels above). */
                <>
                  <FilterSelect<RecurrenceFilter, RecurrenceOption>
                    label={tToolbar('filterRecurrence')}
                    testId="schedules-recurrence-filter"
                    options={RECURRENCE_OPTIONS}
                    labelFor={recurrenceChipLabel}
                    value={recurrenceFilter}
                    onChange={setRecurrenceFilter}
                  />
                  <FilterSelect<ContentTypeFilter, ContentOption>
                    label={tToolbar('filterContentType')}
                    testId="schedules-content-filter"
                    options={CONTENT_OPTIONS}
                    labelFor={contentChipLabel}
                    value={contentFilter}
                    onChange={setContentFilter}
                  />
                </>
              }
            />
            <div className="flex items-center justify-between border-b border-border px-4 py-2 text-xs text-text-secondary">
              <span data-testid="schedules-count">
                {visibleSchedules.length === schedules.length
                  ? tCount('all', { count: schedules.length })
                  : tCount('filtered', {
                      visible: visibleSchedules.length,
                      total: schedules.length,
                    })}
              </span>
              {filtersActive && (
                <button type="button" onClick={clearFilters} data-testid="schedules-clear-filters" className="font-medium text-accent-text transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]">
                  {tCommon('clearFilters')}
                </button>
              )}
            </div>
            {visibleSchedules.length === 0 ? (
              <NoMatchState
                message={tEmpty('noMatch')}
                onClearFilters={filtersActive ? clearFilters : undefined}
                clearFiltersLabel={tCommon('clearFilters')}
                testId="schedules-no-match"
              />
            ) : viewMode === 'details' ? (
              /* Details: dense Windows-Explorer-style rows. Mirrors the
                 Designs list; meta stacks below sm for phones. Sortable
                 header (Phase 5, ADR 192): Name / Recurrence / Priority
                 cycle none → asc → desc → none. Target/Content/Window are
                 derived/compound values, not sortable scalars. */
              <div data-testid="schedules-list">
                <div className="hidden border-b border-border bg-bg-tertiary/40 px-4 py-2 text-xs font-medium uppercase tracking-wide text-text-tertiary sm:flex sm:items-center sm:gap-3">
                  <SortableColumnHeader
                    className="flex-1"
                    label={t('columns.name')}
                    column="name"
                    sort={sort}
                    onSort={toggleSort}
                    testId="schedule-sort-name"
                  />
                  <span className="w-28 text-right">{t('columns.target')}</span>
                  <span className="hidden w-20 text-right md:block">
                    {t('columns.content')}
                  </span>
                  <SortableColumnHeader
                    className="w-24 text-right"
                    label={t('columns.recurrence')}
                    column="recurrence"
                    sort={sort}
                    onSort={toggleSort}
                    testId="schedule-sort-recurrence"
                  />
                  <span className="hidden w-40 text-right lg:block">
                    {t('columns.window')}
                  </span>
                  <SortableColumnHeader
                    className="w-12 text-right"
                    label={t('columns.priority')}
                    column="priority"
                    sort={sort}
                    onSort={toggleSort}
                    testId="schedule-sort-priority"
                  />
                  <span className="w-8 shrink-0" aria-hidden />
                </div>
                {sortedSchedules.map((s) => (
                  <ScheduleRow
                    key={s.id}
                    schedule={s}
                    onDelete={handleDelete}
                    onExport={(sched) => void handleExport(sched)}
                  />
                ))}
              </div>
            ) : (
              /* Icons: responsive card grid of the same data. */
              <div
                data-testid="schedules-grid"
                className="grid grid-cols-1 gap-3 p-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
              >
                {sortedSchedules.map((s) => (
                  <ScheduleCard
                    key={s.id}
                    schedule={s}
                    onDelete={handleDelete}
                    onExport={(sched) => void handleExport(sched)}
                  />
                ))}
              </div>
            )}
          </Card>
        )
      ) : (
        <ScheduleCalendar />
      )}

      {dialogOpen && (
        <CreateScheduleDialog
          onClose={() => setDialogOpen(false)}
          onCreated={(s) => {
            setDialogOpen(false);
            if (!isMilestoneSeen('first-schedule-live')) {
              markMilestoneSeen('first-schedule-live');
              setPendingMilestoneScheduleId(s.id);
              return;
            }
            router.push('/schedules/' + s.id);
          }}
        />
      )}

      {pendingMilestoneScheduleId && (
        <MilestoneDialog
          icon={PartyPopper}
          title={tMilestones('title')}
          description={tMilestones('description')}
          ctaLabel={tMilestones('cta')}
          onCta={() => {
            const id = pendingMilestoneScheduleId;
            setPendingMilestoneScheduleId(null);
            router.push('/schedules/' + id);
          }}
          testId="milestone-first-schedule"
        />
      )}

      {importOpen && (
        <ImportIcsDialog
          onClose={() => setImportOpen(false)}
          onImported={(result) => {
            setImportOpen(false);
            setToast(tToasts('imported', { count: result.imported }));
            window.setTimeout(() => setToast(null), 5000);
            void refreshList();
          }}
        />
      )}
    </div>
  );
}

function CreateScheduleDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (s: ScheduleRule) => void;
}): JSX.Element {
  const t = useTranslations('schedules.create');
  const tRepeats = useTranslations('schedules.repeats');
  const tCommon = useTranslations('common');
  const createMut = useCreateSchedule();
  const { data: screens = [] } = useScheduleScreenOptions();
  const { data: groups = [] } = useScheduleGroupOptions();
  const { data: playlists = [] } = useSchedulePlaylistOptions();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [targetType, setTargetType] = useState<ScheduleTargetType>(
    ScheduleTargetType.SCREEN,
  );
  const [contentType, setContentType] = useState<ScheduleContentType>(
    ScheduleContentType.PLAYLIST,
  );
  const [recurrence, setRecurrence] = useState<ScheduleRecurrence>(
    ScheduleRecurrence.ALWAYS,
  );
  // The target/content selectors default to the first available option once
  // the org's lists load. Empty string until then; the user can also flip the
  // radios, which re-seed these from the same lists.
  const [targetId, setTargetId] = useState('');
  const [contentId, setContentId] = useState('');
  // Optional first-window fields. ONCE drives an absolute start/end DATE;
  // DAILY/WEEKLY/MONTHLY drive a daily From/Until TIME. They are sent only
  // when relevant to the chosen recurrence.
  const [startsAt, setStartsAt] = useState<string | null>(null);
  const [endsAt, setEndsAt] = useState<string | null>(null);
  const [startTimeOfDay, setStartTimeOfDay] = useState<string | null>(null);
  const [endTimeOfDay, setEndTimeOfDay] = useState<string | null>(null);
  // Recurrence-detail fields the API requires: WEEKLY needs at least one day,
  // MONTHLY needs a day-of-month or the last-day lift. Collected via the shared
  // RecurrenceDetailFields control below and sent only for the matching cadence.
  const [daysOfWeek, setDaysOfWeek] = useState<number[]>([]);
  const [monthlyDayOfMonth, setMonthlyDayOfMonth] = useState<number | null>(null);
  const [monthlyLastDayOfMonth, setMonthlyLastDayOfMonth] = useState(false);
  const submitting = createMut.isPending;

  // The reachable target list depends on the chosen target type.
  const targetItems =
    targetType === ScheduleTargetType.SCREEN_GROUP ? groups : screens;
  const firstTargetId = targetItems[0]?.id ?? '';
  const firstPlaylistId = playlists[0]?.id ?? '';
  // Seed the selectors from the loaded options without an effect: derive the
  // effective value so the first option shows immediately, and only persist a
  // chosen value once the user picks one. This keeps the controlled selects
  // populated as soon as the org's lists arrive.
  const effectiveTargetId = targetId || firstTargetId;
  const effectiveContentId =
    contentType === ScheduleContentType.PLAYLIST
      ? contentId || firstPlaylistId
      : contentId;

  // When the user flips Target type the visible options change but the
  // current targetId still references an item from the previous list, so we
  // reset to the first available option of the new type. Mirrors the bug fix
  // in commit e2290be on the schedule detail page.
  const handleTargetTypeChange = (next: ScheduleTargetType): void => {
    setTargetType(next);
    const list = next === ScheduleTargetType.SCREEN_GROUP ? groups : screens;
    setTargetId(list[0]?.id ?? '');
  };

  const handleContentTypeChange = (next: ScheduleContentType): void => {
    setContentType(next);
    // PLAYLIST seeds the first playlist as the target; LIVESTREAM clears it so
    // the operator types a URL into the field; SLEEP has no content target
    // (contentId stays empty and is omitted on submit).
    setContentId(
      next === ScheduleContentType.PLAYLIST ? playlists[0]?.id ?? '' : '',
    );
  };

  const isSleep = contentType === ScheduleContentType.SLEEP;
  const isLivestream = contentType === ScheduleContentType.LIVESTREAM;
  const isOnce = recurrence === ScheduleRecurrence.ONCE;
  const isWeekly = recurrence === ScheduleRecurrence.WEEKLY;
  const isMonthly = recurrence === ScheduleRecurrence.MONTHLY;
  const isDayParted =
    recurrence === ScheduleRecurrence.DAILY ||
    recurrence === ScheduleRecurrence.WEEKLY ||
    recurrence === ScheduleRecurrence.MONTHLY;

  const submit = async (): Promise<void> => {
    if (!name.trim()) {
      setError(t('errorNameRequired'));
      return;
    }
    // SLEEP needs no content target; everything else requires one.
    if (!effectiveTargetId || (!isSleep && !effectiveContentId)) {
      setError(t('errorPickTargetContent'));
      return;
    }
    // WEEKLY / MONTHLY carry recurrence detail the API requires — validate it
    // here so the operator gets a clear message instead of a raw 400.
    if (isWeekly && daysOfWeek.length === 0) {
      setError(t('errorWeeklyDays'));
      return;
    }
    if (isMonthly && !monthlyLastDayOfMonth && monthlyDayOfMonth == null) {
      setError(t('errorMonthlyDay'));
      return;
    }
    // The DateTimeField popovers already render an inline invalid state +
    // hint when end isn't after start, but that alone never blocked submit
    // (Phase 5, ADR 192) — gate here on the exact same rule.
    if (isOnce && !isDateTimeFieldValid('datetime', endsAt, startsAt)) {
      setError(t('windowEndAfterStart'));
      return;
    }
    if (
      isDayParted &&
      !isDateTimeFieldValid('time', endTimeOfDay, startTimeOfDay)
    ) {
      setError(t('windowUntilAfterFrom'));
      return;
    }
    setError(null);
    try {
      const s = await createMut.mutateAsync({
        name: name.trim(),
        targetType,
        targetId: effectiveTargetId,
        contentType,
        // SLEEP carries no contentId — the API fills its zero-UUID sentinel.
        ...(isSleep ? {} : { contentId: effectiveContentId }),
        recurrence,
        // Only send the window that matches the chosen cadence. The editor
        // can refine timezone afterward.
        ...(isOnce ? { startsAt, endsAt } : {}),
        ...(isDayParted ? { startTimeOfDay, endTimeOfDay } : {}),
        // Recurrence detail required by the API: WEEKLY days, MONTHLY day. The
        // last-day lift and an explicit day are mutually exclusive.
        ...(isWeekly ? { daysOfWeek } : {}),
        ...(isMonthly
          ? monthlyLastDayOfMonth
            ? { monthlyLastDayOfMonth: true, monthlyDayOfMonth: null }
            : { monthlyDayOfMonth }
          : {}),
        priority: 50,
      });
      onCreated(s);
    } catch (err: unknown) {
      setError(formatErrorMessage(err, tCommon('unexpectedError')));
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o && !submitting) onClose();
      }}
    >
      <DialogContent
        className="max-w-md"
        data-testid="schedule-create-dialog"
      >
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>
        <label className="block text-sm font-medium text-text-secondary">
          {t('nameLabel')}
          <Input
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value)}
            placeholder={t('namePlaceholder')}
            className="mt-1"
            data-testid="schedule-create-name"
          />
        </label>
        <label className="mt-3 block text-sm font-medium text-text-secondary">
          {t('repeatsLabel')}
          <Select
            value={recurrence}
            onChange={(e) =>
              setRecurrence(e.target.value as ScheduleRecurrence)
            }
            className="mt-1"
            data-testid="schedule-create-repeats"
          >
            {RECURRENCE_CHOICES.map((r) => (
              <option key={r} value={r}>
                {tRepeats(repeatsKey(r) + 'Label')}
              </option>
            ))}
          </Select>
          <span className="mt-1 block text-xs font-normal text-text-tertiary">
            {tRepeats(repeatsKey(recurrence) + 'Hint')}
          </span>
        </label>
        {isOnce && (
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <DateTimeField
              label={t('windowStartDate')}
              mode="datetime"
              value={startsAt}
              onChange={setStartsAt}
              testId="schedule-create-starts-at"
            />
            <DateTimeField
              label={t('windowEndDate')}
              mode="datetime"
              value={endsAt}
              onChange={setEndsAt}
              min={startsAt}
              invalidHint={t('windowEndAfterStart')}
              testId="schedule-create-ends-at"
            />
          </div>
        )}
        {isDayParted && (
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <DateTimeField
              label={t('windowFromTime')}
              mode="time"
              value={startTimeOfDay}
              onChange={setStartTimeOfDay}
              testId="schedule-create-start-time"
            />
            <DateTimeField
              label={t('windowUntilTime')}
              mode="time"
              value={endTimeOfDay}
              onChange={setEndTimeOfDay}
              min={startTimeOfDay}
              invalidHint={t('windowUntilAfterFrom')}
              testId="schedule-create-end-time"
            />
          </div>
        )}
        {(isWeekly || isMonthly) && (
          <div className="mt-3">
            <RecurrenceDetailFields
              recurrence={recurrence}
              daysOfWeek={daysOfWeek}
              monthlyDayOfMonth={monthlyDayOfMonth}
              monthlyLastDayOfMonth={monthlyLastDayOfMonth}
              onDaysOfWeekChange={setDaysOfWeek}
              onMonthlyDayOfMonthChange={setMonthlyDayOfMonth}
              onMonthlyLastDayOfMonthChange={setMonthlyLastDayOfMonth}
              idPrefix="schedule-create"
            />
          </div>
        )}
        <div className="mt-3">
          <span className="block text-sm font-medium text-text-secondary">
            {t('targetTypeLabel')}
          </span>
          <div className="mt-1 flex gap-4 text-sm text-text-primary">
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                name="schedule-create-target-type"
                checked={targetType === ScheduleTargetType.SCREEN}
                onChange={() => handleTargetTypeChange(ScheduleTargetType.SCREEN)}
                data-testid="schedule-create-target-type-screen"
              />
              <TargetTypeLabel kind={ScheduleTargetType.SCREEN} />
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                name="schedule-create-target-type"
                checked={targetType === ScheduleTargetType.SCREEN_GROUP}
                onChange={() =>
                  handleTargetTypeChange(ScheduleTargetType.SCREEN_GROUP)
                }
                data-testid="schedule-create-target-type-group"
              />
              <TargetTypeLabel kind={ScheduleTargetType.SCREEN_GROUP} />
            </label>
          </div>
        </div>
        <label className="mt-3 block text-sm font-medium text-text-secondary">
          {t('targetLabel')}
          {targetType === ScheduleTargetType.SCREEN_GROUP &&
          groups.length === 0 ? (
            <p
              className="mt-1 text-xs font-normal text-text-tertiary"
              data-testid="schedule-create-no-groups"
            >
              {t('noGroups')}
            </p>
          ) : (
            <Select
              value={effectiveTargetId}
              onChange={(e) => setTargetId(e.target.value)}
              className="mt-1"
              data-testid="schedule-create-target"
            >
              {targetItems.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          )}
        </label>
        <div className="mt-3">
          <span className="block text-sm font-medium text-text-secondary">
            {t('contentTypeLabel')}
          </span>
          <div className="mt-1 flex flex-wrap gap-4 text-sm text-text-primary">
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                name="schedule-create-content-type"
                checked={contentType === ScheduleContentType.PLAYLIST}
                onChange={() =>
                  handleContentTypeChange(ScheduleContentType.PLAYLIST)
                }
                data-testid="schedule-create-content-type-playlist"
              />
              <ContentTypeLabel kind={ScheduleContentType.PLAYLIST} />
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                name="schedule-create-content-type"
                checked={contentType === ScheduleContentType.LIVESTREAM}
                onChange={() =>
                  handleContentTypeChange(ScheduleContentType.LIVESTREAM)
                }
                data-testid="schedule-create-content-type-livestream"
              />
              <ContentTypeLabel kind={ScheduleContentType.LIVESTREAM} />
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                name="schedule-create-content-type"
                checked={contentType === ScheduleContentType.SLEEP}
                onChange={() =>
                  handleContentTypeChange(ScheduleContentType.SLEEP)
                }
                data-testid="schedule-create-content-type-sleep"
              />
              <ContentTypeLabel kind={ScheduleContentType.SLEEP} />
            </label>
          </div>
        </div>
        {isSleep ? (
          <p
            className="mt-3 text-xs text-text-tertiary"
            data-testid="schedule-create-sleep-note"
          >
            {t('sleepNote')}
          </p>
        ) : isLivestream ? (
          <label className="mt-3 block text-sm font-medium text-text-secondary">
            {t('livestreamUrlLabel')}
            <Input
              type="url"
              value={contentId}
              onChange={(e) => setContentId(e.target.value)}
              placeholder="https://example.com/stream.m3u8"
              className="mt-1"
              data-testid="schedule-create-livestream-url"
            />
          </label>
        ) : (
          <label className="mt-3 block text-sm font-medium text-text-secondary">
            {t('contentLabel')}
            <Select
              value={effectiveContentId}
              onChange={(e) => setContentId(e.target.value)}
              className="mt-1"
              data-testid="schedule-create-content"
            >
              {playlists.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </label>
        )}
        <p className="mt-3 text-xs text-text-tertiary">
          {t.rich('hint', {
            b: (chunks) => <b>{chunks}</b>,
          })}
        </p>
        {error && (
          <p
            className="text-sm text-status-error"
            data-testid="schedule-create-error"
          >
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {tCommon('cancel')}
          </Button>
          <Button
            onClick={() => void submit()}
            disabled={submitting}
            data-testid="schedule-create-submit"
          >
            {submitting ? t('submitting') : t('submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TargetTypeLabel({ kind }: { kind: ScheduleTargetType }): JSX.Element {
  const tTarget = useTranslations('schedules.target');
  return (
    <>{kind === ScheduleTargetType.SCREEN ? tTarget('screen') : tTarget('screenGroup')}</>
  );
}

function ContentTypeLabel({ kind }: { kind: ScheduleContentType }): JSX.Element {
  const tContent = useTranslations('schedules.contentType');
  return <>{tContent(contentTypeKey(kind))}</>;
}

interface FilterSelectProps<T extends string, O extends { value: T }> {
  label: string;
  testId: string;
  options: ReadonlyArray<O>;
  labelFor: (opt: O) => string;
  value: T;
  onChange: (v: T) => void;
}

/**
 * One labeled filter select. Inline in the desktop toolbar (label beside a
 * dense control); inside the toolbar's Filters sheet below `lg` (label above
 * a full-width control) — the same node renders in both places, so the
 * breakpoint styles carry the layout switch.
 */
function FilterSelect<T extends string, O extends { value: T }>({
  label,
  testId,
  options,
  labelFor,
  value,
  onChange,
}: FilterSelectProps<T, O>): JSX.Element {
  return (
    <label className="flex items-center gap-2 text-xs font-medium text-text-secondary max-lg:w-full max-lg:flex-col max-lg:items-stretch max-lg:gap-1.5 max-lg:text-sm">
      <span className="shrink-0">{label}</span>
      <Select
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        data-testid={testId}
        // Dense on desktop; the primitive's `max-lg:min-h-11` touch floor
        // survives the `h-8` override, and the sheet stretches it full-width.
        className="h-8 w-auto py-0 max-lg:w-full"
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {labelFor(opt)}
          </option>
        ))}
      </Select>
    </label>
  );
}
