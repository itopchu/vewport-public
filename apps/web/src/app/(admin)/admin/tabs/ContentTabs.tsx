'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import {
  Eye,
  Film,
  Image as ImageIcon,
  LayoutTemplate,
  Pencil,
  ShieldCheck,
  ShieldOff,
  SquareStack,
  Video,
  type LucideIcon,
} from 'lucide-react';
import { MediaType, type ModerationTargetType } from '@vewport/shared-types';
import {
  listAdminCompositions,
  listAdminDesigns,
  listAdminVideoWalls,
  listAdminMedia,
  listAdminPlaylists,
  listAdminRecordings,
  listAdminScreens,
  type AdminCompositionRow,
  type AdminDesignRow,
  type AdminVideoWallRow,
  type AdminMediaRow,
  type AdminPlaylistRow,
  type AdminRecordingRow,
  type AdminScreenRow,
  type AdminUserSummary,
} from '@/lib/admin-api';
import { useModerationAction } from '@/hooks/useAdmin';
import { Badge } from '@/components/shared/badge';
import { Button } from '@/components/shared/button';
import { Thumbnail } from '@/components/shared/Thumbnail';
import { smallestOptimizedVariantUrl } from '@/components/media/format';
import { TakedownDialog } from '@/components/admin/TakedownDialog';
import { ScreenInspectorPanel } from '@/components/admin/ScreenInspectorPanel';
import {
  AdminContentViewer,
  type AdminViewerKind,
  type AdminViewerTarget,
} from '@/components/admin/viewers/AdminContentViewer';
import { AdminContentTab, type AdminColumn } from './AdminContentTab';

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function formatDuration(seconds: number): string {
  if (seconds <= 0) return '—';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m === 0) return `${s}s`;
  return `${m}m ${s.toString().padStart(2, '0')}s`;
}

function formatDate(iso: string, locale: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(d);
}

function OwnerCell({ owner }: { owner: AdminUserSummary | null }): JSX.Element {
  if (owner === null) return <span className="text-text-tertiary">—</span>;
  return (
    <span title={`${owner.firstName} ${owner.lastName}`}>{owner.email}</span>
  );
}

function OrgCell({ orgName, orgId }: { orgName: string; orgId: string }): JSX.Element {
  return <span title={orgId}>{orgName}</span>;
}

// ------------------------------------------------------------
// Workstream E — shared moderation cells/actions
// ------------------------------------------------------------

/** Dense table thumbnail with a Lucide fallback when no URL exists. */
function ContentThumb({
  src,
  alt,
  fallbackIcon,
}: {
  src: string | null;
  alt: string;
  fallbackIcon: LucideIcon;
}): JSX.Element {
  return (
    <Thumbnail
      src={src}
      alt={alt}
      fallbackIcon={fallbackIcon}
      fallbackIconSize={16}
      className="h-10 w-16 shrink-0 rounded"
      loading="lazy"
    />
  );
}

/** Small "Disabled" pill on a moderated row; the reason rides the title. */
function ModerationDisabledBadge({
  reason,
  testId,
}: {
  reason: string | null;
  testId?: string;
}): JSX.Element {
  const t = useTranslations('admin.moderation');
  return (
    <Badge tone="error" size="xs" title={reason ?? undefined} data-testid={testId}>
      {t('badge.disabled')}
    </Badge>
  );
}

/** Disable / Enable row-action button (icon + label, ghost, dense). */
function ModerationActionButton({
  isDisabled,
  onClick,
  testId,
}: {
  /** Current moderation state of the row (true ⇒ offer "Enable"). */
  isDisabled: boolean;
  onClick: () => void;
  testId?: string;
}): JSX.Element {
  const t = useTranslations('admin.moderation');
  return (
    <Button variant="ghost" size="sm" onClick={onClick} data-testid={testId}>
      {isDisabled ? (
        <ShieldCheck className="h-4 w-4" aria-hidden />
      ) : (
        <ShieldOff className="h-4 w-4" aria-hidden />
      )}
      <span className="text-xs">
        {isDisabled ? t('actions.enable') : t('actions.disable')}
      </span>
    </Button>
  );
}

/** The row a takedown/restore dialog is currently open for. */
interface TakedownState {
  id: string;
  label: string;
  mode: 'disable' | 'enable';
}

/**
 * Dialog state + mutation wiring shared by every moderatable tab. The
 * dialog itself toasts success/error; the mutation invalidates the
 * relevant admin caches (see `useModerationAction`).
 */
function useTakedownDialog(targetType: ModerationTargetType): {
  openFor: (state: TakedownState) => void;
  dialog: JSX.Element;
} {
  const [state, setState] = useState<TakedownState | null>(null);
  const moderation = useModerationAction();

  const dialog = (
    <TakedownDialog
      open={state !== null}
      onOpenChange={(open) => {
        if (!open) setState(null);
      }}
      targetType={targetType}
      targetLabel={state?.label ?? ''}
      mode={state?.mode ?? 'disable'}
      onConfirm={async (reason) => {
        if (state === null) return;
        await moderation.mutateAsync({
          targetType,
          id: state.id,
          mode: state.mode,
          reason,
        });
      }}
    />
  );

  return { openFor: setState, dialog };
}

/**
 * Shared read-only viewer wiring for a content tab. Opens the single
 * {@link AdminContentViewer} for whichever row was clicked; the viewer
 * fetches the matching detail endpoint and renders the item (no editing).
 */
function useAdminViewer(kind: AdminViewerKind): {
  openView: (id: string, label: string) => void;
  dialog: JSX.Element;
} {
  const [target, setTarget] = useState<AdminViewerTarget | null>(null);
  const dialog = (
    <AdminContentViewer
      target={target}
      onOpenChange={(open) => {
        if (!open) setTarget(null);
      }}
    />
  );
  return {
    openView: (id, label) => setTarget({ kind, id, label }),
    dialog,
  };
}

/** The shared "View" row-action button (read-only inspect). */
function ViewButton({
  onClick,
  testId,
}: {
  onClick: () => void;
  testId?: string;
}): JSX.Element {
  return (
    <Button variant="ghost" size="sm" onClick={onClick} data-testid={testId}>
      <Eye className="h-4 w-4" aria-hidden />
      <span className="text-xs">View</span>
    </Button>
  );
}

/**
 * "Edit" row-action that opens the design in the REAL designer inside the
 * admin console (admin-scoped save, no impersonation). Links to the
 * per-org design-editor wrapper; the row's own `organizationId` keys the
 * route so it works from both the global Designs tab and the per-account
 * drill-down.
 */
function EditDesignButton({
  orgId,
  designId,
  testId,
}: {
  orgId: string;
  designId: string;
  testId?: string;
}): JSX.Element {
  return (
    <Button variant="ghost" size="sm" asChild data-testid={testId}>
      <Link href={`/admin/orgs/${orgId}/designs/${designId}`}>
        <Pencil className="h-4 w-4" aria-hidden />
        <span className="text-xs">Edit</span>
      </Link>
    </Button>
  );
}

/**
 * "Edit" row-action that opens the screen-settings form inside the admin
 * console (admin-scoped writes, no impersonation). Links to the per-org
 * screen-editor wrapper, keyed by the row's own `organizationId` so it works
 * from both the global Screens tab and the per-account drill-down.
 */
function EditScreenButton({
  orgId,
  screenId,
  testId,
}: {
  orgId: string;
  screenId: string;
  testId?: string;
}): JSX.Element {
  return (
    <Button variant="ghost" size="sm" asChild data-testid={testId}>
      <Link href={`/admin/orgs/${orgId}/screens/${screenId}`}>
        <Pencil className="h-4 w-4" aria-hidden />
        <span className="text-xs">Edit</span>
      </Link>
    </Button>
  );
}

/**
 * "Edit" row-action that opens the playlist editor inside the admin console
 * (admin-scoped writes, no impersonation). Links to the per-org playlist-editor
 * wrapper, keyed by the row's own `organizationId` so it works from both the
 * global Playlists tab and the per-account drill-down.
 */
function EditPlaylistButton({
  orgId,
  playlistId,
  testId,
}: {
  orgId: string;
  playlistId: string;
  testId?: string;
}): JSX.Element {
  return (
    <Button variant="ghost" size="sm" asChild data-testid={testId}>
      <Link href={`/admin/orgs/${orgId}/playlists/${playlistId}`}>
        <Pencil className="h-4 w-4" aria-hidden />
        <span className="text-xs">Edit</span>
      </Link>
    </Button>
  );
}

/**
 * "Edit" row action opening the per-org admin video-wall-editor wrapper
 * (admin-scoped writes, no impersonation). Keyed by the row's own
 * `organizationId` so it works from the global Video Walls tab and the
 * per-account drill-down alike.
 */
function EditVideoWallButton({
  orgId,
  wallId,
  testId,
}: {
  orgId: string;
  wallId: string;
  testId?: string;
}): JSX.Element {
  return (
    <Button variant="ghost" size="sm" asChild data-testid={testId}>
      <Link href={`/admin/orgs/${orgId}/video-walls/${wallId}`}>
        <Pencil className="h-4 w-4" aria-hidden />
        <span className="text-xs">Edit</span>
      </Link>
    </Button>
  );
}

// ------------------------------------------------------------
// Media
// ------------------------------------------------------------

/** Optional org scope shared by every content tab (the drill-down passes it). */
interface ContentTabProps {
  /** When set, hard-filter the listing to this org and hide the org picker. */
  orgId?: string;
}

export function MediaTab({ orgId }: ContentTabProps = {}): JSX.Element {
  const locale = useLocale();
  const { openFor, dialog } = useTakedownDialog('media');
  const view = useAdminViewer('media');

  const columns: ReadonlyArray<AdminColumn<AdminMediaRow>> = [
    {
      key: 'preview',
      headerKey: 'preview',
      className: 'w-px',
      render: (r) => (
        <ContentThumb
          // A 40×64 row thumbnail never needs the full-res original: prefer
          // the smallest optimized WebP rung the admin list already signs,
          // falling back to the JPEG thumbnail for rows without a manifest
          // (video posters, legacy assets pre-dating the optimizer).
          src={smallestOptimizedVariantUrl(r.optimizedVariants ?? undefined) ?? r.thumbnailUrl}
          alt={r.fileName}
          fallbackIcon={r.mediaType === MediaType.VIDEO ? Film : ImageIcon}
        />
      ),
    },
    {
      key: 'fileName',
      headerKey: 'fileName',
      render: (r) => (
        <div className="flex items-center gap-2">
          <span className="font-medium text-text-primary">{r.fileName}</span>
          {r.disabledAt !== null && (
            <ModerationDisabledBadge
              reason={r.disabledReason}
              testId={`admin-media-disabled-${r.id}`}
            />
          )}
        </div>
      ),
    },
    { key: 'mediaType', headerKey: 'type', render: (r) => r.mediaType },
    {
      key: 'org',
      headerKey: 'org',
      render: (r) => <OrgCell orgName={r.organizationName} orgId={r.organizationId} />,
    },
    { key: 'owner', headerKey: 'owner', render: (r) => <OwnerCell owner={r.owner} /> },
    { key: 'size', headerKey: 'size', render: (r) => formatBytes(r.fileSize) },
    {
      key: 'status',
      headerKey: 'status',
      render: (r) => <span className="text-xs uppercase tracking-wide">{r.status}</span>,
    },
    {
      key: 'createdAt',
      headerKey: 'createdAt',
      render: (r) => <span className="text-text-secondary">{formatDate(r.createdAt, locale)}</span>,
    },
  ];
  return (
    <>
      <AdminContentTab<AdminMediaRow>
        sectionKey="media"
        fetchPage={listAdminMedia}
        columns={columns}
        lockedOrgId={orgId}
        rowActions={(r) => (
          <>
            <ViewButton
              onClick={() => view.openView(r.id, r.fileName)}
              testId={`admin-media-view-${r.id}`}
            />
            <ModerationActionButton
              isDisabled={r.disabledAt !== null}
              onClick={() =>
                openFor({
                  id: r.id,
                  label: r.fileName,
                  mode: r.disabledAt !== null ? 'enable' : 'disable',
                })
              }
              testId={`admin-media-moderate-${r.id}`}
            />
          </>
        )}
      />
      {dialog}
      {view.dialog}
    </>
  );
}

// ------------------------------------------------------------
// Designs
// ------------------------------------------------------------

export function DesignsTab({ orgId }: ContentTabProps = {}): JSX.Element {
  const locale = useLocale();
  const { openFor, dialog } = useTakedownDialog('design');
  const view = useAdminViewer('design');

  const columns: ReadonlyArray<AdminColumn<AdminDesignRow>> = [
    {
      key: 'preview',
      headerKey: 'preview',
      className: 'w-px',
      render: (r) => (
        <ContentThumb src={r.thumbnailUrl} alt={r.name} fallbackIcon={LayoutTemplate} />
      ),
    },
    {
      key: 'name',
      headerKey: 'name',
      render: (r) => (
        <div className="flex items-center gap-2">
          <span className="font-medium text-text-primary">{r.name}</span>
          {r.disabledAt !== null && (
            <ModerationDisabledBadge
              reason={r.disabledReason}
              testId={`admin-designs-disabled-${r.id}`}
            />
          )}
        </div>
      ),
    },
    {
      key: 'org',
      headerKey: 'org',
      render: (r) => <OrgCell orgName={r.organizationName} orgId={r.organizationId} />,
    },
    { key: 'owner', headerKey: 'owner', render: (r) => <OwnerCell owner={r.owner} /> },
    {
      key: 'dims',
      headerKey: 'dimensions',
      render: (r) => (
        <span className="text-text-secondary">
          {r.width}×{r.height}
        </span>
      ),
    },
    {
      key: 'status',
      headerKey: 'status',
      render: (r) => <span className="text-xs uppercase tracking-wide">{r.status}</span>,
    },
    {
      key: 'updatedAt',
      headerKey: 'updatedAt',
      render: (r) => <span className="text-text-secondary">{formatDate(r.updatedAt, locale)}</span>,
    },
  ];
  return (
    <>
      <AdminContentTab<AdminDesignRow>
        sectionKey="designs"
        fetchPage={listAdminDesigns}
        columns={columns}
        lockedOrgId={orgId}
        rowActions={(r) => (
          <>
            <ViewButton
              onClick={() => view.openView(r.id, r.name)}
              testId={`admin-designs-view-${r.id}`}
            />
            <EditDesignButton
              orgId={r.organizationId}
              designId={r.id}
              testId={`admin-designs-edit-${r.id}`}
            />
            <ModerationActionButton
              isDisabled={r.disabledAt !== null}
              onClick={() =>
                openFor({
                  id: r.id,
                  label: r.name,
                  mode: r.disabledAt !== null ? 'enable' : 'disable',
                })
              }
              testId={`admin-designs-moderate-${r.id}`}
            />
          </>
        )}
      />
      {dialog}
      {view.dialog}
    </>
  );
}

// ------------------------------------------------------------
// VideoWalls
// ------------------------------------------------------------

export function VideoWallsTab({ orgId }: ContentTabProps = {}): JSX.Element {
  const t = useTranslations('admin.table');
  const locale = useLocale();
  const view = useAdminViewer('video-wall');
  const columns: ReadonlyArray<AdminColumn<AdminVideoWallRow>> = [
    {
      key: 'name',
      headerKey: 'name',
      render: (r) => <span className="font-medium text-text-primary">{r.name}</span>,
    },
    {
      key: 'org',
      headerKey: 'org',
      render: (r) => <OrgCell orgName={r.organizationName} orgId={r.organizationId} />,
    },
    { key: 'owner', headerKey: 'owner', render: (r) => <OwnerCell owner={r.owner} /> },
    {
      key: 'zones',
      headerKey: 'zones',
      render: (r) => (
        <span className="text-text-secondary" title={t('zonesTooltip', { count: r.zoneCount })}>
          {r.zoneCount}
        </span>
      ),
    },
    {
      key: 'elements',
      headerKey: 'elements',
      render: (r) => <span className="text-text-secondary">{r.elementCount}</span>,
    },
    {
      key: 'tiles',
      headerKey: 'tiles',
      render: (r) => <span className="text-text-secondary">{r.tileCount}</span>,
    },
    {
      key: 'updatedAt',
      headerKey: 'updatedAt',
      render: (r) => <span className="text-text-secondary">{formatDate(r.updatedAt, locale)}</span>,
    },
  ];
  return (
    <>
      <AdminContentTab<AdminVideoWallRow>
        sectionKey="layouts"
        fetchPage={listAdminVideoWalls}
        columns={columns}
        lockedOrgId={orgId}
        rowActions={(r) => (
          <>
            <ViewButton
              onClick={() => view.openView(r.id, r.name)}
              testId={`admin-layouts-view-${r.id}`}
            />
            <EditVideoWallButton
              orgId={r.organizationId}
              wallId={r.id}
              testId={`admin-layouts-edit-${r.id}`}
            />
          </>
        )}
      />
      {view.dialog}
    </>
  );
}

// ------------------------------------------------------------
// Playlists
// ------------------------------------------------------------

export function PlaylistsTab({ orgId }: ContentTabProps = {}): JSX.Element {
  const locale = useLocale();
  const view = useAdminViewer('playlist');
  const columns: ReadonlyArray<AdminColumn<AdminPlaylistRow>> = [
    {
      key: 'name',
      headerKey: 'name',
      render: (r) => <span className="font-medium text-text-primary">{r.name}</span>,
    },
    {
      key: 'org',
      headerKey: 'org',
      render: (r) => <OrgCell orgName={r.organizationName} orgId={r.organizationId} />,
    },
    { key: 'owner', headerKey: 'owner', render: (r) => <OwnerCell owner={r.owner} /> },
    {
      key: 'items',
      headerKey: 'items',
      render: (r) => <span className="text-text-secondary">{r.itemCount}</span>,
    },
    {
      key: 'duration',
      headerKey: 'duration',
      render: (r) => (
        <span className="text-text-secondary">{formatDuration(r.totalDurationSeconds)}</span>
      ),
    },
    {
      key: 'updatedAt',
      headerKey: 'updatedAt',
      render: (r) => <span className="text-text-secondary">{formatDate(r.updatedAt, locale)}</span>,
    },
  ];
  return (
    <>
      <AdminContentTab<AdminPlaylistRow>
        sectionKey="playlists"
        fetchPage={listAdminPlaylists}
        columns={columns}
        lockedOrgId={orgId}
        rowActions={(r) => (
          <>
            <ViewButton
              onClick={() => view.openView(r.id, r.name)}
              testId={`admin-playlists-view-${r.id}`}
            />
            <EditPlaylistButton
              orgId={r.organizationId}
              playlistId={r.id}
              testId={`admin-playlists-edit-${r.id}`}
            />
          </>
        )}
      />
      {view.dialog}
    </>
  );
}

// ------------------------------------------------------------
// Screens — owner is nullable (unclaimed-pool screens have no creator)
// ------------------------------------------------------------

export function ScreensTab({ orgId }: ContentTabProps = {}): JSX.Element {
  const t = useTranslations('admin.table');
  const tModeration = useTranslations('admin.moderation');
  const locale = useLocale();
  const { openFor, dialog } = useTakedownDialog('screen');
  const [inspect, setInspect] = useState<{ id: string; name: string } | null>(null);

  const columns: ReadonlyArray<AdminColumn<AdminScreenRow>> = [
    {
      key: 'name',
      headerKey: 'name',
      render: (r) => (
        <div className="flex flex-col">
          <span className="flex items-center gap-2">
            <span className="font-medium text-text-primary">{r.name}</span>
            {r.moderationDisabledAt !== null && (
              <ModerationDisabledBadge
                reason={r.moderationDisabledReason}
                testId={`admin-screens-disabled-${r.id}`}
              />
            )}
          </span>
          <span className="text-xs text-text-tertiary">{r.slug}</span>
        </div>
      ),
    },
    {
      key: 'org',
      headerKey: 'org',
      render: (r) => <OrgCell orgName={r.organizationName} orgId={r.organizationId} />,
    },
    { key: 'owner', headerKey: 'owner', render: (r) => <OwnerCell owner={r.owner} /> },
    {
      key: 'status',
      headerKey: 'status',
      render: (r) => (
        <div className="flex flex-col">
          <span className="text-xs uppercase tracking-wide">{r.status}</span>
          {!r.enabled ? (
            <span className="text-xs text-text-tertiary">{t('disabled')}</span>
          ) : null}
        </div>
      ),
    },
    {
      key: 'paired',
      headerKey: 'paired',
      render: (r) => (
        <span className={r.paired ? 'text-success' : 'text-text-tertiary'}>
          {r.paired ? t('yes') : t('no')}
        </span>
      ),
    },
    {
      key: 'content',
      headerKey: 'currentContent',
      // Since Phase 7 a screen's normal content always resolves through a
      // Playlist; an emergency override (when set) takes over above it.
      render: (r) => {
        if (r.emergencyOverrideUrl) {
          return <span className="text-warning">{t('emergency')}</span>;
        }
        if (r.currentPlaylistId) {
          return (
            <Link
              href={`/playlists/${r.currentPlaylistId}`}
              className="text-accent-text hover:underline"
            >
              {r.currentPlaylistName ?? t('playlist')}
            </Link>
          );
        }
        return <span className="text-text-tertiary">—</span>;
      },
    },
    {
      key: 'resolution',
      headerKey: 'resolution',
      render: (r) => (
        <span className="text-text-secondary">
          {r.resolutionW}×{r.resolutionH}
        </span>
      ),
    },
    {
      key: 'lastSeen',
      headerKey: 'lastSeen',
      render: (r) => (
        <span className="text-text-secondary">
          {r.lastSeenAt ? formatDate(r.lastSeenAt, locale) : '—'}
        </span>
      ),
    },
  ];
  return (
    <>
      <AdminContentTab<AdminScreenRow>
        sectionKey="screens"
        fetchPage={listAdminScreens}
        columns={columns}
        lockedOrgId={orgId}
        rowActions={(r) => (
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setInspect({ id: r.id, name: r.name })}
              data-testid={`admin-screens-inspect-${r.id}`}
            >
              <Eye className="h-4 w-4" aria-hidden />
              <span className="text-xs">{tModeration('actions.inspect')}</span>
            </Button>
            <EditScreenButton
              orgId={r.organizationId}
              screenId={r.id}
              testId={`admin-screens-edit-${r.id}`}
            />
            <ModerationActionButton
              isDisabled={r.moderationDisabledAt !== null}
              onClick={() =>
                openFor({
                  id: r.id,
                  label: r.name,
                  mode: r.moderationDisabledAt !== null ? 'enable' : 'disable',
                })
              }
              testId={`admin-screens-moderate-${r.id}`}
            />
          </>
        )}
      />
      {dialog}
      {inspect !== null && (
        <ScreenInspectorPanel
          open
          onOpenChange={(open) => {
            if (!open) setInspect(null);
          }}
          screenId={inspect.id}
          screenName={inspect.name}
        />
      )}
    </>
  );
}

// ------------------------------------------------------------
// Compositions (read-only, like Designs)
// ------------------------------------------------------------

export function CompositionsTab({ orgId }: ContentTabProps = {}): JSX.Element {
  const locale = useLocale();
  const view = useAdminViewer('composition');

  const columns: ReadonlyArray<AdminColumn<AdminCompositionRow>> = [
    {
      key: 'name',
      headerKey: 'name',
      render: (r) => (
        <span className="flex items-center gap-2">
          <SquareStack className="h-4 w-4 shrink-0 text-text-tertiary" aria-hidden />
          <span className="font-medium text-text-primary">{r.name}</span>
        </span>
      ),
    },
    {
      key: 'org',
      headerKey: 'org',
      render: (r) => <OrgCell orgName={r.organizationName} orgId={r.organizationId} />,
    },
    { key: 'owner', headerKey: 'owner', render: (r) => <OwnerCell owner={r.owner} /> },
    {
      key: 'placements',
      headerKey: 'items',
      render: (r) => <span className="text-text-secondary">{r.placementCount}</span>,
    },
    {
      key: 'status',
      headerKey: 'status',
      render: (r) => <span className="text-xs uppercase tracking-wide">{r.status}</span>,
    },
    {
      key: 'updatedAt',
      headerKey: 'updatedAt',
      render: (r) => (
        <span className="text-text-secondary">{formatDate(r.updatedAt, locale)}</span>
      ),
    },
  ];
  return (
    <>
      <AdminContentTab<AdminCompositionRow>
        sectionKey="compositions"
        fetchPage={listAdminCompositions}
        columns={columns}
        lockedOrgId={orgId}
        emptyLabel="No compositions found."
        rowActions={(r) => (
          <ViewButton
            onClick={() => view.openView(r.id, r.name)}
            testId={`admin-compositions-view-${r.id}`}
          />
        )}
      />
      {view.dialog}
    </>
  );
}

// ------------------------------------------------------------
// Recordings (read-only, like Media + status/duration)
// ------------------------------------------------------------

export function RecordingsTab({ orgId }: ContentTabProps = {}): JSX.Element {
  const locale = useLocale();
  const view = useAdminViewer('recording');

  const columns: ReadonlyArray<AdminColumn<AdminRecordingRow>> = [
    {
      key: 'name',
      headerKey: 'name',
      render: (r) => (
        <span className="flex items-center gap-2">
          <Video className="h-4 w-4 shrink-0 text-text-tertiary" aria-hidden />
          <span className="font-medium text-text-primary">{r.name}</span>
        </span>
      ),
    },
    {
      key: 'org',
      headerKey: 'org',
      render: (r) => <OrgCell orgName={r.organizationName} orgId={r.organizationId} />,
    },
    { key: 'source', headerKey: 'type', render: (r) => r.sourceType },
    {
      key: 'status',
      headerKey: 'status',
      render: (r) => <span className="text-xs uppercase tracking-wide">{r.status}</span>,
    },
    {
      key: 'duration',
      headerKey: 'duration',
      render: (r) => (
        <span className="text-text-secondary">
          {r.durationSeconds !== null ? formatDuration(r.durationSeconds) : '—'}
        </span>
      ),
    },
    {
      key: 'size',
      headerKey: 'size',
      render: (r) => (
        <span className="text-text-secondary">
          {r.fileSize !== null ? formatBytes(r.fileSize) : '—'}
        </span>
      ),
    },
    {
      key: 'createdAt',
      headerKey: 'createdAt',
      render: (r) => (
        <span className="text-text-secondary">{formatDate(r.createdAt, locale)}</span>
      ),
    },
  ];
  return (
    <>
      <AdminContentTab<AdminRecordingRow>
        sectionKey="recordings"
        fetchPage={listAdminRecordings}
        columns={columns}
        lockedOrgId={orgId}
        emptyLabel="No recordings found."
        rowActions={(r) => (
          <ViewButton
            onClick={() => view.openView(r.id, r.name)}
            testId={`admin-recordings-view-${r.id}`}
          />
        )}
      />
      {view.dialog}
    </>
  );
}
