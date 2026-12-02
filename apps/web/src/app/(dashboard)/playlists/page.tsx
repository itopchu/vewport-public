'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import { notify } from '@/lib/notify';
import {
  ArrowRight,
  ChevronRight,
  ListVideo,
  PartyPopper,
  Plus,
  Shapes,
  Trash2,
} from 'lucide-react';
import { useFormatRelativeTime } from '@/components/screens/useFormatRelativeTime';
import { PageHeader } from '@/components/shared/PageHeader';
import { Button } from '@/components/shared/button';
import { EmptyState, NoMatchState } from '@/components/shared/empty-state';
import { EmptyStateHelp } from '@/components/shared/EmptyStateHelp';
import { Input } from '@/components/shared/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Card } from '@/components/shared/card';
import { QueryError } from '@/components/shared/query-error';
import { CollectionToolbar } from '@/components/shared/CollectionToolbar';
import { SortableColumnHeader } from '@/components/shared/SortableColumnHeader';
import { PlaylistCard } from '@/components/playlists/PlaylistCard';
import { PlaylistsBulkActions } from '@/components/playlists/PlaylistsBulkActions';
import { SampleBadge } from '@/components/onboarding/SampleBadge';
import { MilestoneDialog } from '@/components/shared/MilestoneDialog';
import { useUIStore } from '@/stores/uiStore';
import { useViewMode } from '@/hooks/useViewMode';
import { useSectionSort } from '@/hooks/useSectionSort';
import { useUndoableAction } from '@/hooks/useUndoableAction';
import { insertItem, removeById } from '@/hooks/useOptimisticListMutation';
import { sortRows, type SortAccessors } from '@/lib/sort';
import {
  playlistsKeys,
  useCreatePlaylist,
  useDeletePlaylist,
  usePlaylistsList,
} from '@/hooks/usePlaylists';
import { useSeedWidgetShowcase } from '@/hooks/useOnboarding';
import { useAutoOpenFromQueryParam } from '@/hooks/useAutoOpenFromQueryParam';
import { useErrorMessage } from '@/hooks/useErrorMessage';
import { listScreens } from '@/lib/screens-api';
import { useAuthStore } from '@/stores/authStore';
import { usePlaylistsList as usePlaylistsFromStore } from '@/stores/playlistsStore';
import {
  useBulkSelection,
  useBulkSelectionIds,
  useBulkSelectionStore,
} from '@/stores/bulkSelectionStore';
import { cn } from '@/lib/utils';
import { OrgRole, type Playlist } from '@vewport/shared-types';

/** Column accessors for the Playlists list sort (Phase 5, ADR 192). The list
 *  is fully loaded client-side (`usePlaylistsList` walks every cursor page),
 *  so sorting the whole set is safe — no partial-window reordering as more
 *  pages arrive. */
const PLAYLIST_SORT_ACCESSORS: SortAccessors<Playlist> = {
  name: (p) => p.name,
  items: (p) => p.itemCount,
  length: (p) => p.totalDurationSeconds,
  updated: (p) => new Date(p.updatedAt),
};

/** Matches the `usePlaylistsList({ pageSize })` call below — the undo
 *  handler patches the exact same cache entry the list query reads. */
const PLAYLISTS_PAGE_SIZE = 100;

export default function PlaylistsPage(): JSX.Element {
  const router = useRouter();
  const tActions = useTranslations('playlists.actions');
  const tFields = useTranslations('playlists.fields');
  const tList = useTranslations('playlists.list');
  const tToolbar = useTranslations('playlists.toolbar');
  const tPage = useTranslations('playlists.page');
  const tDelete = useTranslations('playlists.delete');
  const tWidget = useTranslations('playlists.widgetShowcase');
  const tCommon = useTranslations('common');
  const fmtLength = useFormatLength();
  const queryClient = useQueryClient();
  const { run: runUndoableDelete } = useUndoableAction();
  // TanStack drives the fetch (org-keyed cache, background refetch,
  // loading/error). The hook also seeds `playlistsStore`, so the rendered
  // rows come from the store selector below — that keeps the out-of-cluster
  // `PlaylistsBulkActions` (which removes ids from the store) and the tour
  // context in lock-step with what this page shows, without their own fetch.
  const {
    isLoading,
    isError,
    error: queryError,
    refetch,
  } = usePlaylistsList({ pageSize: 100 });
  const playlists = usePlaylistsFromStore();
  const deleteMut = useDeletePlaylist();

  const [dialogOpen, setDialogOpen] = useState(false);
  // Peak-end milestone (Phase 5, ADR 192): the FIRST playlist a workspace
  // ever creates gets a one-time celebration instead of a plain redirect.
  // `pendingMilestonePlaylistId` holds the just-created playlist while the
  // dialog is up; the redirect that would normally fire immediately is
  // deferred to the dialog's CTA so the celebration isn't skipped past.
  const isMilestoneSeen = useUIStore((s) => s.isMilestoneSeen);
  const markMilestoneSeen = useUIStore((s) => s.markMilestoneSeen);
  const tMilestones = useTranslations('milestones.firstPlaylist');
  const [pendingMilestonePlaylistId, setPendingMilestonePlaylistId] =
    useState<string | null>(null);
  // The command palette's "New playlist" action lands here via `?new=1` and
  // opens the SAME create dialog the page's own "New playlist" button opens.
  useAutoOpenFromQueryParam('new', '/playlists', () => setDialogOpen(true));
  // SWR feel: once any cached rows exist (from a prior visit or a seed) we
  // render them and let TanStack refetch silently — only show the spinner
  // on the genuine cold load.
  const loading = isLoading && playlists.length === 0;
  const [search, setSearch] = useState('');
  const [hasScreens, setHasScreens] = useState<boolean | null>(null);
  // The page has always been a dense details list, so that stays the
  // default; Icons is the visual alternative. Sticky per section.
  const { viewMode, setViewMode } = useViewMode('playlists', 'details');
  const { sort, toggleSort } = useSectionSort('playlists');
  const selectedIds = useBulkSelectionIds('playlists');
  const setSelection = useBulkSelectionStore((s) => s.setSelection);

  // The all-widgets showcase is an OWNER-only seed (matches the endpoint role
  // gate + the SampleContentBanner's owner check), so only owners see the CTA.
  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const organizations = useAuthStore((s) => s.organizations);
  const isOwner =
    organizations.find((o) => o.id === activeOrgId)?.role === OrgRole.OWNER;
  const showcaseMut = useSeedWidgetShowcase();

  const handleWidgetShowcase = (): void => {
    showcaseMut.mutate(undefined, {
      onSuccess: (result) => {
        notify.success(tWidget('created', { count: result.seeded.designs }));
        router.push('/playlists/' + result.playlistId);
      },
      onError: () => {
        notify.error(tWidget('failed'));
      },
    });
  };

  // Probe: is at least one screen paired? Drives the flow CTA copy.
  useEffect(() => {
    let cancelled = false;
    listScreens()
      .then((rows) => {
        if (cancelled) return;
        setHasScreens(rows.length > 0);
      })
      .catch(() => {
        if (cancelled) return;
        setHasScreens(null);
      });
    return (): void => {
      cancelled = true;
    };
  }, []);

  const filtered = useMemo(() => {
    // toLocaleLowerCase with an explicit BCP-47 tag avoids the
    // Turkish dotless-i hazard that `toLowerCase` would introduce
    // for locale-sensitive case folding.
    const q = search.trim().toLocaleLowerCase('en-US');
    if (!q) return playlists;
    return playlists.filter((p) =>
      p.name.toLocaleLowerCase('en-US').includes(q),
    );
  }, [playlists, search]);

  // Sort applies over the FULL matching set (`usePlaylistsList` loads every
  // cursor page), so it's stable — no reordering as more rows load, because
  // there aren't any more to load.
  const sorted = useMemo(
    () => sortRows(filtered, sort, PLAYLIST_SORT_ACCESSORS),
    [filtered, sort],
  );
  const filtersActive = search.trim() !== '';
  const clearFilters = (): void => setSearch('');
  const allLoadedSelected =
    sorted.length > 0 && sorted.every((p) => selectedIds.includes(p.id));
  const toggleSelectAll = (checked: boolean): void => {
    setSelection('playlists', checked ? sorted.map((p) => p.id) : []);
  };

  // Phase 4 #3 (ADR 191): undo replaces the confirm dialog for this
  // reversible row delete. `apply`/`restore` patch the exact list-query
  // cache entry `usePlaylistsList({ pageSize })` below reads — the same
  // cache `useDeletePlaylist`'s own optimistic `onMutate` would patch, just
  // fired at click time instead of at commit time — which is what lets the
  // row disappear immediately while the real DELETE waits behind the undo
  // window. `commit` reuses that mutation as-is: by the time it fires the
  // row is already gone from the cache, so its own (now redundant) patch is
  // a no-op, and its onSuccess still bumps the workflow-stepper generation.
  // `listKey` is computed inside the handler (not at render time) so a
  // delete never fires against a stale org id captured on an earlier render.
  const handleDelete = (id: string): void => {
    const playlist = playlists.find((p) => p.id === id);
    if (!playlist) return;
    const listKey = playlistsKeys.list(activeOrgId, { pageSize: PLAYLISTS_PAGE_SIZE });
    runUndoableDelete({
      id,
      apply: () => {
        queryClient.setQueryData<Playlist[]>(listKey, (prev) => removeById(id, prev));
      },
      restore: () => {
        queryClient.setQueryData<Playlist[]>(listKey, (prev) => insertItem(playlist, prev));
      },
      commit: () => deleteMut.mutateAsync(id),
      message: tDelete('undoToast'),
      undoLabel: tCommon('undo'),
      errorMessage: tDelete('undoErrorMessage'),
      onCommitError: () => {
        // The delayed DELETE failed after the toast was already gone —
        // reconcile the row back in from server truth rather than a stale
        // client-side snapshot (the row may have changed server-side).
        void queryClient.invalidateQueries({ queryKey: playlistsKeys.all(activeOrgId) });
      },
    });
  };

  return (
    <div>
      <PageHeader
        title={tPage('title')}
        description={tPage('description')}
        // MOBILE.md §3b: one pinned primary action; the owner-only showcase
        // and the cross-sell link collapse into the overflow below `lg`.
        primaryAction={
          <Button
            onClick={() => setDialogOpen(true)}
            data-testid="playlist-new-button"
            className="inline-flex items-center gap-2"
          >
            <Plus className="h-4 w-4" aria-hidden />
            {tActions('new')}
          </Button>
        }
        secondaryActionsLabel={tCommon('moreActions')}
        secondaryActions={[
          ...(isOwner
            ? [
                {
                  key: 'widget-showcase',
                  label: showcaseMut.isPending
                    ? tWidget('creating')
                    : tActions('widgetShowcase'),
                  icon: <Shapes className="h-4 w-4 shrink-0" aria-hidden />,
                  onSelect: handleWidgetShowcase,
                  disabled: showcaseMut.isPending,
                  testId: 'playlists-widget-showcase',
                },
              ]
            : []),
          ...(hasScreens !== null
            ? [
                {
                  key: 'flow',
                  label: hasScreens
                    ? tActions('scheduleOnScreen')
                    : tActions('pairScreenFirst'),
                  icon: <ArrowRight className="h-4 w-4 shrink-0" aria-hidden />,
                  href: hasScreens ? '/schedules' : '/screens',
                  testId: 'playlists-flow-cta',
                },
              ]
            : []),
        ]}
      />

      {isError && (
        <QueryError
          testId="playlists-error"
          error={queryError}
          onRetry={() => void refetch()}
          className="mb-4"
        />
      )}

      {loading ? (
        <p className="text-sm text-text-tertiary">{tList('loading')}</p>
      ) : playlists.length === 0 ? (
        <PlaylistsEmpty onCreate={() => setDialogOpen(true)} />
      ) : (
        <Card className="overflow-hidden p-0">
          <CollectionToolbar
            search={search}
            onSearchChange={setSearch}
            searchPlaceholder={tToolbar('searchPlaceholder')}
            searchAriaLabel={tToolbar('searchAriaLabel')}
            searchTestId="playlist-search"
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            viewSection="playlists"
          />

          {/* Sticky bulk-action toolbar — renders only when ≥1 playlist
              is selected (route-keyed selection store). */}
          <PlaylistsBulkActions />

          {sorted.length === 0 ? (
            <NoMatchState
              message={tList('noMatch')}
              onClearFilters={filtersActive ? clearFilters : undefined}
              clearFiltersLabel={tCommon('clearFilters')}
              testId="playlist-no-match"
            />
          ) : viewMode === 'icons' ? (
            <div
              data-testid="playlist-grid"
              className="grid grid-cols-1 gap-3 p-3 sm:grid-cols-2 lg:grid-cols-3"
            >
              {sorted.map((p) => (
                <PlaylistCard
                  key={p.id}
                  playlist={p}
                  lengthLabel={fmtLength(p.totalDurationSeconds)}
                  onDelete={handleDelete}
                />
              ))}
            </div>
          ) : (
            <div data-testid="playlist-list">
              {/* Column header — hidden on mobile where the row collapses
                  to a stacked layout. Sortable (Phase 5, ADR 192): Name /
                  Items / Length / Updated cycle none → asc → desc → none;
                  "Default" is a compound transition summary, not a sortable
                  scalar. */}
              <div className="hidden border-b border-border bg-bg-tertiary/40 px-4 py-2 text-xs font-medium uppercase tracking-wide text-text-tertiary sm:flex sm:items-center sm:gap-3">
                <span className="flex w-5 shrink-0 items-center justify-center">
                  <input
                    type="checkbox"
                    data-testid="playlist-select-all"
                    aria-label={tCommon('selectAll')}
                    checked={allLoadedSelected}
                    onChange={(e) => toggleSelectAll(e.target.checked)}
                    className="h-4 w-4 cursor-pointer accent-[color:var(--accent-primary)]"
                  />
                </span>
                <SortableColumnHeader
                  className="flex-1"
                  label={tFields('name')}
                  column="name"
                  sort={sort}
                  onSort={toggleSort}
                  testId="playlist-sort-name"
                />
                <SortableColumnHeader
                  className="w-20 text-right"
                  label={tFields('items')}
                  column="items"
                  sort={sort}
                  onSort={toggleSort}
                  testId="playlist-sort-items"
                />
                <SortableColumnHeader
                  className="w-24 text-right"
                  label={tFields('length')}
                  column="length"
                  sort={sort}
                  onSort={toggleSort}
                  testId="playlist-sort-length"
                />
                <span className="w-40 text-right">{tFields('default')}</span>
                <SortableColumnHeader
                  className="w-28 text-right"
                  label={tFields('updated')}
                  column="updated"
                  sort={sort}
                  onSort={toggleSort}
                  testId="playlist-sort-updated"
                />
                <span className="w-8" aria-hidden />
              </div>
              <ul>
                {sorted.map((p) => (
                  <li key={p.id}>
                    <PlaylistRow
                      playlist={p}
                      lengthLabel={fmtLength(p.totalDurationSeconds)}
                      onDelete={handleDelete}
                    />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      )}

      {dialogOpen && (
        <CreatePlaylistDialog
          onClose={() => setDialogOpen(false)}
          onCreated={(playlist) => {
            setDialogOpen(false);
            if (!isMilestoneSeen('first-playlist-published')) {
              markMilestoneSeen('first-playlist-published');
              setPendingMilestonePlaylistId(playlist.id);
              return;
            }
            router.push('/playlists/' + playlist.id);
          }}
        />
      )}

      {pendingMilestonePlaylistId && (
        <MilestoneDialog
          icon={PartyPopper}
          title={tMilestones('title')}
          description={tMilestones('description')}
          ctaLabel={tMilestones('cta')}
          onCta={() => {
            const id = pendingMilestonePlaylistId;
            setPendingMilestonePlaylistId(null);
            router.push('/playlists/' + id);
          }}
          testId="milestone-first-playlist"
        />
      )}
    </div>
  );
}

interface PlaylistRowProps {
  playlist: Playlist;
  lengthLabel: string;
  onDelete: (id: string) => void;
}

/**
 * Locale-aware length formatter — replaces the prior raw `Xm Ys`
 * string concat so the unit abbreviation can be translated.
 */
function useFormatLength(): (totalSeconds: number) => string {
  const tLength = useTranslations('playlists.length');
  return (totalSeconds: number): string => {
    const m = Math.floor(totalSeconds / 60);
    const s = totalSeconds % 60;
    if (m > 0) return tLength('minutesSeconds', { m, s });
    return tLength('secondsOnly', { s });
  };
}

function PlaylistRow({
  playlist,
  lengthLabel,
  onDelete,
}: PlaylistRowProps): JSX.Element {
  const t = useTranslations('playlists');
  const tActions = useTranslations('playlists.actions');
  const tRow = useTranslations('playlists.row');
  const fmt = useFormatRelativeTime();
  const defaultMs = playlist.defaults.transition.durationMs;
  const defaultTransition = playlist.defaults.transition.type;

  const selectedIds = useBulkSelection('playlists');
  const toggleSelection = useBulkSelectionStore((s) => s.toggle);
  const selected = selectedIds.has(playlist.id);

  return (
    <div
      data-testid="playlist-card"
      className={cn(
        'group relative flex items-center gap-3 border-b border-border px-4 py-2.5 transition-colors last:border-b-0 hover:bg-bg-tertiary/40',
        selected && 'bg-accent-primary-muted/30',
      )}
    >
      {/* Bulk-select checkbox — stops the row <Link> from navigating. */}
      <label
        className={cn(
          'relative z-10 flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded transition-opacity max-lg:h-11 max-lg:w-11',
          selected
            ? 'opacity-100'
            : 'opacity-100 lg:opacity-0 lg:focus-within:opacity-100 lg:group-hover:opacity-100',
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <input
          type="checkbox"
          data-testid="playlist-row-checkbox"
          checked={selected}
          onChange={(e) =>
            toggleSelection('playlists', playlist.id, e.target.checked)
          }
          aria-label={tRow('selectAria', { name: playlist.name })}
          className="h-4 w-4 cursor-pointer accent-[color:var(--accent-primary)]"
        />
      </label>
      {/* Stretched link — the whole row opens the playlist editor.
          Sits behind the content but above it for hit-testing (it's
          positioned, content is static); the Delete action re-asserts
          itself with `relative z-10`. */}
      <Link
        href={'/playlists/' + playlist.id}
        className="absolute inset-0 z-0 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
        aria-label={tRow('openAriaLabel', { name: playlist.name })}
        data-testid={'playlist-card-link-' + playlist.id}
      />

      <div className="flex min-w-0 flex-1 items-center gap-3">
        <ListVideo className="h-4 w-4 shrink-0 text-accent-primary" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-semibold text-text-primary">
              {playlist.name}
            </span>
            {playlist.isSample && <SampleBadge hideIcon />}
          </div>
          {playlist.description ? (
            <div className="truncate text-xs text-text-tertiary">
              {playlist.description}
            </div>
          ) : null}
          {/* Mobile-only meta line — the desktop columns are hidden
              below sm so the row stays readable on a phone. */}
          <div className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-text-tertiary sm:hidden">
            <span>{t('itemsPlural', { count: playlist.itemCount })}</span>
            <span aria-hidden>·</span>
            <span>{lengthLabel}</span>
            <span aria-hidden>·</span>
            <span>{tRow('updatedShort', { time: fmt(playlist.updatedAt) })}</span>
          </div>
        </div>
      </div>

      {/* Desktop columns. */}
      <span className="hidden w-20 text-right text-sm tabular-nums text-text-secondary sm:block">
        {playlist.itemCount}
      </span>
      <span className="hidden w-24 text-right text-sm tabular-nums text-text-secondary sm:block">
        {lengthLabel}
      </span>
      <span className="hidden w-40 truncate text-right text-xs text-text-tertiary sm:block">
        {t('transitionSummary', { type: defaultTransition, ms: defaultMs })}
      </span>
      <span className="hidden w-28 text-right text-xs text-text-tertiary sm:block">
        {fmt(playlist.updatedAt)}
      </span>

      <div className="relative z-10 flex w-8 max-lg:w-auto shrink-0 items-center justify-end gap-1">
        <button
          type="button"
          onClick={() => onDelete(playlist.id)}
          // Hover-only reveal is unreachable on touch; show it below `lg` and
          // give it the 44px floor (MOBILE.md §3).
          className="rounded p-1 text-text-tertiary opacity-0 transition hover:bg-bg-tertiary hover:text-status-error focus-visible:opacity-100 group-hover:opacity-100 max-lg:inline-flex max-lg:h-11 max-lg:w-11 max-lg:shrink-0 max-lg:items-center max-lg:justify-center max-lg:opacity-100"
          title={tActions('delete')}
          data-testid={'playlist-delete-' + playlist.id}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
        <ChevronRight
          aria-hidden
          // Purely a hover affordance — there is no hover on touch, so it only
          // steals width from the delete target below `lg`.
          className="h-4 w-4 shrink-0 text-text-tertiary opacity-0 transition group-hover:opacity-100 max-lg:hidden"
        />
      </div>
    </div>
  );
}

function PlaylistsEmpty({ onCreate }: { onCreate: () => void }): JSX.Element {
  const tEmpty = useTranslations('playlists.empty');
  const tActions = useTranslations('playlists.actions');
  const tHelp = useTranslations('help');
  return (
    <EmptyState
      testId="playlist-empty"
      icon={ListVideo}
      title={tEmpty('title')}
      description={tEmpty('description')}
      primaryCta={{
        label: tActions('new'),
        icon: Plus,
        onClick: onCreate,
      }}
      secondaryCta={{
        label: tEmpty('secondaryCta'),
        href: '/designs',
      }}
      footer={
        <EmptyStateHelp
          testId="playlist-empty-help"
          prompt={tHelp('newHere')}
          learnMoreLabel={tHelp('learnMore')}
          learnMoreHref="/help#playlists"
          tourId="nav"
          tourLabel={tHelp('takeTour')}
        />
      }
    />
  );
}

function CreatePlaylistDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (playlist: Playlist) => void;
}): JSX.Element {
  const tActions = useTranslations('playlists.actions');
  const tCreate = useTranslations('playlists.create');
  const tCommon = useTranslations('common');
  const createMut = useCreatePlaylist();
  const getErrorMessage = useErrorMessage();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submitting = createMut.isPending;

  const submit = async (): Promise<void> => {
    if (!name.trim()) {
      setError(tCreate('nameRequired'));
      return;
    }
    setError(null);
    try {
      // The mutation upserts into the store + invalidates the cluster query;
      // the create dialog then navigates to the editor, which reads the store.
      const p = await createMut.mutateAsync({ name: name.trim() });
      onCreated(p);
    } catch (err: unknown) {
      setError(getErrorMessage(err));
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
        data-testid="playlist-create-dialog"
      >
        <DialogHeader>
          <DialogTitle>{tActions('new')}</DialogTitle>
          <DialogDescription>{tCreate('dialogDescription')}</DialogDescription>
        </DialogHeader>
        <label className="block text-sm font-medium text-text-secondary">
          {tCreate('nameLabel')}
          <Input
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void submit();
            }}
            placeholder={tCreate('namePlaceholder')}
            className="mt-1"
            data-testid="playlist-create-name"
          />
        </label>
        {error && (
          <p
            className="text-sm text-status-error"
            data-testid="playlist-create-error"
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
            data-testid="playlist-create-submit"
          >
            {submitting ? tCreate('submitBusy') : tCreate('submitIdle')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
