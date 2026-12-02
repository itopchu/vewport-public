'use client';

/**
 * `/video-walls/[id]` — interactive layout detail view.
 *
 * The drag-and-drop editor lives at `/video-walls/[id]/edit`; this page is
 * the structured-data counterpart: every content window and tile on the
 * layout is rendered as a row the operator can edit in place. Zones expose
 * name + playlist pickers (PATCHes the layout); tiles offer rename, the
 * live status badge, the operator-shows-code pairing dialog, the enabled
 * switch, and remove — the same tile model the editor's inspector uses, so
 * a tile behaves identically whichever surface the operator reaches it from.
 */

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, LayoutGrid, Loader2, PencilLine } from 'lucide-react';
import { notify } from '@/lib/notify';
import type {
  VideoWall,
  Playlist,
  UpdateVideoWallRequest,
  Zone,
} from '@vewport/shared-types';
import { Card, CardContent } from '@/components/shared/card';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import { Label } from '@/components/shared/label';
import { Select } from '@/components/shared/select';
import { VideoWallTilesSection } from '@/components/video-walls/VideoWallTilesSection';
import { useBreadcrumbLabel } from '@/hooks/useBreadcrumbLabel';
import {
  useUpdateVideoWall,
  useVideoWall,
  useVideoWallPlaylists,
  videoWallsKeys,
} from '@/hooks/useVideoWalls';
import { QueryError } from '@/components/shared/query-error';
import { formatErrorMessage } from '@/lib/utils';
import { useAuthStore } from '@/stores/authStore';

interface VideoWallDetailPageProps {
  /** Next hands the dynamic segment as a Promise; accepted for
   *  forward-compat with React 19's `use()` but never read here. */
  params: Promise<{ id: string }>;
}

export default function VideoWallDetailPage(
  _props: VideoWallDetailPageProps,
): JSX.Element {
  const routeParams = useParams<{ id: string }>();
  const id = routeParams?.id ?? '';
  const t = useTranslations('videoWalls.detail');
  const tCommon = useTranslations('common');

  const queryClient = useQueryClient();
  const activeOrgId = useAuthStore((s) => s.activeOrgId);

  const {
    data: layout,
    isLoading: loadingWall,
    isError,
    error: wallError,
    refetch,
  } = useVideoWall(id);
  const { data: playlists = [] } = useVideoWallPlaylists();
  const updateMut = useUpdateVideoWall();

  useBreadcrumbLabel(layout?.name);

  // The detail key is the single source of truth; while the wall loads it
  // is undefined. `loading` is true only on the first fetch (no cached
  // data yet) so a background refetch never flashes the spinner.
  const loading = loadingWall && !layout;

  const load = useCallback((): void => {
    void refetch();
  }, [refetch]);

  /**
   * Optimistically write a new wall snapshot into the detail cache so the
   * row updates instantly, then PATCH it. The mutation's `onSuccess`
   * replaces the cache with the server's authoritative row; on failure we
   * restore the pre-edit snapshot so the UI never drifts from the server.
   * Replacing the whole `zones` array honours the wholesale-replace
   * contract of PATCH /v1/video-walls.
   */
  const patchWall = useCallback(
    async (
      optimistic: VideoWall,
      payload: UpdateVideoWallRequest,
      onError: (err: unknown) => void,
      onSettled?: () => void,
    ): Promise<void> => {
      const key = videoWallsKeys.detail(activeOrgId, optimistic.id);
      const prev = queryClient.getQueryData<VideoWall>(key);
      queryClient.setQueryData<VideoWall>(key, optimistic);
      try {
        await updateMut.mutateAsync({ id: optimistic.id, payload });
        onSettled?.();
      } catch (err: unknown) {
        if (prev) queryClient.setQueryData<VideoWall>(key, prev);
        onError(err);
      }
    },
    [activeOrgId, queryClient, updateMut],
  );

  /**
   * Persist a single zone update. Replaces the whole zones array on the
   * layout so the wholesale-replace contract of PATCH /v1/video-walls is
   * honoured; rolls back on failure so the row never drifts from the
   * server.
   */
  const updateZone = useCallback(
    async (zoneId: string, patch: Partial<Zone>): Promise<void> => {
      if (!layout) return;
      const nextZones = layout.zones.map((z) =>
        z.id === zoneId ? { ...z, ...patch } : z,
      );
      const optimistic: VideoWall = { ...layout, zones: nextZones };
      await patchWall(optimistic, { zones: nextZones }, (err) => {
        notify.error(
          t('toast.zoneUpdateFailed', { error: formatErrorMessage(err) }),
        );
      });
    },
    [layout, patchWall, t],
  );

  if (loading) {
    return (
      <div
        className="flex min-h-[12.5rem] items-center justify-center text-sm text-text-tertiary"
        data-testid="layout-detail-loading"
      >
        <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />
        {t('loading')}
      </div>
    );
  }

  if (isError) {
    return (
      <div className="space-y-4">
        <BackLink />
        <QueryError testId="layout-detail-error" error={wallError} onRetry={() => void load()} />
      </div>
    );
  }

  if (!layout) {
    return (
      <div className="space-y-4">
        <BackLink />
        <Card data-testid="layout-detail-error">
          <CardContent className="flex flex-col items-start gap-3 p-6">
            <p className="text-sm text-status-error">{t('notFound')}</p>
            <Button variant="secondary" size="sm" onClick={() => void load()}>
              {tCommon('retry')}
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6" data-testid="layout-detail">
      <BackLink />

      <header className="flex flex-col gap-4 border-b border-border pb-6 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-2">
          <h1
            className="break-words font-display text-2xl font-bold text-text-primary"
            data-testid="layout-detail-name"
          >
            {layout.name}
          </h1>
          <p className="text-sm text-text-tertiary">{t('subtitle')}</p>
        </div>
        <Link href={`/video-walls/${id}/edit`} className="shrink-0">
          <Button size="sm" data-testid="layout-detail-edit">
            <PencilLine className="h-4 w-4" aria-hidden />
            {t('openEditor')}
          </Button>
        </Link>
      </header>

      <ZonesSection
        zones={layout.zones}
        playlists={playlists}
        onUpdateZone={updateZone}
      />
      <VideoWallTilesSection wallId={layout.id} />
    </div>
  );
}

function BackLink(): JSX.Element {
  const t = useTranslations('videoWalls.detail');
  return (
    <Link
      href="/video-walls"
      className="inline-flex items-center gap-2 text-sm text-text-secondary transition-colors hover:text-text-primary"
      data-testid="layout-detail-back"
    >
      <ArrowLeft className="h-4 w-4" aria-hidden />
      {t('back')}
    </Link>
  );
}

function ZonesSection({
  zones,
  playlists,
  onUpdateZone,
}: {
  zones: Zone[];
  playlists: Playlist[];
  onUpdateZone: (id: string, patch: Partial<Zone>) => Promise<void>;
}): JSX.Element {
  const t = useTranslations('videoWalls.detail');
  return (
    <section className="space-y-3" data-testid="layout-detail-zones-section">
      <h2 className="flex items-center gap-2 font-display text-sm font-semibold uppercase tracking-wide text-text-tertiary">
        <LayoutGrid className="h-4 w-4" aria-hidden />
        {t('zonesTitle', { count: zones.length })}
      </h2>
      {zones.length === 0 ? (
        <Card className="p-6 text-sm text-text-tertiary" data-testid="layout-detail-zones-empty">
          {t('zonesEmpty')}
        </Card>
      ) : (
        <ul className="space-y-3" data-testid="layout-detail-zones">
          {zones.map((zone) => (
            <ZoneRow
              key={zone.id}
              zone={zone}
              playlists={playlists}
              onUpdate={(patch) => onUpdateZone(zone.id, patch)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function ZoneRow({
  zone,
  playlists,
  onUpdate,
}: {
  zone: Zone;
  playlists: Playlist[];
  onUpdate: (patch: Partial<Zone>) => Promise<void>;
}): JSX.Element {
  const t = useTranslations('videoWalls.detail');
  const [name, setName] = useState<string>(zone.name);
  const [saving, setSaving] = useState<boolean>(false);

  useEffect(() => {
    setName(zone.name);
  }, [zone.name]);

  async function commitName(): Promise<void> {
    const next = name.trim();
    if (next.length === 0 || next === zone.name) {
      setName(zone.name);
      return;
    }
    setSaving(true);
    try {
      await onUpdate({ name: next });
    } finally {
      setSaving(false);
    }
  }

  async function commitPlaylist(value: string): Promise<void> {
    setSaving(true);
    try {
      await onUpdate({ playlistId: value.length > 0 ? value : null });
    } finally {
      setSaving(false);
    }
  }

  return (
    <li
      className="rounded-lg border border-border bg-bg-secondary p-4"
      data-testid={`layout-detail-zone-${zone.id}`}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label className="text-xs font-medium text-text-secondary">
            {t('zoneName')}
          </Label>
          <Input
            value={name}
            maxLength={255}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => void commitName()}
            disabled={saving}
            data-testid={`layout-detail-zone-${zone.id}-name`}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs font-medium text-text-secondary">
            {t('zonePlaylist')}
          </Label>
          <Select
            value={zone.playlistId ?? ''}
            onChange={(e) => void commitPlaylist(e.target.value)}
            disabled={saving}
            data-testid={`layout-detail-zone-${zone.id}-playlist`}
          >
            <option value="">{t('zoneNoPlaylist')}</option>
            {playlists.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <p className="mt-3 font-mono text-[0.6875rem] text-text-tertiary">
        {t('rect', {
          x: zone.rect.x,
          y: zone.rect.y,
          w: zone.rect.w,
          h: zone.rect.h,
        })}
      </p>
    </li>
  );
}
