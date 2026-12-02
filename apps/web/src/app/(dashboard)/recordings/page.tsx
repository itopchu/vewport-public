'use client';

/**
 * Session 7.4 Track B — `/recordings` dashboard list page.
 *
 * Renders one row per server-side preview recording owned by the active
 * organization, keyed off the `/preview-recordings` REST surface from
 * Session 7.3 (Track A's typed wrappers in `@/lib/recordings-api`).
 *
 * Pagination is page-based (mirrors the API's `PaginationDto`) with a
 * page size of 20. State is component-local — URL state isn't required
 * for V1 per the Session 7.4 brief.
 *
 * Role gating: `OWNER` and `ADMIN` see the inline Delete button; `EDITOR`
 * and `VIEWER` see read-only rows. The button is hidden, not disabled, so
 * the column is empty for non-privileged roles instead of dangling.
 */

import { useMemo, useState } from 'react';
import {
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { formatDistanceToNow } from 'date-fns';
import { Loader2, MonitorPlay, Trash2, Video } from 'lucide-react';
import { notify } from '@/lib/notify';
import {
  OrgRole,
  type PreviewRecording,
  type PreviewRecordingSource,
  type PreviewRecordingStatus,
} from '@vewport/shared-types';
import { PageHeader } from '@/components/shared/PageHeader';
import { Button } from '@/components/shared/button';
import { Select } from '@/components/shared/select';
import { useConfirm } from '@/components/shared/confirm-dialog';
import { Card } from '@/components/shared/card';
import { QueryError } from '@/components/shared/query-error';
import { EmptyState as SharedEmptyState } from '@/components/shared/empty-state';
import { Thumbnail } from '@/components/shared/Thumbnail';
import { CollectionToolbar } from '@/components/shared/CollectionToolbar';
import { useViewMode } from '@/hooks/useViewMode';
import { useAuthStore } from '@/stores/authStore';
import {
  deleteRecording,
  getRecordingThumbnailUrl,
  listRecordings,
} from '@/lib/recordings-api';
import { cn, formatErrorMessage } from '@/lib/utils';
import { RecordingExpiry } from './recording-expiry';
import { RecordingDownloadButton } from './recording-download-button';
import { NewRecordingDialog } from './new-recording-dialog';

const THUMBNAIL_QUERY_KEY = 'recording-thumb';
const THUMBNAIL_STALE_TIME_MS = 60 * 60 * 1000; // 1h — matches the api's presigned TTL.

/**
 * Session 8.0 Track A — small per-row thumbnail. Fetches the presigned
 * JPEG URL from the api; renders `<img>` when present, the supplied
 * fallback (a generic `<Video />` icon) when null.
 *
 * The query is gated on `enabled` so we don't hit the api for rows that
 * aren't `'ready'` — pending/failed rows can never have a thumbnail and
 * the api would return `data: null` regardless.
 */
interface RecordingThumbnailProps {
  recordingId: string;
  enabled: boolean;
  alt: string;
  /**
   * `'row'` is the dense 2.5rem square used by the Details table.
   * `'card'` is the full-width 16:9 cover used by the Icons grid.
   * Both share the same React Query cache key, so switching view
   * modes never re-fetches the presigned URL.
   */
  variant?: 'row' | 'card';
}

function RecordingThumbnail({
  recordingId,
  enabled,
  alt,
  variant = 'row',
}: RecordingThumbnailProps): JSX.Element {
  const { data } = useQuery({
    queryKey: [THUMBNAIL_QUERY_KEY, recordingId],
    queryFn: () => getRecordingThumbnailUrl(recordingId),
    enabled,
    staleTime: THUMBNAIL_STALE_TIME_MS,
    gcTime: THUMBNAIL_STALE_TIME_MS,
  });

  return (
    <Thumbnail
      src={data?.url}
      alt={alt}
      fallbackIcon={Video}
      fallbackIconSize={variant === 'card' ? 28 : 16}
      className={
        variant === 'card'
          ? 'aspect-video w-full rounded-md'
          : 'h-10 w-10 shrink-0 rounded-md'
      }
      loading="lazy"
      imgTestId={'recording-thumb-' + recordingId}
    />
  );
}

const PAGE_SIZE = 20;

const RECORDINGS_QUERY_KEY = 'preview-recordings';

interface StatusPillProps {
  status: PreviewRecordingStatus;
}

function StatusPill({ status }: StatusPillProps): JSX.Element {
  const label =
    status === 'ready'
      ? 'Ready'
      : status === 'failed'
        ? 'Failed'
        : status === 'uploading'
          ? 'Uploading'
          : 'Pending';
  const tone =
    status === 'ready'
      ? 'bg-status-success/10 text-status-success ring-1 ring-inset ring-status-success/30'
      : status === 'failed'
        ? 'bg-status-error/10 text-status-error ring-1 ring-inset ring-status-error/30'
        : 'bg-status-warning/10 text-status-warning ring-1 ring-inset ring-status-warning/30';
  return (
    <span
      data-testid={'recording-status-' + status}
      className={cn(
        'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium',
        tone,
      )}
    >
      {label}
    </span>
  );
}

function formatDurationMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return '—';
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return (
    String(minutes).padStart(2, '0') + ':' + String(seconds).padStart(2, '0')
  );
}

function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

function formatRelative(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '—';
  return formatDistanceToNow(parsed, { addSuffix: true });
}

/** Truncate UUID to first 8 chars + ellipsis so the column stays narrow. */
function shortId(value: string): string {
  if (value.length <= 8) return value;
  return value.slice(0, 8) + '…';
}

/**
 * Screen-capture (SA-16 / ST-11) — the source filter's options. `'all'` is
 * the default (every row); the other two narrow to the new `source` field.
 */
type SourceFilter = 'all' | PreviewRecordingSource;

/**
 * Resolve a row's source, defaulting a missing / legacy value to
 * `'designer_preview'` — the migration backfills that on existing rows, but a
 * cached page from before the column shipped may still omit it.
 */
function resolveSource(
  recording: PreviewRecording,
): PreviewRecordingSource {
  return recording.source ?? 'designer_preview';
}

/**
 * Small pill naming what produced a recording — a server-side screen capture
 * vs. a designer self-record. Lets a mixed list be read at a glance once the
 * `/recordings` page has two real producers.
 */
function SourcePill({
  source,
}: {
  source: PreviewRecordingSource;
}): JSX.Element {
  const isScreen = source === 'screen_capture';
  return (
    <span
      data-testid={'recording-source-' + source}
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium',
        isScreen
          ? 'bg-accent-primary-muted/30 text-accent-primary'
          : 'bg-bg-tertiary text-text-secondary',
      )}
    >
      {isScreen ? (
        <MonitorPlay className="h-3 w-3" aria-hidden />
      ) : (
        <Video className="h-3 w-3" aria-hidden />
      )}
      {isScreen ? 'Screen capture' : 'Designer preview'}
    </span>
  );
}

export default function RecordingsPage(): JSX.Element {
  const tNew = useTranslations('recordings.newRecording');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [page, setPage] = useState<number>(1);
  // Client-side name filter over the loaded page. The list itself is
  // server-paginated; search just narrows what's already in memory so
  // typing stays instant (mirrors Designs / Screens).
  const [search, setSearch] = useState<string>('');
  // Screen-capture (SA-16 / ST-11) — narrow the list to one producer. The
  // page now has two real sources (server-side screen captures + designer
  // self-records), so the filter is what makes a mixed list legible.
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  // Recordings default to the dense Details table (the pre-existing
  // layout); Icons is the visual grid alternative. Sticky per section.
  const { viewMode, setViewMode } = useViewMode('recordings', 'details');
  const { confirm, confirmElement } = useConfirm();

  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const orgs = useAuthStore((s) => s.organizations);
  const currentRole = useMemo<OrgRole | null>(() => {
    if (!activeOrgId) return null;
    return orgs.find((o) => o.id === activeOrgId)?.role ?? null;
  }, [orgs, activeOrgId]);
  const canDelete =
    currentRole === OrgRole.OWNER || currentRole === OrgRole.ADMIN;

  const queryClient = useQueryClient();

  const { data, isLoading, isError, error, isFetching, refetch } = useQuery({
    queryKey: [RECORDINGS_QUERY_KEY, page],
    queryFn: () => listRecordings({ page, pageSize: PAGE_SIZE }),
    staleTime: 30_000,
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => deleteRecording(id),
    onSuccess: async () => {
      notify.success('Recording deleted');
      await queryClient.invalidateQueries({
        queryKey: [RECORDINGS_QUERY_KEY],
      });
    },
    onError: (err: unknown) => {
      notify.error('Failed to delete: ' + formatErrorMessage(err));
    },
  });

  const handleDelete = async (recording: PreviewRecording): Promise<void> => {
    if (deleteMut.isPending) return;
    const ok = await confirm({
      title: 'Delete recording',
      body: `Delete recording "${recording.name}"? This cannot be undone.`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    deleteMut.mutate(recording.id);
  };

  const rows = useMemo(() => data?.data ?? [], [data]);
  const visibleRows = useMemo<PreviewRecording[]>(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (sourceFilter !== 'all' && resolveSource(r) !== sourceFilter) {
        return false;
      }
      if (q && !r.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [rows, search, sourceFilter]);
  const filtersActive = search.trim().length > 0 || sourceFilter !== 'all';
  const totalPages = data?.meta.totalPages ?? 1;
  const total = data?.meta.total ?? 0;
  const hasPrev = page > 1;
  const hasNext = page < totalPages;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Recordings"
        description="Capture, review, and clean up live-preview recordings made from the designer."
        actions={
          <Button
            type="button"
            onClick={() => setPickerOpen(true)}
            data-testid="recordings-new-button"
          >
            <Video className="h-4 w-4" aria-hidden />
            {tNew('action')}
          </Button>
        }
      />

      <NewRecordingDialog open={pickerOpen} onOpenChange={setPickerOpen} />

      {isLoading ? (
        <div
          className="flex min-h-[12.5rem] items-center justify-center text-sm text-text-tertiary"
          data-testid="recordings-loading"
        >
          <Loader2 className="h-4 w-4 mr-2 animate-spin" />
          Loading recordings…
        </div>
      ) : isError ? (
        <QueryError testId="recordings-error" error={error} onRetry={() => void refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          onNewRecording={() => setPickerOpen(true)}
          newRecordingLabel={tNew('action')}
        />
      ) : (
        <Card className="overflow-hidden p-0">
          <CollectionToolbar
            search={search}
            onSearchChange={setSearch}
            searchPlaceholder="Search by name…"
            searchAriaLabel="Search recordings"
            searchTestId="recordings-search"
            filters={
              <Select
                className="h-9 w-auto min-w-[11rem]"
                value={sourceFilter}
                onChange={(e) =>
                  setSourceFilter(e.target.value as SourceFilter)
                }
                aria-label="Filter by source"
                data-testid="recordings-source-filter"
              >
                <option value="all">All sources</option>
                <option value="screen_capture">Screen captures</option>
                <option value="designer_preview">Designer previews</option>
              </Select>
            }
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            viewSection="recordings"
          />

          <div
            className="flex items-center justify-between border-b border-border px-4 py-2 text-xs text-text-secondary"
            data-testid="recordings-count-strip"
          >
            <span data-testid="recordings-count">
              {visibleRows.length === rows.length
                ? rows.length + ' ' + (rows.length === 1 ? 'recording' : 'recordings')
                : visibleRows.length + ' of ' + rows.length + ' recordings'}
            </span>
            {filtersActive && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setSourceFilter('all');
                }}
                className="font-medium text-accent-text transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
                data-testid="recordings-clear-filters"
              >
                Clear filters
              </button>
            )}
          </div>

          {visibleRows.length === 0 ? (
            <div className="p-10 text-center text-sm text-text-secondary">
              No recordings match your filters.
            </div>
          ) : (
            <>
            {/* Details is a POINTER view: its table carries 10 columns and has
                no card-stack alternative, so below `lg` the card grid stands in
                — the same resolution `/media` and `/screens` use (MOBILE.md §4).
                Both branches render; CSS picks one, so only one is ever in the
                accessibility tree and there is no hydration flash. */}
            <div
              className={cn(
                'grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4',
                viewMode !== 'icons' && 'lg:hidden',
              )}
              data-testid="recordings-grid"
            >
              {visibleRows.map((recording) => (
                <Card
                  key={recording.id}
                  className="flex flex-col gap-3 p-3"
                  data-testid={'recording-card-' + recording.id}
                >
                  <Link
                    href={'/recordings/' + recording.id}
                    aria-label={'Open recording ' + recording.name}
                    className="block overflow-hidden rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
                  >
                    <RecordingThumbnail
                      recordingId={recording.id}
                      enabled={recording.status === 'ready'}
                      alt={'Thumbnail for ' + recording.name}
                      variant="card"
                    />
                  </Link>

                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <div className="flex items-start justify-between gap-2">
                      <Link
                        href={'/recordings/' + recording.id}
                        // The card's primary target, so the 44px floor applies
                        // below `lg` (MOBILE.md §3). It measured 21px tall.
                        className="line-clamp-2 flex min-w-0 items-center break-words text-sm font-medium text-text-primary transition-colors hover:text-accent-primary max-lg:min-h-11"
                        data-testid={'recording-card-name-' + recording.id}
                      >
                        {recording.name}
                      </Link>
                      <StatusPill status={recording.status} />
                    </div>

                    <div className="flex">
                      <SourcePill source={resolveSource(recording)} />
                    </div>

                    <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-text-secondary">
                      <div className="col-span-2 flex justify-between gap-2">
                        <dt className="text-text-tertiary">Started</dt>
                        <dd
                          className="truncate text-right"
                          title={recording.startedAt}
                        >
                          {formatRelative(recording.startedAt)}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-text-tertiary">Duration</dt>
                        <dd>{formatDurationMs(recording.durationMs)}</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-text-tertiary">Size</dt>
                        <dd>{formatBytes(recording.sizeBytes)}</dd>
                      </div>
                      <div className="col-span-2 flex justify-between gap-2">
                        <dt className="text-text-tertiary">Designer</dt>
                        <dd
                          className="truncate text-right font-mono"
                          title={recording.designerUserId}
                        >
                          {shortId(recording.designerUserId)}
                        </dd>
                      </div>
                    </dl>

                    <div className="flex">
                      <RecordingExpiry
                        expiresAt={recording.expiresAt}
                        retentionDays={recording.retentionDays}
                        testId={'recording-card-expiry-' + recording.id}
                      />
                    </div>

                    {(recording.status === 'ready' || canDelete) && (
                      <div className="mt-auto flex items-center justify-end gap-1 border-t border-border pt-2">
                        {recording.status === 'ready' && (
                          <RecordingDownloadButton
                            recording={recording}
                            appearance="full"
                            // Both breakpoint branches are in the DOM at once
                            // (CSS picks one) and jsdom applies no media query,
                            // so the card branch takes distinct testids and the
                            // table keeps the original contract.
                            testId={'recording-card-download-' + recording.id}
                          />
                        )}
                        {canDelete && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            aria-label={'Delete recording ' + recording.name}
                            data-testid={'recording-card-delete-' + recording.id}
                            disabled={deleteMut.isPending}
                            onClick={() => handleDelete(recording)}
                          >
                            <Trash2 className="h-4 w-4" aria-hidden />
                            Delete
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                </Card>
              ))}
            </div>
            {viewMode !== 'icons' && (
            <div className="hidden overflow-x-auto lg:block">
              <table
                className="w-full border-collapse text-sm"
                data-testid="recordings-table"
              >
                <thead>
                  <tr className="border-b border-border bg-bg-tertiary text-left text-xs font-medium uppercase tracking-wide text-text-secondary">
                    <th
                      scope="col"
                      className="px-4 py-3"
                      aria-label="Thumbnail"
                    />

                    <th scope="col" className="px-4 py-3">
                      Name
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Status
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Source
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Designer
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Started
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Auto-deletes
                    </th>
                    <th scope="col" className="hidden px-4 py-3 md:table-cell">
                      Duration
                    </th>
                    <th scope="col" className="hidden px-4 py-3 md:table-cell">
                      Size
                    </th>
                    <th
                      scope="col"
                      className="px-4 py-3 text-right"
                      aria-label="Actions"
                    />

                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((recording) => (
                    <tr
                      key={recording.id}
                      className="border-b border-border last:border-0 hover:bg-bg-tertiary/50"
                      data-testid={'recording-row-' + recording.id}
                    >
                      <td className="px-4 py-3">
                        <RecordingThumbnail
                          recordingId={recording.id}
                          enabled={recording.status === 'ready'}
                          alt={'Thumbnail for ' + recording.name}
                        />
                      </td>
                      <td className="px-4 py-3">
                        <Link
                          href={'/recordings/' + recording.id}
                          className="block break-all line-clamp-2 font-medium text-text-primary transition-colors hover:text-accent-primary"
                          data-testid={'recording-name-' + recording.id}
                        >
                          {recording.name}
                        </Link>
                      </td>
                      <td className="px-4 py-3">
                        <StatusPill status={recording.status} />
                      </td>
                      <td className="px-4 py-3">
                        <SourcePill source={resolveSource(recording)} />
                      </td>
                      <td
                        className="px-4 py-3 font-mono text-xs text-text-secondary"
                        title={recording.designerUserId}
                      >
                        {shortId(recording.designerUserId)}
                      </td>
                      <td
                        className="px-4 py-3 text-text-secondary"
                        title={recording.startedAt}
                      >
                        {formatRelative(recording.startedAt)}
                      </td>
                      <td className="px-4 py-3">
                        <RecordingExpiry
                          expiresAt={recording.expiresAt}
                          retentionDays={recording.retentionDays}
                          testId={'recording-expiry-' + recording.id}
                        />
                      </td>
                      <td className="hidden px-4 py-3 text-text-secondary md:table-cell">
                        {formatDurationMs(recording.durationMs)}
                      </td>
                      <td className="hidden px-4 py-3 text-text-secondary md:table-cell">
                        {formatBytes(recording.sizeBytes)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="flex items-center justify-end gap-1">
                          {recording.status === 'ready' && (
                            <RecordingDownloadButton recording={recording} />
                          )}
                          {canDelete && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-label={'Delete recording ' + recording.name}
                              data-testid={'recording-delete-' + recording.id}
                              disabled={deleteMut.isPending}
                              onClick={() => handleDelete(recording)}
                            >
                              <Trash2 className="h-4 w-4" aria-hidden />
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            )}
            </>
          )}

          <div
            className="flex items-center justify-between border-t border-border px-4 py-3 text-sm text-text-secondary"
            data-testid="recordings-pagination"
          >
            <span>
              {total === 0
                ? 'No results'
                : 'Page ' + page + ' of ' + totalPages + ' · ' + total + ' total'}
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={!hasPrev || isFetching}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                data-testid="recordings-pagination-prev"
              >
                Previous
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={!hasNext || isFetching}
                onClick={() => setPage((p) => p + 1)}
                data-testid="recordings-pagination-next"
              >
                Next
              </Button>
            </div>
          </div>
        </Card>
      )}
      {confirmElement}
    </div>
  );
}

function EmptyState({
  onNewRecording,
  newRecordingLabel,
}: {
  onNewRecording: () => void;
  newRecordingLabel: string;
}): JSX.Element {
  return (
    <SharedEmptyState
      testId="recordings-empty"
      icon={Video}
      title="No recordings yet"
      description="Record what a deployed screen is showing from its page, or capture a live preview from the designer — either lands here."
      primaryCta={{
        label: newRecordingLabel,
        onClick: onNewRecording,
        icon: MonitorPlay,
        testId: 'recordings-empty-record-screen',
      }}
      secondaryCta={{
        label: 'Open a design to record',
        href: '/designs',
      }}
    />
  );
}
