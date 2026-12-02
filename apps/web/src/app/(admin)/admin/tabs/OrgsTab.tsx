'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowDownToLine,
  ExternalLink,
  Loader2,
  Search,
  ShieldCheck,
  ShieldOff,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useAdminOrgs, useDowngradeOrg, useModerationAction } from '@/hooks/useAdmin';
import { type AdminOrgSummary } from '@/lib/admin-api';
import { Badge } from '@/components/shared/badge';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import { QueryError } from '@/components/shared/query-error';
import { TakedownDialog } from '@/components/admin/TakedownDialog';

/** Number of table columns (used to span loading / empty rows). */
const COLUMN_SPAN = 7;

function formatDate(iso: string, locale: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(d);
}

/**
 * Workstream E — Organizations moderation tab. The `/admin/orgs` picker
 * endpoint is capped at 200 rows, so this is a plain table with
 * client-side search (no server pagination). Each row carries the org's
 * plan, creation date, suspension state, and a Suspend / Unsuspend
 * action that runs through the shared {@link TakedownDialog}.
 */
export function OrgsTab(): JSX.Element {
  const t = useTranslations('admin');
  const tModeration = useTranslations('admin.moderation');
  const locale = useLocale();

  const [search, setSearch] = useState<string>('');
  const [takedown, setTakedown] = useState<
    { id: string; label: string; mode: 'disable' | 'enable' } | null
  >(null);
  const [downgrade, setDowngrade] = useState<{ id: string; label: string } | null>(
    null,
  );

  const orgsQuery = useAdminOrgs();
  const moderation = useModerationAction();
  const downgradeMut = useDowngradeOrg();

  const rows: AdminOrgSummary[] = useMemo(() => {
    const all = orgsQuery.data ?? [];
    const q = search.trim().toLowerCase();
    if (q === '') return all;
    return all.filter(
      (o) =>
        o.name.toLowerCase().includes(q) || o.slug.toLowerCase().includes(q),
    );
  }, [orgsQuery.data, search]);

  return (
    <div className="flex flex-col gap-4">
      {orgsQuery.isError && (
        <QueryError
          testId="admin-orgs-error"
          message="Couldn't load organizations."
          error={orgsQuery.error}
          onRetry={orgsQuery.refetch}
        />
      )}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <label className="flex min-w-[12rem] flex-1 flex-col gap-1 text-sm sm:max-w-sm">
          <span className="text-text-secondary">{t('filters.search')}</span>
          <div className="relative">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-tertiary"
            />
            <Input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('tabs.orgs.searchPlaceholder')}
              className="pl-9"
              data-testid="admin-orgs-search"
            />
          </div>
        </label>
      </div>

      <div
        className="overflow-x-auto rounded-lg border border-border"
        data-testid="admin-orgs-table"
      >
        <table className="w-full min-w-[40rem] border-collapse text-sm">
          <thead className="bg-bg-tertiary text-left text-xs uppercase tracking-wide text-text-secondary">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">{t('table.name')}</th>
              <th scope="col" className="px-3 py-2 font-medium">{t('table.slug')}</th>
              <th scope="col" className="px-3 py-2 font-medium">{t('table.plan')}</th>
              <th scope="col" className="px-3 py-2 font-medium">{t('table.createdAt')}</th>
              <th scope="col" className="px-3 py-2 font-medium">{t('table.status')}</th>
              <th scope="col" className="px-3 py-2 font-medium">{t('table.billing')}</th>
              <th scope="col" className="w-px px-3 py-2 font-medium">{t('table.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {orgsQuery.isLoading ? (
              <tr>
                <td colSpan={COLUMN_SPAN} className="px-3 py-8 text-center text-text-secondary">
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                    {t('loading')}
                  </span>
                </td>
              </tr>
            ) : orgsQuery.isError ? null : rows.length === 0 ? (
              <tr>
                <td
                  colSpan={COLUMN_SPAN}
                  className="px-3 py-8 text-center text-text-secondary"
                  data-testid="admin-orgs-empty"
                >
                  {t('tabs.orgs.empty')}
                </td>
              </tr>
            ) : (
              rows.map((org) => {
                const suspended = org.suspendedAt !== null;
                return (
                  <tr
                    key={org.id}
                    className="border-t border-border align-middle hover:bg-bg-tertiary"
                    data-testid={`admin-orgs-row-${org.id}`}
                  >
                    <td className="px-3 py-2">
                      <Link
                        href={`/admin/orgs/${org.id}`}
                        className="font-medium text-accent-text hover:underline"
                        title={`Open ${org.name}`}
                        data-testid={`admin-orgs-drilldown-${org.id}`}
                      >
                        {org.name}
                      </Link>
                    </td>
                    <td className="px-3 py-2 text-text-secondary">{org.slug}</td>
                    <td className="px-3 py-2">
                      <span className="text-xs uppercase tracking-wide text-text-secondary">
                        {org.plan}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-text-secondary">
                      {formatDate(org.createdAt, locale)}
                    </td>
                    <td className="px-3 py-2">
                      {suspended ? (
                        <Badge
                          tone="error"
                          size="xs"
                          title={org.suspendedReason ?? undefined}
                          data-testid={`admin-orgs-suspended-${org.id}`}
                        >
                          {tModeration('badge.suspended')}
                        </Badge>
                      ) : (
                        <Badge tone="success" size="xs">
                          {tModeration('badge.active')}
                        </Badge>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {org.stripeCustomerId ? (
                        <a
                          href={`https://dashboard.stripe.com/customers/${org.stripeCustomerId}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-medium text-[color:var(--accent-text)] hover:underline"
                          data-testid={`admin-orgs-stripe-${org.id}`}
                        >
                          {t('table.viewInStripe')}
                          <ExternalLink className="h-3 w-3" aria-hidden />
                        </a>
                      ) : (
                        <span className="text-xs text-text-tertiary">
                          {t('table.noBilling')}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <div className="flex items-center justify-end gap-1">
                        {org.plan.toLowerCase() !== 'free' ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                              setDowngrade({ id: org.id, label: org.name })
                            }
                            data-testid={`admin-orgs-downgrade-${org.id}`}
                            title="Cancel the subscription and force this org to the Free plan"
                          >
                            <ArrowDownToLine className="h-4 w-4" aria-hidden />
                            <span className="text-xs">Downgrade to Free</span>
                          </Button>
                        ) : null}
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            setTakedown({
                              id: org.id,
                              label: org.name,
                              mode: suspended ? 'enable' : 'disable',
                            })
                          }
                          data-testid={`admin-orgs-moderate-${org.id}`}
                        >
                          {suspended ? (
                            <ShieldCheck className="h-4 w-4" aria-hidden />
                          ) : (
                            <ShieldOff className="h-4 w-4" aria-hidden />
                          )}
                          <span className="text-xs">
                            {suspended
                              ? tModeration('actions.unsuspend')
                              : tModeration('actions.suspend')}
                          </span>
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <p className="text-xs text-text-secondary" data-testid="admin-orgs-count">
        {t('tabs.orgs.count', { count: rows.length })}
      </p>

      <TakedownDialog
        open={takedown !== null}
        onOpenChange={(open) => {
          if (!open) setTakedown(null);
        }}
        targetType="org"
        targetLabel={takedown?.label ?? ''}
        mode={takedown?.mode ?? 'disable'}
        onConfirm={async (reason) => {
          if (takedown === null) return;
          await moderation.mutateAsync({
            targetType: 'org',
            id: takedown.id,
            mode: takedown.mode,
            reason,
          });
        }}
      />

      <TakedownDialog
        open={downgrade !== null}
        onOpenChange={(open) => {
          if (!open) setDowngrade(null);
        }}
        targetType="org"
        targetLabel={downgrade?.label ?? ''}
        mode="disable"
        copy={{
          title: 'Downgrade {name} to Free?',
          body: "This cancels the org's paid subscription and resets it to the Free plan and limits. Excess screens are disabled by the normal grace sweep. Content is preserved. This cannot be undone from here — the owner must re-subscribe.",
          confirm: 'Downgrade to Free',
          success: 'Downgraded {name} to Free',
        }}
        onConfirm={async (reason) => {
          if (downgrade === null) return;
          await downgradeMut.mutateAsync({ id: downgrade.id, reason: reason ?? '' });
        }}
      />
    </div>
  );
}
