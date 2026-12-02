'use client';

import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { notify } from '@/lib/notify';
import { KeyRound, Plus, Trash2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import type { ApiKey } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/shared/card';
import { Badge } from '@/components/shared/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { QueryError } from '@/components/shared/query-error';
import { CheckboxField } from '@/components/shared/checkbox';
import {
  DataCard,
  DataCardStack,
  DataTableScroller,
} from '@/components/shared/DataCardStack';
import {
  apiKeysKeys,
  useApiKeysList,
  useRevokeApiKey,
} from '@/hooks/useApiKeys';
import { useAuthStore } from '@/stores/authStore';
import { formatErrorMessage } from '@/lib/utils';
import { CreateApiKeyDialog } from '@/components/api-keys/CreateApiKeyDialog';

interface RevokeConfirmProps {
  keyToRevoke: ApiKey | null;
  onCancel: () => void;
  onConfirm: () => void | Promise<void>;
  busy: boolean;
}

function RevokeConfirmDialog({
  keyToRevoke,
  onCancel,
  onConfirm,
  busy,
}: RevokeConfirmProps): JSX.Element {
  const t = useTranslations('settings.apiKeys.revokeDialog');
  const tCommon = useTranslations('common');
  return (
    <Dialog
      open={keyToRevoke !== null}
      onOpenChange={(open) => {
        if (!open && !busy) onCancel();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>
        {keyToRevoke && (
          <div className="my-2 rounded-md border border-border bg-bg-tertiary p-3 text-sm">
            <div className="text-text-primary">{keyToRevoke.name}</div>
            <div className="mt-1 font-mono text-xs text-text-secondary">
              {keyToRevoke.prefix}…
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            {tCommon('cancel')}
          </Button>
          <Button
            variant="danger"
            onClick={() => void onConfirm()}
            disabled={busy}
          >
            {busy && <LoadingSpinner size={16} className="mr-2" />}
            {t('confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Self-contained API-keys management section. Used both as a section on
 * the consolidated Settings page and as the body of the standalone
 * /settings/api-keys route (so existing deep links keep working).
 */
export function ApiKeysSettingsCard(): JSX.Element {
  const t = useTranslations('settings.apiKeys');
  const tCol = useTranslations('settings.apiKeys.col');
  const tStatus = useTranslations('settings.apiKeys.status');
  const tToast = useTranslations('settings.apiKeys.toasts');
  const tNever = useTranslations('settings.apiKeys.lastUsed');
  const tRel = useTranslations('settings.apiKeys.relative');
  const tCommon = useTranslations('common');

  const locale = useLocale();
  const dateFmt = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }),
    [locale],
  );

  const formatTimestamp = (iso: string | null | undefined): string => {
    if (!iso) return '—';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '—';
    return dateFmt.format(date);
  };

  const relativeTime = (iso: string | null | undefined): string => {
    if (!iso) return tNever('never');
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '—';
    const diff = Math.max(0, Date.now() - date.getTime());
    const sec = Math.round(diff / 1000);
    if (sec < 60) return tRel('seconds', { count: sec });
    const min = Math.round(diff / 60_000);
    if (min < 60) return tRel('minutes', { count: min });
    const hr = Math.round(diff / 3_600_000);
    if (hr < 24) return tRel('hours', { count: hr });
    const day = Math.round(diff / 86_400_000);
    return tRel('days', { count: day });
  };

  const [createOpen, setCreateOpen] = useState(false);
  const [includeRevoked, setIncludeRevoked] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<ApiKey | null>(null);

  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const queryClient = useQueryClient();

  const {
    data: rows,
    isLoading: loading,
    isError,
    error: queryError,
    refetch: refetchApiKeys,
  } = useApiKeysList({ includeRevoked });

  // Surface the load failure both inline (the Alert below) and as a toast,
  // matching the prior behavior. Fire the toast from an effect keyed on
  // the error text so it shows once per failure, not on every re-render.
  const error = isError ? formatErrorMessage(queryError, tCommon('unexpectedError')) : null;
  useEffect(() => {
    if (error) {
      notify.error(tToast('loadFailed', { message: error }));
    }
  }, [error, tToast]);

  // The api already sorts server-side; sort defensively (newest first)
  // and tolerate the undefined cache before the first fetch resolves.
  const keys = useMemo<ApiKey[]>(
    () =>
      (rows ?? [])
        .slice()
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [rows],
  );

  const revokeMut = useRevokeApiKey();
  const revokeBusy = revokeMut.isPending;

  const handleRevoke = async (): Promise<void> => {
    if (!revokeTarget) return;
    try {
      await revokeMut.mutateAsync(revokeTarget.id);
      notify.success(tToast('revoked'));
      setRevokeTarget(null);
    } catch (err: unknown) {
      notify.error(tToast('revokeFailed', { message: formatErrorMessage(err, tCommon('unexpectedError')) }));
    }
  };

  // `CreateApiKeyDialog` writes the new key into the Zustand store; the
  // table now reads from TanStack Query, so re-sync from the server when
  // the dialog closes. Invalidating the cluster root refreshes whichever
  // filter (active-only / include-revoked) is currently shown.
  const handleCreateOpenChange = (open: boolean): void => {
    setCreateOpen(open);
    if (!open) {
      void queryClient.invalidateQueries({
        queryKey: apiKeysKeys.all(activeOrgId),
      });
    }
  };

  return (
    <Card data-testid="api-keys-settings-card">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <KeyRound className="mt-0.5 h-6 w-6 shrink-0 text-[var(--accent)]" />
            <div>
              <CardTitle>{t('title')}</CardTitle>
              <CardDescription>{t('description')}</CardDescription>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <CheckboxField
              labelClassName="text-xs text-text-secondary"
              checked={includeRevoked}
              onChange={(e) => setIncludeRevoked(e.target.checked)}
            >
              {t('showRevoked')}
            </CheckboxField>
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="h-4 w-4" />
              {t('create')}
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent>
        {isError && !loading && (
          <QueryError
            testId="api-keys-error"
            message={t('loadErrorTitle')}
            error={queryError}
            onRetry={() => void refetchApiKeys()}
            className="mb-4"
          />
        )}

        {loading ? (
          <div className="py-10">
            <LoadingSpinner label={t('loading')} />
          </div>
        ) : keys.length === 0 ? (
          <div className="rounded-md border border-dashed border-border px-4 py-10 text-center">
            <p className="text-sm text-text-secondary">{t('empty')}</p>
          </div>
        ) : (
          <>
            {/* Touch: card stack — the table's actions column sits last, so on a
                phone every "Revoke" was parked outside the scroll viewport
                (MOBILE.md §4). */}
            <DataCardStack data-testid="api-key-cards">
              {keys.map((row) => {
                const revoked = row.revokedAt !== null;
                return (
                  <DataCard
                    key={row.id}
                    title={row.name}
                    subtitle={`${row.prefix}…`}
                    badge={
                      revoked ? (
                        <Badge tone="error" size="sm">
                          {tStatus('revoked')}
                        </Badge>
                      ) : (
                        <Badge tone="success" size="sm">
                          {tStatus('active')}
                        </Badge>
                      )
                    }
                    fields={[
                      { label: tCol('lastUsed'), value: relativeTime(row.lastUsedAt) },
                      { label: tCol('created'), value: formatTimestamp(row.createdAt) },
                    ]}
                    actions={
                      revoked ? undefined : (
                        <Button variant="ghost" size="sm" onClick={() => setRevokeTarget(row)}>
                          <Trash2 className="h-3.5 w-3.5" />
                          {t('revoke')}
                        </Button>
                      )
                    }
                  />
                );
              })}
            </DataCardStack>
            <DataTableScroller className="rounded-md border border-border">
              <table className="w-full text-sm">
              <thead className="border-b border-border bg-bg-tertiary text-left text-xs uppercase tracking-wide text-text-tertiary">
                <tr>
                  <th className="px-4 py-3 font-medium">{tCol('name')}</th>
                  <th className="px-4 py-3 font-medium">{tCol('prefix')}</th>
                  <th className="px-4 py-3 font-medium">{tCol('lastUsed')}</th>
                  <th className="px-4 py-3 font-medium">{tCol('created')}</th>
                  <th className="px-4 py-3 font-medium">{tCol('status')}</th>
                  <th className="px-4 py-3 text-right font-medium">{tCol('actions')}</th>
                </tr>
              </thead>
              <tbody>
                {keys.map((row) => {
                  const revoked = row.revokedAt !== null;
                  return (
                    <tr
                      key={row.id}
                      className="border-b border-border last:border-b-0"
                    >
                      <td className="px-4 py-3 text-text-primary">
                        {row.name}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-text-secondary">
                        {row.prefix}…
                      </td>
                      <td
                        className="px-4 py-3 text-text-secondary"
                        title={formatTimestamp(row.lastUsedAt)}
                      >
                        {relativeTime(row.lastUsedAt)}
                      </td>
                      <td
                        className="px-4 py-3 text-text-secondary"
                        title={formatTimestamp(row.createdAt)}
                      >
                        {formatTimestamp(row.createdAt)}
                      </td>
                      <td className="px-4 py-3">
                        {revoked ? (
                          <Badge tone="error" size="sm">
                            {tStatus('revoked')}
                          </Badge>
                        ) : (
                          <Badge tone="success" size="sm">
                            {tStatus('active')}
                          </Badge>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {!revoked && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setRevokeTarget(row)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            {t('revoke')}
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              </table>
            </DataTableScroller>
          </>
        )}
      </CardContent>

      <CreateApiKeyDialog open={createOpen} onOpenChange={handleCreateOpenChange} />
      <RevokeConfirmDialog
        keyToRevoke={revokeTarget}
        onCancel={() => setRevokeTarget(null)}
        onConfirm={handleRevoke}
        busy={revokeBusy}
      />
    </Card>
  );
}
