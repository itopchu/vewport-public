'use client';

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import type {
  AdminGrowthFunnel,
  GrowthFreeVsPaidByChannel,
  GrowthSignupsByChannel,
} from '@vewport/shared-types';
import { getGrowthFunnel } from '@/lib/admin-growth-api';
import { adminKeys } from '@/hooks/useAdmin';
import { useDateFormatter } from '@/hooks/useDateFormatter';
import { QueryError } from '@/components/shared/query-error';

/**
 * Read-only platform Growth tab for the owner admin console.
 *
 * Surfaces the cross-org acquisition → activation funnel from
 * `GET /admin/growth/funnel`: the weekly-active-fleets north-star, the
 * activation-milestone rate, signups by first-touch channel, and a
 * free-vs-paid split per channel. Every endpoint behind this tab is gated by
 * the API's `SystemRoleGuard` (SUPER_ADMIN). Internal tool — copy is English
 * and intentionally not run through the dashboard i18n catalog.
 *
 * Data flows through a single `useQuery`; the snapshot is cheap to recompute
 * server-side, so it is refetched on focus with a short stale window.
 */
export function GrowthTab(): JSX.Element {
  const { formatDateTime } = useDateFormatter();

  const { data, isLoading, isFetching, isError, error, refetch } = useQuery<
    AdminGrowthFunnel,
    Error
  >({
    queryKey: [...adminKeys.all, 'growth-funnel'] as const,
    queryFn: getGrowthFunnel,
    staleTime: 30_000,
  });

  const showLoading = isLoading || (isFetching && data === undefined);

  if (showLoading) {
    return (
      <div
        className="flex items-center justify-center gap-2 rounded-lg border border-border bg-bg-secondary px-3 py-12 text-sm text-text-secondary"
        data-testid="admin-growth-loading"
      >
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        Loading growth metrics…
      </div>
    );
  }

  if (isError) {
    return (
      <QueryError
        testId="admin-growth-error"
        message="Couldn't load growth metrics."
        error={error}
        onRetry={refetch}
      />
    );
  }

  if (data === undefined) {
    return (
      <div
        className="rounded-lg border border-border bg-bg-secondary px-3 py-12 text-center text-sm text-text-secondary"
        data-testid="admin-growth-empty"
      >
        No growth data available yet.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6" data-testid="admin-growth">
      <section
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
        aria-label="Headline growth metrics"
      >
        <StatCard
          label="Weekly active fleets"
          value={data.weeklyActiveFleets.toLocaleString()}
          hint="Distinct workspaces that played content in the last 7 days (north-star)."
          testId="admin-growth-stat-waf"
        />
        <StatCard
          label="Activation rate"
          value={`${data.activation.activationRate}%`}
          hint={`${data.activation.activatedOrgs.toLocaleString()} of ${data.activation.totalOrgs.toLocaleString()} workspaces reached first real play.`}
          testId="admin-growth-stat-activation"
        />
        <StatCard
          label="Total workspaces"
          value={data.activation.totalOrgs.toLocaleString()}
          hint="Every organization on the platform."
          testId="admin-growth-stat-total"
        />
      </section>

      <SignupsByChannelTable rows={data.signupsByChannel} />
      <FreeVsPaidTable rows={data.freeVsPaidByChannel} />

      <p className="text-xs text-text-tertiary" data-testid="admin-growth-generated-at">
        Snapshot generated {formatDateTime(data.generatedAt)}.
      </p>
    </div>
  );
}

interface StatCardProps {
  label: string;
  value: string;
  hint: string;
  testId: string;
}

/** One headline metric tile. */
function StatCard({ label, value, hint, testId }: StatCardProps): JSX.Element {
  return (
    <div
      className="flex flex-col gap-1 rounded-xl border border-border bg-bg-secondary p-6"
      data-testid={testId}
    >
      <span className="text-sm font-medium text-text-secondary">{label}</span>
      <span className="text-2xl font-bold text-text-primary">{value}</span>
      <span className="text-xs text-text-tertiary">{hint}</span>
    </div>
  );
}

interface SignupsByChannelTableProps {
  rows: readonly GrowthSignupsByChannel[];
}

/** Signups grouped by first-touch acquisition channel, busiest first. */
function SignupsByChannelTable({
  rows,
}: SignupsByChannelTableProps): JSX.Element {
  const total = useMemo(
    () => rows.reduce((sum, r) => sum + r.count, 0),
    [rows],
  );

  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-lg font-semibold text-text-primary">
        Signups by channel
      </h3>
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full min-w-[28rem] border-collapse text-sm">
          <caption className="sr-only">
            Workspace signups grouped by first-touch acquisition channel.
          </caption>
          <thead className="bg-bg-tertiary text-left text-xs uppercase tracking-wide text-text-secondary">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">
                Channel
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                Signups
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                Share
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td
                  colSpan={3}
                  className="px-3 py-8 text-center text-text-secondary"
                  data-testid="admin-growth-signups-empty"
                >
                  No signups recorded yet.
                </td>
              </tr>
            ) : (
              rows.map((row) => {
                const share = total === 0 ? 0 : Math.round((row.count / total) * 100);
                return (
                  <tr
                    key={row.source}
                    className="border-t border-border hover:bg-bg-tertiary"
                    data-testid={`admin-growth-signups-row-${row.source}`}
                  >
                    <td className="px-3 py-2 font-medium text-text-primary">
                      {row.source}
                    </td>
                    <td className="px-3 py-2 text-right text-text-secondary">
                      {row.count.toLocaleString()}
                    </td>
                    <td className="px-3 py-2 text-right text-text-tertiary">
                      {share}%
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

interface FreeVsPaidTableProps {
  rows: readonly GrowthFreeVsPaidByChannel[];
}

/** Free-vs-paid workspace split per acquisition channel, busiest first. */
function FreeVsPaidTable({ rows }: FreeVsPaidTableProps): JSX.Element {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-lg font-semibold text-text-primary">
        Free vs paid by channel
      </h3>
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full min-w-[32rem] border-collapse text-sm">
          <caption className="sr-only">
            Free versus paid workspace counts grouped by acquisition channel.
          </caption>
          <thead className="bg-bg-tertiary text-left text-xs uppercase tracking-wide text-text-secondary">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">
                Channel
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                Free
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                Paid
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                Total
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td
                  colSpan={4}
                  className="px-3 py-8 text-center text-text-secondary"
                  data-testid="admin-growth-plan-empty"
                >
                  No workspaces recorded yet.
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr
                  key={row.source}
                  className="border-t border-border hover:bg-bg-tertiary"
                  data-testid={`admin-growth-plan-row-${row.source}`}
                >
                  <td className="px-3 py-2 font-medium text-text-primary">
                    {row.source}
                  </td>
                  <td className="px-3 py-2 text-right text-text-secondary">
                    {row.free.toLocaleString()}
                  </td>
                  <td className="px-3 py-2 text-right text-text-secondary">
                    {row.paid.toLocaleString()}
                  </td>
                  <td className="px-3 py-2 text-right font-medium text-text-primary">
                    {row.total.toLocaleString()}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
