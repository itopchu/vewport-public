'use client';

import { useEffect, useMemo, useState } from 'react';
import { Loader2, Search, ShieldCheck, ShieldOff } from 'lucide-react';
import { useLocale } from 'next-intl';
import { useAdminUsers, useModerationAction } from '@/hooks/useAdmin';
import { type AdminUserAccountRow } from '@/lib/admin-api';
import { Badge } from '@/components/shared/badge';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import { QueryError } from '@/components/shared/query-error';
import { TakedownDialog } from '@/components/admin/TakedownDialog';

/** Number of table columns (used to span loading / empty rows). */
const COLUMN_SPAN = 4;

function formatDate(iso: string, locale: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(d);
}

function displayName(u: AdminUserAccountRow): string {
  const name = `${u.firstName} ${u.lastName}`.trim();
  return name.length > 0 ? name : u.email;
}

/**
 * Platform governance — Users tab. Lists every (non-deleted) platform user
 * across all orgs, keyset-paginated newest-first via `useInfiniteQuery` (a
 * "Load more" button walks the cursor past the old 200 cap), with a
 * case-insensitive server search that composes with pagination. Shows a
 * "disabled" badge for globally-banned accounts, and exposes a Disable /
 * Enable toggle that runs through the shared {@link TakedownDialog} +
 * {@link useModerationAction} with `targetType: 'user'`. Disabling a user bans
 * them from EVERY org and revokes their live sessions server-side. Internal
 * staff tool — English-only copy (no i18n keys), matching the Admins/Growth
 * tabs precedent.
 */
export function UsersTab(): JSX.Element {
  const locale = useLocale();

  const [search, setSearch] = useState<string>('');
  // Debounce so each keystroke doesn't fire a fresh keyset listing; the
  // trimmed debounced value is the query the server filters on. Inlined (not a
  // shared hook) so this file carries no dependency on in-flight parallel work.
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => window.clearTimeout(id);
  }, [search]);
  const [takedown, setTakedown] = useState<
    { id: string; label: string; mode: 'disable' | 'enable' } | null
  >(null);

  const usersQuery = useAdminUsers(debouncedSearch);
  const moderation = useModerationAction();

  // Flatten the accumulated cursor pages into a single roster.
  const rows: AdminUserAccountRow[] = useMemo(
    () => (usersQuery.data?.pages ?? []).flatMap((page) => page.data),
    [usersQuery.data],
  );

  const dialogMode = takedown?.mode ?? 'disable';

  return (
    <div className="flex flex-col gap-4">
      {usersQuery.isError && (
        <QueryError
          testId="admin-users-error"
          message="Couldn't load users."
          error={usersQuery.error}
          onRetry={usersQuery.refetch}
        />
      )}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <label className="flex min-w-[12rem] flex-1 flex-col gap-1 text-sm sm:max-w-sm">
          <span className="text-text-secondary">Search</span>
          <div className="relative">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-tertiary"
            />
            <Input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by email or name"
              className="pl-9"
              data-testid="admin-users-search"
            />
          </div>
        </label>
      </div>

      <div
        className="overflow-x-auto rounded-lg border border-border"
        data-testid="admin-users-table"
      >
        <table className="w-full min-w-[36rem] border-collapse text-sm">
          <thead className="bg-bg-tertiary text-left text-xs uppercase tracking-wide text-text-secondary">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">User</th>
              <th scope="col" className="px-3 py-2 font-medium">Joined</th>
              <th scope="col" className="px-3 py-2 font-medium">Status</th>
              <th scope="col" className="w-px px-3 py-2 font-medium">Actions</th>
            </tr>
          </thead>
          <tbody>
            {usersQuery.isLoading ? (
              <tr>
                <td colSpan={COLUMN_SPAN} className="px-3 py-8 text-center text-text-secondary">
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                    Loading…
                  </span>
                </td>
              </tr>
            ) : usersQuery.isError ? null : rows.length === 0 ? (
              <tr>
                <td
                  colSpan={COLUMN_SPAN}
                  className="px-3 py-8 text-center text-text-secondary"
                  data-testid="admin-users-empty"
                >
                  No users found.
                </td>
              </tr>
            ) : (
              rows.map((user) => {
                const disabled = user.disabledAt !== null;
                return (
                  <tr
                    key={user.id}
                    className="border-t border-border align-middle hover:bg-bg-tertiary"
                    data-testid={`admin-users-row-${user.id}`}
                  >
                    <td className="px-3 py-2">
                      <div className="flex flex-col">
                        <span className="font-medium text-text-primary" title={user.id}>
                          {displayName(user)}
                        </span>
                        <span className="text-xs text-text-secondary">{user.email}</span>
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-text-secondary">
                      {formatDate(user.createdAt, locale)}
                    </td>
                    <td className="px-3 py-2">
                      {disabled ? (
                        <Badge
                          tone="error"
                          size="xs"
                          title={user.disabledReason ?? undefined}
                          data-testid={`admin-users-disabled-${user.id}`}
                        >
                          Disabled
                        </Badge>
                      ) : (
                        <Badge tone="success" size="xs">
                          Active
                        </Badge>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          setTakedown({
                            id: user.id,
                            label: user.email,
                            mode: disabled ? 'enable' : 'disable',
                          })
                        }
                        data-testid={`admin-users-moderate-${user.id}`}
                      >
                        {disabled ? (
                          <ShieldCheck className="h-4 w-4" aria-hidden />
                        ) : (
                          <ShieldOff className="h-4 w-4" aria-hidden />
                        )}
                        <span className="text-xs">{disabled ? 'Enable' : 'Disable'}</span>
                      </Button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between gap-3 text-xs text-text-secondary">
        <span data-testid="admin-users-count">
          {rows.length} user{rows.length === 1 ? '' : 's'}
          {usersQuery.hasNextPage ? '+' : ''}
        </span>
        {usersQuery.hasNextPage ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void usersQuery.fetchNextPage()}
            disabled={usersQuery.isFetchingNextPage}
            data-testid="admin-users-load-more"
          >
            {usersQuery.isFetchingNextPage ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                <span>Loading…</span>
              </>
            ) : (
              <span>Load more</span>
            )}
          </Button>
        ) : null}
      </div>

      <TakedownDialog
        open={takedown !== null}
        onOpenChange={(open) => {
          if (!open) setTakedown(null);
        }}
        targetType="user"
        targetLabel={takedown?.label ?? ''}
        mode={dialogMode}
        copy={
          dialogMode === 'disable'
            ? {
                title: 'Disable user {name}?',
                body: 'This bans the user across EVERY organization and revokes their live sessions immediately. They will be unable to sign in until reinstated. Their content and memberships are preserved.',
                confirm: 'Disable user',
                success: 'Disabled {name}',
              }
            : {
                title: 'Reinstate user {name}?',
                body: 'This lifts the global ban so the user can sign in again. A note is optional and recorded in the audit trail.',
                confirm: 'Reinstate user',
                success: 'Reinstated {name}',
              }
        }
        onConfirm={async (reason) => {
          if (takedown === null) return;
          await moderation.mutateAsync({
            targetType: 'user',
            id: takedown.id,
            mode: takedown.mode,
            reason,
          });
        }}
      />
    </div>
  );
}
