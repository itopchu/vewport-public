'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Loader2, Search, X } from 'lucide-react';
import { notify } from '@/lib/notify';
import { useTranslations } from 'next-intl';
import {
  type AdminContentPage,
  type AdminListParams,
  type AdminOrgSummary,
  type AdminUserSummary,
} from '@/lib/admin-api';
import {
  useAdminContentList,
  useAdminOrgs,
  useAdminUsersForPicker,
  type AdminContentFetcher,
} from '@/hooks/useAdmin';
import { formatErrorMessage } from '@/lib/utils';
import { Input } from '@/components/shared/input';
import { Button } from '@/components/shared/button';
import { QueryError } from '@/components/shared/query-error';
import {
  Combobox,
  type ComboboxOption,
} from '@/components/shared/combobox';

export interface AdminColumn<TRow> {
  /** Stable key — also used as the table header data-testid. */
  key: string;
  /** Translation key relative to `admin.table` for the column header. */
  headerKey: string;
  /** Optional fixed width / Tailwind sizing class for the column. */
  className?: string;
  /** Renders a cell. Use plain JSX — no `<td>` wrapper. */
  render: (row: TRow) => ReactNode;
}

interface AdminContentTabProps<TRow extends { id: string; organizationId: string }> {
  /** i18n section key under `admin.tabs.*` for the empty-state copy. */
  sectionKey: string;
  /** Fetch a page of rows for the given params. */
  fetchPage: (params: AdminListParams) => Promise<AdminContentPage<TRow>>;
  /** Column descriptors. */
  columns: ReadonlyArray<AdminColumn<TRow>>;
  /** Optional "open in client context" link builder for the row action. */
  buildClientLink?: (row: TRow) => { href: string; orgSlug?: string };
  /**
   * Optional trailing-cell action renderer (moderation buttons, inspect,
   * …). Rendered in the same Actions column as `buildClientLink`.
   */
  rowActions?: (row: TRow) => ReactNode;
  /** Show the created-at date-range filter inputs. Defaults to true. */
  showDateFilter?: boolean;
  /**
   * When set, the listing is HARD-filtered to this org and the org picker is
   * hidden — used by the per-account drill-down page where every section is
   * scoped to one org. The user picker still works (scoped to this org).
   */
  lockedOrgId?: string;
  /**
   * Literal empty-state copy. When provided it is shown verbatim instead of
   * the `tabs.<sectionKey>.empty` i18n lookup — used by the English-only
   * staff sections (Compositions / Recordings) whose `sectionKey` has no i18n
   * catalog entry, so they don't require new translation keys. The column
   * headers reuse the existing shared `admin.table.*` keys.
   */
  emptyLabel?: string;
}

/**
 * Convert a `yyyy-MM-dd` date-input value to an ISO instant at LOCAL
 * midnight. `addDays` shifts the day — the "to" filter is exclusive
 * server-side (`createdAt < dateTo`), so the UI adds one day to make
 * the picked day inclusive, matching user intuition.
 */
function dateInputToIso(value: string, addDays = 0): string | undefined {
  if (value === '') return undefined;
  const d = new Date(`${value}T00:00:00`);
  if (Number.isNaN(d.getTime())) return undefined;
  if (addDays !== 0) d.setDate(d.getDate() + addDays);
  return d.toISOString();
}

/**
 * Shared layout for every read-only admin content tab: a filter bar
 * (org picker + optional user picker + search) and a paginated table.
 *
 * Data flows through TanStack Query's `useInfiniteQuery` (see
 * `@/hooks/useAdmin`). Pagination is cursor-based — the API issues an
 * opaque `nextCursor` and the infinite query accumulates one page per
 * step. A local `pageIndex` tracks which accumulated page is on screen,
 * so "Previous" rewinds against the cache (no re-fetch) and "Next"
 * fetches the next cursor only the first time it's reached.
 *
 * Filters are applied with a small debounce so the user can type
 * without hammering the API; a filter change is a new query key, which
 * resets the visible page to the first.
 */
export function AdminContentTab<TRow extends { id: string; organizationId: string }>(
  props: AdminContentTabProps<TRow>,
): JSX.Element {
  const t = useTranslations('admin');
  const {
    sectionKey,
    fetchPage,
    columns,
    buildClientLink,
    rowActions,
    showDateFilter = true,
    lockedOrgId,
    emptyLabel,
  } = props;

  const isOrgLocked = lockedOrgId !== undefined && lockedOrgId !== '';
  const [orgId, setOrgId] = useState<string>(lockedOrgId ?? '');
  const [userId, setUserId] = useState<string>('');
  const [search, setSearch] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  /** `yyyy-MM-dd` date-input values for the created-at range filter. */
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');

  // Server-side picker searches (org / user). The raw value drives the
  // combobox input; the debounced copy is what we send to the API so typing
  // doesn't fire a request per keystroke (~250ms, matching the table search).
  const [orgSearch, setOrgSearch] = useState<string>('');
  const [userSearch, setUserSearch] = useState<string>('');
  const [debouncedOrgSearch, setDebouncedOrgSearch] = useState<string>('');
  const [debouncedUserSearch, setDebouncedUserSearch] = useState<string>('');

  // Remember the label of the currently-selected org / user so the trigger
  // keeps showing it even when the option falls outside the active search
  // results (the picker only ever holds one server page at a time).
  const selectedOrgRef = useRef<{ id: string; name: string } | null>(null);
  const selectedUserRef = useRef<{ id: string; email: string } | null>(null);

  /** Zero-based index into the infinite query's accumulated `pages`. */
  const [pageIndex, setPageIndex] = useState<number>(0);

  // Debounce search input by 250ms so typing doesn't fire a request per
  // keystroke.
  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => window.clearTimeout(id);
  }, [search]);

  // Same inline debounce for the server-side org / user picker searches (kept
  // local rather than importing a shared hook so this file carries no
  // dependency on in-flight parallel work).
  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedOrgSearch(orgSearch.trim()), 250);
    return () => window.clearTimeout(id);
  }, [orgSearch]);
  useEffect(() => {
    const id = window.setTimeout(
      () => setDebouncedUserSearch(userSearch.trim()),
      250,
    );
    return () => window.clearTimeout(id);
  }, [userSearch]);

  const orgsQuery = useAdminOrgs(
    debouncedOrgSearch.trim() === '' ? undefined : debouncedOrgSearch.trim(),
  );
  const usersQuery = useAdminUsersForPicker(
    orgId,
    debouncedUserSearch.trim() === '' ? undefined : debouncedUserSearch.trim(),
  );

  // Preserve the pre-migration UX: a failed picker fetch surfaces as a
  // toast rather than silently leaving the dropdown empty.
  useEffect(() => {
    if (orgsQuery.isError) notify.error(formatErrorMessage(orgsQuery.error));
  }, [orgsQuery.isError, orgsQuery.error]);
  useEffect(() => {
    if (usersQuery.isError) notify.error(formatErrorMessage(usersQuery.error));
  }, [usersQuery.isError, usersQuery.error]);

  const contentFetcher = fetchPage as AdminContentFetcher<TRow>;
  const filters = useMemo(
    () => ({
      orgId: orgId === '' ? undefined : orgId,
      userId: userId === '' ? undefined : userId,
      q: debouncedSearch === '' ? undefined : debouncedSearch,
      dateFrom: dateInputToIso(dateFrom),
      // Exclusive upper bound server-side → +1 day so the picked day counts.
      dateTo: dateInputToIso(dateTo, 1),
    }),
    [orgId, userId, debouncedSearch, dateFrom, dateTo],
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
  } = useAdminContentList<TRow>(sectionKey, contentFetcher, filters);

  // A filter change is a brand-new query key → reset the visible page to
  // the first whenever the filter set changes.
  useEffect(() => {
    setPageIndex(0);
  }, [filters]);

  const pages = data?.pages ?? [];
  const currentPage: AdminContentPage<TRow> | undefined = pages[pageIndex];
  const rows = currentPage?.data ?? [];

  // "Next" is available when either another accumulated page already
  // exists, or the API says there's more to fetch.
  const canGoNext = pageIndex < pages.length - 1 || hasNextPage === true;
  const canGoPrev = pageIndex > 0;

  function nextPage(): void {
    if (pageIndex < pages.length - 1) {
      setPageIndex((i) => i + 1);
      return;
    }
    if (hasNextPage !== true || isFetchingNextPage) return;
    void fetchNextPage().then(() => {
      setPageIndex((i) => i + 1);
    });
  }

  function previousPage(): void {
    setPageIndex((i) => Math.max(0, i - 1));
  }

  function clearFilters(): void {
    // Never clear a locked org (the drill-down's hard scope).
    if (!isOrgLocked) {
      setOrgId('');
      selectedOrgRef.current = null;
    }
    setUserId('');
    selectedUserRef.current = null;
    setSearch('');
    setOrgSearch('');
    setUserSearch('');
    setDateFrom('');
    setDateTo('');
  }

  const hasFilters = useMemo(
    () =>
      (!isOrgLocked && orgId !== '') ||
      userId !== '' ||
      search.trim() !== '' ||
      dateFrom !== '' ||
      dateTo !== '',
    [isOrgLocked, orgId, userId, search, dateFrom, dateTo],
  );

  const orgs = orgsQuery.data;
  const users = usersQuery.data;

  // Keep the "currently selected" label fresh whenever the selection appears
  // in the latest results, so the trigger keeps showing it once the option
  // scrolls out of a later search page.
  const selectedOrg = orgs?.find((o) => o.id === orgId);
  if (selectedOrg) selectedOrgRef.current = { id: selectedOrg.id, name: selectedOrg.name };
  const selectedUser = users?.find((u) => u.id === userId);
  if (selectedUser) {
    selectedUserRef.current = { id: selectedUser.id, email: selectedUser.email };
  }

  // Build the combobox options: the "all" reset row first, then the server
  // results, then — if the active selection is missing from those results
  // (it scrolled past the server cap / a search narrowed it away) — the
  // remembered selected row so its label still renders in the trigger.
  const orgOptions = useMemo<ComboboxOption<string>[]>(() => {
    const opts: ComboboxOption<string>[] = [
      { value: '', label: t('filters.allOrgs'), keywords: '' },
    ];
    const list: AdminOrgSummary[] = orgs ?? [];
    for (const o of list) {
      opts.push({ value: o.id, label: o.name, keywords: o.name.toLowerCase() });
    }
    const sel = selectedOrgRef.current;
    if (orgId !== '' && sel !== null && !list.some((o) => o.id === orgId)) {
      opts.push({ value: sel.id, label: sel.name, keywords: sel.name.toLowerCase() });
    }
    return opts;
  }, [orgs, orgId, t]);

  const userOptions = useMemo<ComboboxOption<string>[]>(() => {
    const opts: ComboboxOption<string>[] = [
      { value: '', label: t('filters.allUsers'), keywords: '' },
    ];
    const list: AdminUserSummary[] = users ?? [];
    for (const u of list) {
      opts.push({ value: u.id, label: u.email, keywords: u.email.toLowerCase() });
    }
    const sel = selectedUserRef.current;
    if (userId !== '' && sel !== null && !list.some((u) => u.id === userId)) {
      opts.push({ value: sel.id, label: sel.email, keywords: sel.email.toLowerCase() });
    }
    return opts;
  }, [users, userId, t]);

  // Show the table-body spinner on the initial load and on a filter
  // change (no accumulated page yet for the new key).
  const showLoading = isLoading || (isFetching && currentPage === undefined);

  return (
    <div className="flex flex-col gap-4">
      <div
        className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end"
        data-testid={`admin-${sectionKey}-filters`}
      >
        {isOrgLocked ? null : (
          <label className="flex min-w-[12rem] flex-col gap-1 text-sm">
            <span className="text-text-secondary">{t('filters.org')}</span>
            <Combobox
              value={orgId}
              options={orgOptions}
              onChange={(next) => {
                setOrgId(next);
                // Remember the chosen label so the trigger survives searches.
                if (next === '') {
                  selectedOrgRef.current = null;
                } else {
                  const picked = orgs?.find((o) => o.id === next);
                  if (picked) {
                    selectedOrgRef.current = { id: picked.id, name: picked.name };
                  }
                }
                // Changing the org re-scopes the user picker.
                setUserId('');
                selectedUserRef.current = null;
                setUserSearch('');
              }}
              onSearchChange={setOrgSearch}
              loading={orgsQuery.isFetching}
              ariaLabel={t('filters.org')}
              searchPlaceholder={t('filters.searchPlaceholder')}
              emptyText={t('filters.allOrgs')}
              data-testid={`admin-${sectionKey}-filter-org`}
            />
          </label>
        )}

        <label className="flex min-w-[14rem] flex-col gap-1 text-sm">
          <span className="text-text-secondary">{t('filters.user')}</span>
          <Combobox
            value={userId}
            options={userOptions}
            onChange={(next) => {
              setUserId(next);
              if (next === '') {
                selectedUserRef.current = null;
              } else {
                const picked = users?.find((u) => u.id === next);
                if (picked) {
                  selectedUserRef.current = { id: picked.id, email: picked.email };
                }
              }
            }}
            onSearchChange={setUserSearch}
            loading={usersQuery.isFetching}
            ariaLabel={t('filters.user')}
            searchPlaceholder={t('filters.searchPlaceholder')}
            emptyText={t('filters.allUsers')}
            data-testid={`admin-${sectionKey}-filter-user`}
          />
        </label>

        <label className="flex min-w-[12rem] flex-1 flex-col gap-1 text-sm">
          <span className="text-text-secondary">{t('filters.search')}</span>
          <div className="relative">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-tertiary"
            />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('filters.searchPlaceholder')}
              className="pl-9"
              data-testid={`admin-${sectionKey}-filter-search`}
            />
          </div>
        </label>

        {showDateFilter ? (
          <>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-text-secondary">{t('filters.createdFrom')}</span>
              <Input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="w-40"
                data-testid={`admin-${sectionKey}-filter-date-from`}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-text-secondary">{t('filters.createdTo')}</span>
              <Input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="w-40"
                data-testid={`admin-${sectionKey}-filter-date-to`}
              />
            </label>
          </>
        ) : null}

        {hasFilters ? (
          <Button
            variant="ghost"
            size="md"
            onClick={clearFilters}
            data-testid={`admin-${sectionKey}-filter-clear`}
          >
            <X className="h-4 w-4" /> <span>{t('filters.clear')}</span>
          </Button>
        ) : null}
      </div>

      {isError && (
        <QueryError
          testId={`admin-${sectionKey}-error`}
          message="Couldn't load this content."
          error={error}
          onRetry={refetch}
        />
      )}

      <div className="overflow-x-auto rounded-lg border border-border" data-testid={`admin-${sectionKey}-table`}>
        <table className="w-full min-w-[48rem] border-collapse text-sm">
          <thead className="bg-bg-tertiary text-left text-xs uppercase tracking-wide text-text-secondary">
            <tr>
              {columns.map((c) => (
                <th
                  key={c.key}
                  className={`px-3 py-2 font-medium ${c.className ?? ''}`}
                  data-testid={`admin-${sectionKey}-col-${c.key}`}
                >
                  {t(`table.${c.headerKey}`)}
                </th>
              ))}
              {buildClientLink || rowActions ? (
                <th className="w-px px-3 py-2 font-medium">
                  {t('table.actions')}
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {showLoading ? (
              <tr>
                <td
                  colSpan={columns.length + (buildClientLink || rowActions ? 1 : 0)}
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
                  colSpan={columns.length + (buildClientLink || rowActions ? 1 : 0)}
                  className="px-3 py-8 text-center text-text-secondary"
                  data-testid={`admin-${sectionKey}-empty`}
                >
                  {emptyLabel ?? t(`tabs.${sectionKey}.empty`)}
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr
                  key={row.id}
                  className="border-t border-border align-middle hover:bg-bg-tertiary"
                  data-testid={`admin-${sectionKey}-row-${row.id}`}
                >
                  {columns.map((c) => (
                    <td key={c.key} className={`px-3 py-2 ${c.className ?? ''}`}>
                      {c.render(row)}
                    </td>
                  ))}
                  {buildClientLink || rowActions ? (
                    <td className="px-3 py-2 text-right">
                      <div className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap">
                        {rowActions ? rowActions(row) : null}
                        {buildClientLink
                          ? (() => {
                              const link = buildClientLink(row);
                              return (
                                <a
                                  href={link.href}
                                  className="text-xs font-medium text-accent-text hover:underline"
                                  data-testid={`admin-${sectionKey}-open-${row.id}`}
                                >
                                  {t('table.open')}
                                </a>
                              );
                            })()
                          : null}
                      </div>
                    </td>
                  ) : null}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between text-xs text-text-secondary">
        <span data-testid={`admin-${sectionKey}-page-info`}>
          {t('pagination.page', { n: pageIndex + 1 })}
        </span>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={previousPage}
            disabled={!canGoPrev || isFetching}
            data-testid={`admin-${sectionKey}-prev`}
          >
            {t('pagination.previous')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={nextPage}
            disabled={!canGoNext || isFetching}
            data-testid={`admin-${sectionKey}-next`}
          >
            {t('pagination.next')}
          </Button>
        </div>
      </div>
    </div>
  );
}
