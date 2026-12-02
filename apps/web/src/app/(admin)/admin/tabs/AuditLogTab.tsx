'use client';

import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Loader2, Search, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  PlatformAuditAction,
  type PlatformAuditLogEntry,
} from '@vewport/shared-types';
import { useAuditLog } from '@/hooks/useAdmin';
import { useDateFormatter } from '@/hooks/useDateFormatter';
import { Input } from '@/components/shared/input';
import { Button } from '@/components/shared/button';
import { QueryError } from '@/components/shared/query-error';
import { Select } from '@/components/shared/select';

/**
 * The closed set of platform audit actions, used to build the action
 * filter. Kept as a constant (rather than `Object.values`) so the order
 * is stable and an exhaustiveness break surfaces at compile time.
 */
const AUDIT_ACTIONS: readonly PlatformAuditAction[] = [
  PlatformAuditAction.GRANT_SUPER_ADMIN,
  PlatformAuditAction.REVOKE_SUPER_ADMIN,
  PlatformAuditAction.EDIT_PLAN_LIMITS,
  PlatformAuditAction.EDIT_RETENTION,
  // Workstream E — platform moderation (inspect + takedown).
  PlatformAuditAction.DISABLE_MEDIA,
  PlatformAuditAction.ENABLE_MEDIA,
  PlatformAuditAction.DISABLE_DESIGN,
  PlatformAuditAction.ENABLE_DESIGN,
  PlatformAuditAction.DISABLE_SCREEN,
  PlatformAuditAction.ENABLE_SCREEN,
  PlatformAuditAction.SUSPEND_ORG,
  PlatformAuditAction.UNSUSPEND_ORG,
  // Platform maintenance (admin-triggered ops).
  PlatformAuditAction.BACKFILL_HLS_TOKEN_MANIFESTS,
];

/** Number of leading table columns (used to span loading / empty rows). */
const COLUMN_SPAN = 5;

/**
 * Pretty-print a metadata snapshot value. Strings render verbatim;
 * everything else is JSON with two-space indentation so before/after
 * diffs stay readable. `null` / `undefined` collapse to an em dash.
 */
function formatSnapshot(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/**
 * Read-only platform (SUPER_ADMIN) audit-log tab.
 *
 * Renders a newest-first table of privileged platform actions — who did
 * what, to which target, and (expandably) the before/after snapshot. Data
 * flows through `useAuditLog` (`useInfiniteQuery`); pagination is keyset
 * load-more (the API issues an opaque `nextCursor`). Action + actor-email
 * filters are part of the query key, so a filter change is a fresh
 * newest-first listing rather than an append. Every endpoint behind this
 * tab is gated by the API's `SystemRoleGuard`.
 */
export function AuditLogTab(): JSX.Element {
  const t = useTranslations('admin.auditLog');
  const { formatDateTime } = useDateFormatter();

  const [action, setAction] = useState<PlatformAuditAction | ''>('');
  const [actorEmail, setActorEmail] = useState<string>('');
  const [debouncedActor, setDebouncedActor] = useState<string>('');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Debounce the actor-email filter so typing doesn't fire a request per
  // keystroke (mirrors AdminContentTab's search debounce).
  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedActor(actorEmail.trim()), 250);
    return () => window.clearTimeout(id);
  }, [actorEmail]);

  const filters = useMemo(
    () => ({
      action: action === '' ? undefined : action,
      actorEmail: debouncedActor === '' ? undefined : debouncedActor,
    }),
    [action, debouncedActor],
  );

  const {
    data,
    isLoading,
    isError,
    error,
    isFetching,
    isFetchingNextPage,
    hasNextPage,
    fetchNextPage,
    refetch,
  } = useAuditLog(filters);

  // A filter change is a brand-new query key → collapse any open row so
  // we never leave a stale expansion pointing at a row from another page.
  useEffect(() => {
    setExpandedId(null);
  }, [filters]);

  const rows: PlatformAuditLogEntry[] = useMemo(
    () => (data?.pages ?? []).flatMap((page) => page.data),
    [data],
  );

  const hasFilters = action !== '' || actorEmail.trim() !== '';
  const showLoading = isLoading || (isFetching && rows.length === 0);

  function clearFilters(): void {
    setAction('');
    setActorEmail('');
  }

  function toggleRow(id: string): void {
    setExpandedId((current) => (current === id ? null : id));
  }

  return (
    <div className="flex flex-col gap-4">
      <div
        className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end"
        data-testid="admin-audit-log-filters"
      >
        <label className="flex min-w-[14rem] flex-col gap-1 text-sm">
          <span className="text-text-secondary">{t('filters.action')}</span>
          <Select
            value={action}
            onChange={(e) => setAction(e.target.value as PlatformAuditAction | '')}
            data-testid="admin-audit-log-filter-action"
          >
            <option value="">{t('filters.allActions')}</option>
            {AUDIT_ACTIONS.map((a) => (
              <option key={a} value={a}>
                {t(`actions.${a}`)}
              </option>
            ))}
          </Select>
        </label>

        <label className="flex min-w-[14rem] flex-1 flex-col gap-1 text-sm">
          <span className="text-text-secondary">{t('filters.actor')}</span>
          <div className="relative">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-tertiary"
            />
            <Input
              type="search"
              value={actorEmail}
              onChange={(e) => setActorEmail(e.target.value)}
              placeholder={t('filters.actorPlaceholder')}
              className="pl-9"
              data-testid="admin-audit-log-filter-actor"
            />
          </div>
        </label>

        {hasFilters ? (
          <Button
            variant="ghost"
            size="md"
            onClick={clearFilters}
            data-testid="admin-audit-log-filter-clear"
          >
            <X className="h-4 w-4" aria-hidden /> <span>{t('filters.clear')}</span>
          </Button>
        ) : null}
      </div>

      {isError && (
        <QueryError
          testId="admin-audit-log-error"
          message="Couldn't load the audit log."
          error={error}
          onRetry={refetch}
        />
      )}

      <div
        className="overflow-x-auto rounded-lg border border-border"
        data-testid="admin-audit-log-table"
      >
        <table className="w-full min-w-[48rem] border-collapse text-sm">
          <caption className="sr-only">{t('tableCaption')}</caption>
          <thead className="bg-bg-tertiary text-left text-xs uppercase tracking-wide text-text-secondary">
            <tr>
              <th scope="col" className="w-8 px-3 py-2">
                <span className="sr-only">{t('table.expand')}</span>
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                {t('table.timestamp')}
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                {t('table.actor')}
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                {t('table.action')}
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                {t('table.target')}
              </th>
            </tr>
          </thead>
          <tbody>
            {showLoading ? (
              <tr>
                <td
                  colSpan={COLUMN_SPAN}
                  className="px-3 py-8 text-center text-text-secondary"
                >
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                    {t('loading')}
                  </span>
                </td>
              </tr>
            ) : isError ? null : rows.length === 0 ? (
              <tr>
                <td
                  colSpan={COLUMN_SPAN}
                  className="px-3 py-8 text-center text-text-secondary"
                  data-testid="admin-audit-log-empty"
                >
                  {t('empty')}
                </td>
              </tr>
            ) : (
              rows.map((row) => {
                const isExpanded = expandedId === row.id;
                const hasMetadata =
                  row.metadata !== null &&
                  (row.metadata.before !== undefined ||
                    row.metadata.after !== undefined);
                return (
                  <AuditRow
                    key={row.id}
                    row={row}
                    isExpanded={isExpanded}
                    hasMetadata={hasMetadata}
                    onToggle={() => toggleRow(row.id)}
                    formatDateTime={formatDateTime}
                  />
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between text-xs text-text-secondary">
        <span data-testid="admin-audit-log-count">
          {t('count', { count: rows.length })}
        </span>
        {hasNextPage === true ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              if (!isFetchingNextPage) void fetchNextPage();
            }}
            disabled={isFetchingNextPage}
            data-testid="admin-audit-log-load-more"
          >
            {isFetchingNextPage ? (
              <span className="inline-flex items-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                {t('loadingMore')}
              </span>
            ) : (
              t('loadMore')
            )}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

interface AuditRowProps {
  row: PlatformAuditLogEntry;
  isExpanded: boolean;
  hasMetadata: boolean;
  onToggle: () => void;
  formatDateTime: (value: Date | string | number) => string;
}

/**
 * One audit entry: a summary row plus an expandable detail row carrying
 * the before/after metadata snapshot. The expander is a real `<button>`
 * with `aria-expanded`; rows without before/after metadata render a
 * non-interactive placeholder so the column stays aligned.
 */
function AuditRow({
  row,
  isExpanded,
  hasMetadata,
  onToggle,
  formatDateTime,
}: AuditRowProps): JSX.Element {
  const t = useTranslations('admin.auditLog');
  const detailsId = `audit-details-${row.id}`;
  const targetLabel =
    row.targetId !== null
      ? `${row.targetType} · ${row.targetId}`
      : row.targetType;

  return (
    <>
      <tr
        className="border-t border-border align-middle hover:bg-bg-tertiary"
        data-testid={`admin-audit-log-row-${row.id}`}
      >
        <td className="px-3 py-2">
          {hasMetadata ? (
            <button
              type="button"
              onClick={onToggle}
              aria-expanded={isExpanded}
              aria-controls={detailsId}
              aria-label={
                isExpanded ? t('table.collapseRow') : t('table.expandRow')
              }
              className="inline-flex h-6 w-6 items-center justify-center rounded text-text-tertiary transition-colors hover:bg-bg-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary-muted"
              data-testid={`admin-audit-log-toggle-${row.id}`}
            >
              {isExpanded ? (
                <ChevronDown className="h-4 w-4" aria-hidden />
              ) : (
                <ChevronRight className="h-4 w-4" aria-hidden />
              )}
            </button>
          ) : (
            <span className="inline-block h-6 w-6" aria-hidden />
          )}
        </td>
        <td className="whitespace-nowrap px-3 py-2 text-text-secondary">
          {formatDateTime(row.createdAt)}
        </td>
        <td className="px-3 py-2">
          <span className="font-medium text-text-primary">{row.actorEmail}</span>
          {row.ip !== null ? (
            <span className="block text-xs text-text-tertiary">{row.ip}</span>
          ) : null}
        </td>
        <td className="px-3 py-2">
          <span className="inline-flex rounded-full bg-bg-tertiary px-2.5 py-0.5 text-xs font-medium text-text-secondary">
            {t(`actions.${row.action}`)}
          </span>
        </td>
        <td className="px-3 py-2 text-text-secondary">{targetLabel}</td>
      </tr>
      {hasMetadata && isExpanded ? (
        <tr
          id={detailsId}
          className="border-t border-border bg-bg-tertiary/40"
          data-testid={`admin-audit-log-details-${row.id}`}
        >
          <td className="px-3 py-3" />
          <td colSpan={COLUMN_SPAN - 1} className="px-3 py-3">
            <dl className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <dt className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
                  {t('table.before')}
                </dt>
                <dd>
                  <pre className="overflow-x-auto rounded-md border border-border bg-bg-secondary p-2 text-xs text-text-secondary">
                    {formatSnapshot(row.metadata?.before)}
                  </pre>
                </dd>
              </div>
              <div className="flex flex-col gap-1">
                <dt className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
                  {t('table.after')}
                </dt>
                <dd>
                  <pre className="overflow-x-auto rounded-md border border-border bg-bg-secondary p-2 text-xs text-text-secondary">
                    {formatSnapshot(row.metadata?.after)}
                  </pre>
                </dd>
              </div>
            </dl>
          </td>
        </tr>
      ) : null}
    </>
  );
}
