'use client';

import { useEffect, useMemo, useState } from 'react';
import { notify } from '@/lib/notify';
import { Lock, MonitorPlay } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { OrgRole } from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { ApiError } from '@/lib/api-client';
import { useErrorMessage } from '@/hooks/useErrorMessage';
import { getCurrentOrganization, updateOrganization } from '@/lib/organizations-api';
import { usePlaylistsList } from '@/hooks/usePlaylists';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from '@/components/shared/card';
import { Badge } from '@/components/shared/badge';
import { Select } from '@/components/shared/select';
import { LoadingSpinner } from '@/components/shared/loading-spinner';

/**
 * Org-level schedule-gap default content (ADR 181 follow-up).
 *
 * Picks the playlist a screen falls back to when it would otherwise render
 * NOTHING — no active schedule AND no assigned playlist. The API resolver plays
 * it at tier 2.5 (strictly below an active schedule and an assigned playlist,
 * so it only fills a true gap; it never overrides scheduled/assigned content or
 * a blackout). "None" (the default) keeps the prior blank-on-gap behaviour.
 *
 * OWNER-only: PATCH /v1/organizations/me rejects a non-OWNER 403, so the
 * disabled control here is defence-in-depth. Saves immediately on change
 * (matching the pairing-lock card): a playlist id SETS the default, the empty
 * option CLEARS it (PATCH `{ defaultContentPlaylistId: null }`).
 */
export function DefaultContentCard(): JSX.Element {
  const t = useTranslations('settings.defaultContent');
  const getErrorMessage = useErrorMessage();

  const activeOrgId = useAuthStore((state) => state.activeOrgId);
  const organizations = useAuthStore((state) => state.organizations);
  const activeOrg = organizations.find((o) => o.id === activeOrgId) ?? null;
  const isOwner = activeOrg?.role === OrgRole.OWNER;

  const [selected, setSelected] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const playlistsQuery = usePlaylistsList();
  const playlists = useMemo(
    () =>
      (playlistsQuery.data ?? [])
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name)),
    [playlistsQuery.data],
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    getCurrentOrganization()
      .then((d) => {
        if (cancelled) return;
        setSelected(d.defaultContentPlaylistId ?? '');
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadError(
          error instanceof ApiError ? error.message : getErrorMessage(error),
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeOrgId, getErrorMessage]);

  const handleChange = async (next: string): Promise<void> => {
    if (!isOwner || saving || next === selected) return;
    const previous = selected;
    setSelected(next); // optimistic; revert on failure
    setSaving(true);
    try {
      const updated = await updateOrganization({
        defaultContentPlaylistId: next === '' ? null : next,
      });
      const resolved = updated.defaultContentPlaylistId ?? '';
      setSelected(resolved);
      if (resolved === '') {
        notify.success(t('toastCleared'));
      } else {
        const name =
          playlists.find((p) => p.id === resolved)?.name ?? resolved;
        notify.success(t('toastSet', { name }));
      }
    } catch (error: unknown) {
      setSelected(previous);
      const message =
        error instanceof ApiError ? error.message : getErrorMessage(error);
      notify.error(t('toastFailed', { message }));
    } finally {
      setSaving(false);
    }
  };

  const noPlaylists = !playlistsQuery.isLoading && playlists.length === 0;

  return (
    <Card data-testid="settings-default-content-card" className="lg:col-span-2">
      <CardHeader>
        <div className="flex items-start gap-3">
          <MonitorPlay className="h-6 w-6 shrink-0 text-accent-primary" />
          <div className="min-w-0 flex-1">
            <CardTitle>{t('title')}</CardTitle>
            <CardDescription>{t('description')}</CardDescription>
          </div>
          {!isOwner && (
            <Badge
              tone="neutral"
              size="sm"
              className="shrink-0"
              icon={<Lock className="h-3.5 w-3.5" />}
            >
              {t('ownerOnlyBadge')}
            </Badge>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="flex items-center justify-center py-6">
            <LoadingSpinner size={20} label={t('loading')} />
          </div>
        ) : loadError ? (
          <p className="text-sm text-status-error" role="alert">
            {t('loadError', { message: loadError })}
          </p>
        ) : (
          <div className="space-y-2 rounded-md border border-border bg-bg-elevated p-4">
            <label
              htmlFor="default-content-select"
              className="block text-sm font-medium text-text-primary"
            >
              {t('label')}
            </label>
            <Select
              id="default-content-select"
              value={selected}
              disabled={!isOwner || saving || noPlaylists}
              data-testid="default-content-select"
              onChange={(e) => void handleChange(e.target.value)}
            >
              <option value="">{t('none')}</option>
              {playlists.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
            <p className="text-sm text-text-secondary">
              {noPlaylists ? t('empty') : t('hint')}
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
