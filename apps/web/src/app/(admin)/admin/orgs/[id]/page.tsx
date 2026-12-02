'use client';

import { useParams } from 'next/navigation';
import Link from 'next/link';
import * as Tabs from '@radix-ui/react-tabs';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { useAdminOrgSummary, useSetOrgFreePeriod } from '@/hooks/useAdmin';
import type { AdminOrgContentCounts } from '@/lib/admin-api';
import { useDateFormatter } from '@/hooks/useDateFormatter';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/shared/badge';
import { Card } from '@/components/shared/card';
import { QueryError } from '@/components/shared/query-error';
import { FreePeriodRow } from '@/components/admin/FreePeriodRow';
import {
  CompositionsTab,
  DesignsTab,
  MediaTab,
  PlaylistsTab,
  RecordingsTab,
  ScreensTab,
  VideoWallsTab,
} from '../../tabs/ContentTabs';

/**
 * Per-account drill-down — every content type for ONE org, behind the admin
 * identity. The header is the org summary card (name / slug / plan / suspended
 * state / created) plus a per-content-type counts row from
 * `GET /admin/orgs/:id/summary`. Below it, a tabbed view of all seven content
 * types, each reusing the shared {@link ContentTabs} listings HARD-FILTERED to
 * this org (`orgId`), so every row opens the same read-only viewer.
 *
 * Read-only: the listings keep their moderation actions (suspend / take down)
 * but there is no content editing here.
 */
export default function AdminOrgDrilldownPage(): JSX.Element {
  const routeParams = useParams<{ id: string }>();
  const id = routeParams?.id ?? '';
  const { formatDate } = useDateFormatter();

  const summaryQuery = useAdminOrgSummary(id);
  const setFreePeriod = useSetOrgFreePeriod();

  return (
    <div className="flex flex-col gap-6">
      <Link
        href="/admin"
        className="inline-flex items-center gap-2 text-sm text-text-secondary transition-colors hover:text-text-primary"
        data-testid="admin-org-back"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden />
        Back to console
      </Link>

      {summaryQuery.isLoading ? (
        <div
          className="flex items-center justify-center gap-2 py-10 text-sm text-text-secondary"
          data-testid="admin-org-summary-loading"
        >
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          Loading account…
        </div>
      ) : summaryQuery.isError ? (
        <QueryError
          testId="admin-org-summary-error"
          message="Couldn't load this account."
          error={summaryQuery.error}
          onRetry={summaryQuery.refetch}
        />
      ) : !summaryQuery.data ? (
        <Card data-testid="admin-org-summary-error">
          <p className="text-sm text-status-error">Account not found.</p>
        </Card>
      ) : (
        (() => {
          const { org, counts } = summaryQuery.data;
          const suspended = org.suspendedAt !== null;
          return (
            <>
              <Card className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center gap-3">
                  <h1
                    className="font-display text-2xl font-bold text-text-primary"
                    data-testid="admin-org-name"
                  >
                    {org.name}
                  </h1>
                  <Badge tone="neutral" size="xs">
                    {org.plan}
                  </Badge>
                  {suspended ? (
                    <Badge
                      tone="error"
                      size="xs"
                      title={org.suspendedReason ?? undefined}
                      data-testid="admin-org-suspended"
                    >
                      Suspended
                    </Badge>
                  ) : (
                    <Badge tone="success" size="xs">
                      Active
                    </Badge>
                  )}
                </div>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
                  <Meta label="Slug" value={org.slug} />
                  <Meta label="Plan" value={org.plan} />
                  <Meta label="Created" value={formatDate(org.createdAt)} />
                  <Meta
                    label="Org ID"
                    value={<span className="font-mono text-xs">{org.id}</span>}
                  />
                </dl>
                <FreePeriodRow
                  org={org}
                  onSetFreePeriod={async (freeExpiresAt) => {
                    await setFreePeriod.mutateAsync({ id: org.id, freeExpiresAt });
                  }}
                />
                <CountsRow counts={counts} />
              </Card>

              <Tabs.Root defaultValue="media" className="w-full">
                <Tabs.List
                  className="mb-6 inline-flex flex-wrap gap-1 rounded-md border border-border bg-bg-tertiary p-1"
                  aria-label="Account content"
                >
                  <DrillTab value="media" label="Media" count={counts.media} />
                  <DrillTab value="designs" label="Designs" count={counts.designs} />
                  <DrillTab
                    value="compositions"
                    label="Compositions"
                    count={counts.compositions}
                  />
                  <DrillTab
                    value="layouts"
                    label="Video walls"
                    count={counts.videoWalls}
                  />
                  <DrillTab
                    value="playlists"
                    label="Playlists"
                    count={counts.playlists}
                  />
                  <DrillTab value="screens" label="Screens" count={counts.screens} />
                  <DrillTab
                    value="recordings"
                    label="Recordings"
                    count={counts.recordings}
                  />
                </Tabs.List>

                <Tabs.Content value="media">
                  <MediaTab orgId={org.id} />
                </Tabs.Content>
                <Tabs.Content value="designs">
                  <DesignsTab orgId={org.id} />
                </Tabs.Content>
                <Tabs.Content value="compositions">
                  <CompositionsTab orgId={org.id} />
                </Tabs.Content>
                <Tabs.Content value="layouts">
                  <VideoWallsTab orgId={org.id} />
                </Tabs.Content>
                <Tabs.Content value="playlists">
                  <PlaylistsTab orgId={org.id} />
                </Tabs.Content>
                <Tabs.Content value="screens">
                  <ScreensTab orgId={org.id} />
                </Tabs.Content>
                <Tabs.Content value="recordings">
                  <RecordingsTab orgId={org.id} />
                </Tabs.Content>
              </Tabs.Root>
            </>
          );
        })()
      )}
    </div>
  );
}

function Meta({
  label,
  value,
}: {
  label: string;
  value: React.ReactNode;
}): JSX.Element {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs uppercase tracking-wide text-text-tertiary">
        {label}
      </dt>
      <dd className="truncate text-text-primary">{value}</dd>
    </div>
  );
}

function CountsRow({ counts }: { counts: AdminOrgContentCounts }): JSX.Element {
  const items: Array<{ label: string; value: number }> = [
    { label: 'Media', value: counts.media },
    { label: 'Designs', value: counts.designs },
    { label: 'Compositions', value: counts.compositions },
    { label: 'Video walls', value: counts.videoWalls },
    { label: 'Playlists', value: counts.playlists },
    { label: 'Screens', value: counts.screens },
    { label: 'Recordings', value: counts.recordings },
  ];
  return (
    <div
      className="grid grid-cols-3 gap-2 sm:grid-cols-7"
      data-testid="admin-org-counts"
    >
      {items.map((it) => (
        <div
          key={it.label}
          className="flex flex-col items-center rounded-md border border-border bg-bg-tertiary px-2 py-2 text-center"
        >
          <span className="font-display text-lg font-semibold text-text-primary tabular-nums">
            {it.value}
          </span>
          <span className="text-2xs uppercase tracking-wide text-text-tertiary">
            {it.label}
          </span>
        </div>
      ))}
    </div>
  );
}

function DrillTab({
  value,
  label,
  count,
}: {
  value: string;
  label: string;
  count: number;
}): JSX.Element {
  return (
    <Tabs.Trigger
      value={value}
      data-testid={`admin-org-tab-${value}`}
      className={cn(
        'rounded-sm px-3 py-1.5 text-sm font-medium text-text-secondary transition-colors',
        'hover:text-text-primary',
        'data-[state=active]:bg-bg-secondary data-[state=active]:text-text-primary data-[state=active]:shadow-sm',
      )}
    >
      {label}
      <span className="ml-1.5 text-xs text-text-tertiary tabular-nums">
        {count}
      </span>
    </Tabs.Trigger>
  );
}
