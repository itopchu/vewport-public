'use client';

import { useEffect, useMemo, useState } from 'react';
import { History } from 'lucide-react';
import type { NowPlayingSource } from '@vewport/shared-types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Badge } from '@/components/shared/badge';
import {
  DataCard,
  DataCardStack,
  DataTableScroller,
} from '@/components/shared/DataCardStack';
import { EmptyState } from '@/components/shared/empty-state';
import { Input } from '@/components/shared/input';
import {
  ViewerError,
  ViewerLoading,
  ViewerTableSkeleton,
} from './viewers/AdminViewerShared';
import {
  useAdminScreenCurrentContent,
  useAdminScreenProofOfPlay,
} from '@/hooks/useAdmin';
import { useDateFormatter } from '@/hooks/useDateFormatter';
import { formatErrorMessage } from '@/lib/utils';

/** Events requested per proof-of-play window (server caps at 100). */
const PROOF_OF_PLAY_PAGE_SIZE = 25;

/**
 * English labels for the resolver arm that won. The platform console is an
 * English-only staff surface (see `viewers/AdminViewerShared.tsx`'s module
 * docblock), so these live beside the component, not in the 10-locale catalog.
 */
const SOURCE_LABEL: Record<NowPlayingSource, string> = {
  'emergency-override': 'Emergency override',
  schedule: 'Schedule',
  playlist: 'Playlist',
  design: 'Design',
  livestream: 'Livestream',
  videowall: 'Video wall',
  sleep: 'Sleep',
  none: 'Nothing',
};

/** Proof-of-play column headers, reused as card field labels. */
const POP_COL = {
  time: 'Time',
  design: 'Design',
  duration: 'Duration',
  ended: 'Ended',
} as const;

/** Format a Date as the `yyyy-MM-dd` value an `<input type="date">` wants. */
function toDateInputValue(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Local-midnight ISO instant for a `yyyy-MM-dd` input value, or undefined. */
function dateInputToIso(value: string, addDays = 0): string | undefined {
  if (value === '') return undefined;
  const d = new Date(`${value}T00:00:00`);
  if (Number.isNaN(d.getTime())) return undefined;
  if (addDays !== 0) d.setDate(d.getDate() + addDays);
  return d.toISOString();
}

export interface ScreenInspectorPanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  screenId: string;
  /** Fallback label while the snapshot loads. */
  screenName: string;
}

/**
 * SUPER_ADMIN screen inspector — opened from a row in the admin Screens
 * tab. Shows the screen's org + moderation state, the server-resolved
 * "now playing" stack (which content arm won), and the most recent
 * proof-of-play events inside an adjustable date window.
 *
 * English-only, like the rest of `components/admin/`: this is a staff tool,
 * and the locale here follows the operator's dashboard cookie, so a localized
 * inspector rendered mixed-locale next to its English sibling surfaces.
 */
export function ScreenInspectorPanel({
  open,
  onOpenChange,
  screenId,
  screenName,
}: ScreenInspectorPanelProps): JSX.Element {
  const { formatDateTime } = useDateFormatter();

  // Default window: last 24 h. Stored as date-input strings; converted
  // to ISO instants for the API (from inclusive, to exclusive → +1 day).
  const [fromInput, setFromInput] = useState<string>('');
  const [toInput, setToInput] = useState<string>('');

  useEffect(() => {
    if (open) {
      const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
      setFromInput(toDateInputValue(yesterday));
      setToInput('');
    }
  }, [open, screenId]);

  const popParams = useMemo(
    () => ({
      from: dateInputToIso(fromInput),
      to: dateInputToIso(toInput, 1),
      pageSize: PROOF_OF_PLAY_PAGE_SIZE,
    }),
    [fromInput, toInput],
  );

  const contentQuery = useAdminScreenCurrentContent(screenId, open);
  const popQuery = useAdminScreenProofOfPlay(screenId, popParams, open);

  const snapshot = contentQuery.data;
  const sourceKey: NowPlayingSource | undefined = snapshot?.nowPlaying.source;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* `sheet` docks this to the bottom of a phone viewport (MOBILE.md §6).
          `sm:max-w-2xl` (not `max-w-2xl`) because the sheet surface already
          sets `sm:max-w-lg`, which would otherwise win at pointer widths. */}
      <DialogContent
        variant="sheet"
        className="sm:max-w-2xl"
        data-testid="screen-inspector"
      >
        <DialogHeader>
          <DialogTitle>
            Inspect: {snapshot?.screen.name ?? screenName}
          </DialogTitle>
          <DialogDescription>
            What this screen is showing right now, as resolved by the server.
          </DialogDescription>
        </DialogHeader>

        {contentQuery.isLoading ? (
          <ViewerLoading
            preview={false}
            fieldCount={4}
            testId="screen-inspector-loading"
          />
        ) : contentQuery.isError ? (
          <ViewerError
            message={formatErrorMessage(contentQuery.error)}
            onRetry={() => void contentQuery.refetch()}
            testId="screen-inspector-error"
          />
        ) : snapshot ? (
          <div className="flex flex-col gap-4">
            {/* Identity + state */}
            <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
              <div className="flex flex-col gap-0.5">
                <dt className="text-xs uppercase tracking-wide text-text-tertiary">
                  Organization
                </dt>
                <dd className="text-text-primary" title={snapshot.screen.organizationId}>
                  {snapshot.screen.organizationName}
                </dd>
              </div>
              <div className="flex flex-col gap-0.5">
                <dt className="text-xs uppercase tracking-wide text-text-tertiary">
                  State
                </dt>
                <dd className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={snapshot.screen.enabled ? 'success' : 'neutral'} size="xs">
                    {snapshot.screen.enabled ? 'Enabled' : 'Disabled by operator'}
                  </Badge>
                  {snapshot.screen.moderationDisabledAt !== null && (
                    <Badge
                      tone="error"
                      size="xs"
                      title={snapshot.screen.moderationDisabledReason ?? undefined}
                      data-testid="screen-inspector-moderation-badge"
                    >
                      Disabled
                    </Badge>
                  )}
                  {snapshot.screen.orgSuspendedAt !== null && (
                    <Badge tone="error" size="xs">
                      Suspended
                    </Badge>
                  )}
                </dd>
              </div>
              {snapshot.screen.moderationDisabledReason !== null && (
                <div className="flex flex-col gap-0.5 sm:col-span-2">
                  <dt className="text-xs uppercase tracking-wide text-text-tertiary">
                    Moderation reason
                  </dt>
                  <dd className="text-text-secondary">
                    {snapshot.screen.moderationDisabledReason}
                  </dd>
                </div>
              )}
            </dl>

            {/* Now playing */}
            <section className="rounded-lg border border-border bg-bg-tertiary/40 p-3">
              <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-text-tertiary">
                Now playing
              </h3>
              <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
                <div className="flex flex-col gap-0.5">
                  <dt className="text-xs text-text-tertiary">Source</dt>
                  <dd
                    className="font-medium text-text-primary"
                    data-testid="screen-inspector-source"
                  >
                    {sourceKey !== undefined ? SOURCE_LABEL[sourceKey] : '—'}
                  </dd>
                </div>
                {snapshot.nowPlaying.playlistName !== null && (
                  <div className="flex flex-col gap-0.5">
                    <dt className="text-xs text-text-tertiary">Playlist</dt>
                    <dd className="text-text-primary">
                      {snapshot.nowPlaying.playlistName}
                    </dd>
                  </div>
                )}
                {snapshot.nowPlaying.currentCompositionName !== null && (
                  <div className="flex flex-col gap-0.5">
                    <dt className="text-xs text-text-tertiary">Composition</dt>
                    <dd className="text-text-primary">
                      {snapshot.nowPlaying.currentCompositionName}
                    </dd>
                  </div>
                )}
                {snapshot.nowPlaying.activeScheduleName !== null && (
                  <div className="flex flex-col gap-0.5">
                    <dt className="text-xs text-text-tertiary">Active schedule</dt>
                    <dd className="text-text-primary">
                      {snapshot.nowPlaying.activeScheduleName}
                    </dd>
                  </div>
                )}
                {snapshot.nowPlaying.emergencyOverrideUrl !== null && (
                  <div className="flex min-w-0 flex-col gap-0.5 sm:col-span-2">
                    <dt className="text-xs text-text-tertiary">Override URL</dt>
                    <dd className="truncate font-mono text-xs text-text-secondary">
                      {snapshot.nowPlaying.emergencyOverrideUrl}
                    </dd>
                  </div>
                )}
              </dl>
            </section>
          </div>
        ) : null}

        {/* Proof-of-play */}
        <section className="flex flex-col gap-2">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
            <h3 className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
              Recent plays
            </h3>
            <div className="flex items-end gap-2">
              <label className="flex flex-col gap-1 text-xs text-text-secondary">
                From
                <Input
                  type="date"
                  value={fromInput}
                  onChange={(e) => setFromInput(e.target.value)}
                  className="h-8 w-36 text-xs"
                  data-testid="screen-inspector-from"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-text-secondary">
                To
                <Input
                  type="date"
                  value={toInput}
                  onChange={(e) => setToInput(e.target.value)}
                  className="h-8 w-36 text-xs"
                  data-testid="screen-inspector-to"
                />
              </label>
            </div>
          </div>

          {popQuery.isLoading ? (
            <ViewerTableSkeleton testId="screen-inspector-pop-loading" />
          ) : popQuery.isError ? (
            <ViewerError
              message={formatErrorMessage(popQuery.error)}
              onRetry={() => void popQuery.refetch()}
              testId="screen-inspector-pop-error"
            />
          ) : (popQuery.data?.items.length ?? 0) === 0 ? (
            <EmptyState
              icon={History}
              title="No plays in this window"
              description="Nothing was recorded between these dates. Widen the range, or check whether the screen has been online."
              testId="screen-inspector-pop-empty"
            />
          ) : (
            <>
              {/* This table lives inside a dialog that is the full phone width
                  minus 1.5rem — `overflow-x-auto` alone left the last columns
                  permanently outside the viewport (DataCardStack's docblock).
                  Touch gets cards, pointer gets the table. */}
              <DataCardStack data-testid="screen-inspector-pop-cards">
                {popQuery.data?.items.map((event) => (
                  <DataCard
                    key={event.id}
                    data-testid={`screen-inspector-pop-card-${event.id}`}
                    title={formatDateTime(event.startedAt)}
                    fields={[
                      {
                        label: POP_COL.design,
                        value:
                          event.designId !== null ? (
                            <span
                              className="font-mono text-xs"
                              title={event.designId}
                            >
                              {event.designId.slice(0, 8)}…
                            </span>
                          ) : (
                            '—'
                          ),
                      },
                      {
                        label: POP_COL.duration,
                        value: `${event.durationSeconds}s`,
                      },
                      { label: POP_COL.ended, value: event.endedReason },
                    ]}
                  />
                ))}
              </DataCardStack>
              <DataTableScroller className="rounded-lg border border-border">
                <table className="w-full min-w-[28rem] border-collapse text-sm">
                  <thead className="bg-bg-tertiary text-left text-xs uppercase tracking-wide text-text-secondary">
                    <tr>
                      <th scope="col" className="px-3 py-2 font-medium">
                        {POP_COL.time}
                      </th>
                      <th scope="col" className="px-3 py-2 font-medium">
                        {POP_COL.design}
                      </th>
                      <th scope="col" className="px-3 py-2 font-medium">
                        {POP_COL.duration}
                      </th>
                      <th scope="col" className="px-3 py-2 font-medium">
                        {POP_COL.ended}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {popQuery.data?.items.map((event) => (
                      <tr
                        key={event.id}
                        className="border-t border-border align-middle"
                        data-testid={`screen-inspector-pop-row-${event.id}`}
                      >
                        <td className="whitespace-nowrap px-3 py-1.5 text-text-secondary">
                          {formatDateTime(event.startedAt)}
                        </td>
                        <td className="px-3 py-1.5">
                          {event.designId !== null ? (
                            <span
                              className="font-mono text-xs text-text-secondary"
                              title={event.designId}
                            >
                              {event.designId.slice(0, 8)}…
                            </span>
                          ) : (
                            <span className="text-text-tertiary">—</span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-1.5 text-text-secondary">
                          {event.durationSeconds}s
                        </td>
                        <td className="px-3 py-1.5 text-xs text-text-tertiary">
                          {event.endedReason}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableScroller>
            </>
          )}
        </section>
      </DialogContent>
    </Dialog>
  );
}
