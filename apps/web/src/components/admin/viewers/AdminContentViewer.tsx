'use client';

import Link from 'next/link';
import {
  AlertTriangle,
  Download,
  FileText,
  ImageOff,
  LayoutTemplate,
  ListVideo,
  Music,
  Pencil,
} from 'lucide-react';
import type { UseQueryResult } from '@tanstack/react-query';
import { MediaType } from '@vewport/shared-types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Button } from '@/components/shared/button';
import {
  DataCard,
  DataCardStack,
  DataTableScroller,
} from '@/components/shared/DataCardStack';
import { EmptyState } from '@/components/shared/empty-state';
import { useDateFormatter } from '@/hooks/useDateFormatter';
import { formatErrorMessage } from '@/lib/utils';
import {
  useAdminCompositionDetail,
  useAdminDesignDetail,
  useAdminMediaDetail,
  useAdminPlaylistDetail,
  useAdminRecordingDetail,
  useAdminVideoWallDetail,
} from '@/hooks/useAdmin';
import type {
  AdminCompositionDetail,
  AdminDesignDetail,
  AdminMediaDetail,
  AdminPlaylistDetail,
  AdminRecordingDetail,
  AdminVideoWallDetail,
} from '@/lib/admin-api';
import { AdminResolvedCompositionStage } from './AdminResolvedCompositionStage';
import { AdminDesignViewerBody } from './AdminDesignViewerBody';
import { AdminRecordingViewerBody } from './AdminRecordingViewerBody';
import {
  Field,
  StatusTag,
  ViewerContext,
  ViewerError,
  ViewerLoading,
  formatBytes,
  formatSeconds,
} from './AdminViewerShared';

/** Column headers for the playlist-item table, reused as card field labels. */
const PLAYLIST_COL = {
  position: '#',
  composition: 'Composition',
  duration: 'Duration',
  advance: 'Advance',
} as const;

/**
 * The seven content types a read-only admin viewer can render. `screen` is
 * NOT here — screens reuse the existing {@link ScreenInspectorPanel} directly
 * (it already fetches its own admin snapshot + proof-of-play).
 */
export type AdminViewerKind =
  | 'design'
  | 'composition'
  | 'video-wall'
  | 'playlist'
  | 'media'
  | 'recording';

export interface AdminViewerTarget {
  kind: AdminViewerKind;
  id: string;
  /** Human-readable label for the dialog title fallback. */
  label: string;
}

export interface AdminContentViewerProps {
  /** The item to view, or null when the dialog is closed. */
  target: AdminViewerTarget | null;
  onOpenChange: (open: boolean) => void;
}

const KIND_TITLE: Record<AdminViewerKind, string> = {
  design: 'Design',
  composition: 'Composition',
  'video-wall': 'Video wall',
  playlist: 'Playlist',
  media: 'Media asset',
  recording: 'Recording',
};

/**
 * A single read-only viewer dialog used by every admin listing + the per-org
 * drill-down. It fetches the matching detail endpoint (admin token, never the
 * tenant api) and renders the item:
 *
 *  - design       → off-screen canvas render of `canvasData` (full artboard)
 *  - composition  → the resolved render tree, media already signed
 *  - video-wall   → a scaled schematic of zones / elements
 *  - playlist     → the ordered item list (composition, duration, total)
 *  - media        → the signed asset (img / video / audio / download)
 *  - recording    → HLS playback of the signed URL (or the status)
 *
 * Read-only only: no edit controls. Each body owns its own loading / error /
 * empty states.
 */
export function AdminContentViewer({
  target,
  onOpenChange,
}: AdminContentViewerProps): JSX.Element {
  const open = target !== null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* `sheet` docks this to the bottom of a phone viewport (MOBILE.md §6) —
          a 4xl viewer rendered as a centred modal was a ~366px-wide card
          floating mid-screen. `sm:max-w-4xl` (not `max-w-4xl`) because the
          sheet surface already sets `sm:max-w-lg`, which would otherwise win
          at every pointer breakpoint. */}
      <DialogContent
        variant="sheet"
        className="sm:max-w-4xl"
        data-testid="admin-content-viewer"
      >
        <DialogHeader>
          <DialogTitle>
            {target ? `${KIND_TITLE[target.kind]} — ${target.label}` : ''}
          </DialogTitle>
          <DialogDescription>
            Read-only platform view. No changes are made to the customer&apos;s
            content.
          </DialogDescription>
        </DialogHeader>
        {target ? <ViewerBody target={target} open={open} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function ViewerBody({
  target,
  open,
}: {
  target: AdminViewerTarget;
  open: boolean;
}): JSX.Element {
  switch (target.kind) {
    case 'design':
      return <DesignViewer id={target.id} open={open} />;
    case 'composition':
      return <CompositionViewer id={target.id} open={open} />;
    case 'video-wall':
      return <VideoWallViewer id={target.id} open={open} />;
    case 'playlist':
      return <PlaylistViewer id={target.id} open={open} />;
    case 'media':
      return <MediaViewer id={target.id} open={open} />;
    case 'recording':
      return <RecordingViewer id={target.id} open={open} />;
  }
}

/** Thin wrapper that resolves a detail query into loading / error / body. */
function QueryGate<T>({
  query,
  preview = true,
  children,
}: {
  query: UseQueryResult<T, Error>;
  /**
   * Whether this body opens with a 16:9 preview frame — drives the skeleton
   * shape so the placeholder does not lie about the layout that follows.
   */
  preview?: boolean;
  children: (data: T) => JSX.Element;
}): JSX.Element {
  if (query.isLoading) return <ViewerLoading preview={preview} />;
  if (query.isError || !query.data) {
    return (
      <ViewerError
        message={
          formatErrorMessage(query.error) ||
          'The platform API returned no payload for this item.'
        }
        onRetry={() => void query.refetch()}
      />
    );
  }
  return children(query.data);
}

// ── Design ───────────────────────────────────────────────────────────────

function DesignViewer({ id, open }: { id: string; open: boolean }): JSX.Element {
  const query = useAdminDesignDetail(id, open);
  return (
    <QueryGate<AdminDesignDetail> query={query}>
      {(d) => (
        <div className="flex flex-col gap-4">
          <div className="relative aspect-video w-full overflow-hidden rounded-md border border-border bg-black">
            <AdminDesignViewerBody
              canvasData={d.canvasData}
              width={d.width}
              height={d.height}
            />
          </div>
          <ViewerContext
            organizationId={d.organizationId}
            organizationName={d.organizationName}
            owner={d.owner}
          />
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
            <Field label="Dimensions" value={`${d.width}×${d.height}`} />
            <Field
              label="Status"
              value={<span className="uppercase">{d.status}</span>}
            />
            <Field
              label="Moderation"
              value={
                d.disabledAt !== null ? (
                  <StatusTag tone="error" title={d.disabledReason ?? undefined}>
                    Disabled
                  </StatusTag>
                ) : (
                  <StatusTag tone="success">Live</StatusTag>
                )
              }
            />
          </dl>
          {/* Open the design in the real designer (admin-scoped save). */}
          <div className="flex justify-end">
            <Button variant="secondary" size="sm" asChild>
              <Link
                href={`/admin/orgs/${d.organizationId}/designs/${d.id}`}
                data-testid="admin-design-viewer-edit"
              >
                <Pencil className="h-4 w-4" aria-hidden />
                Edit design
              </Link>
            </Button>
          </div>
        </div>
      )}
    </QueryGate>
  );
}

// ── Composition ──────────────────────────────────────────────────────────

function CompositionViewer({
  id,
  open,
}: {
  id: string;
  open: boolean;
}): JSX.Element {
  const query = useAdminCompositionDetail(id, open);
  return (
    <QueryGate<AdminCompositionDetail> query={query}>
      {(c) => (
        <div className="flex flex-col gap-4">
          {c.resolved && c.resolved.placements.length > 0 ? (
            <div className="relative aspect-video w-full overflow-hidden rounded-md border border-border bg-black">
              <AdminResolvedCompositionStage resolved={c.resolved} />
            </div>
          ) : (
            /* Rendered INSTEAD of the black frame, not inside it — an
               EmptyState absolutely positioned in a 16:9 box clips its own
               copy on a phone. */
            <EmptyState
              icon={c.resolved ? LayoutTemplate : AlertTriangle}
              title={
                c.resolved
                  ? 'Nothing placed on this canvas'
                  : 'Render tree unavailable'
              }
              description={
                c.resolved
                  ? 'This composition has no placements, so a screen playing it shows an empty canvas.'
                  : 'The server could not resolve this composition. A referenced design or media asset may have been removed.'
              }
              testId="admin-composition-viewer-empty"
            />
          )}
          <ViewerContext
            organizationId={c.organizationId}
            organizationName={c.organizationName}
            owner={c.owner}
          />
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
            <Field label="Canvas" value={`${c.canvasW}×${c.canvasH}`} />
            <Field label="Placements" value={String(c.placements.length)} />
            <Field
              label="Status"
              value={<span className="uppercase">{c.status}</span>}
            />
            <Field label="Version" value={`v${c.currentVersion}`} />
          </dl>
          {/* Open the composition in the real editor (admin-scoped save). An
              auto-wrapper composition is agent-managed plumbing, not an
              author-editable layout, so it offers no edit affordance. */}
          {!c.isAuto ? (
            <div className="flex justify-end">
              <Button variant="secondary" size="sm" asChild>
                <Link
                  href={`/admin/orgs/${c.organizationId}/compositions/${c.id}`}
                  data-testid="admin-composition-viewer-edit"
                >
                  <Pencil className="h-4 w-4" aria-hidden />
                  Edit composition
                </Link>
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </QueryGate>
  );
}

// ── Video wall ───────────────────────────────────────────────────────────

function VideoWallViewer({
  id,
  open,
}: {
  id: string;
  open: boolean;
}): JSX.Element {
  const query = useAdminVideoWallDetail(id, open);
  return (
    <QueryGate<AdminVideoWallDetail> query={query}>
      {(w) => <VideoWallSchematic wall={w} />}
    </QueryGate>
  );
}

/**
 * A scaled schematic of the video-wall canvas: each zone and direct element
 * drawn as a labelled rectangle at its proportional position. The
 * zones/elements reference content by id (the JSONB is not a resolved render
 * tree), so this is a structural layout view, not a pixel render — the
 * closest faithful read-only surface for a video wall. Tiles live in their
 * own table (served by the tile routes) and are summarised as a count.
 */
function VideoWallSchematic({
  wall,
}: {
  wall: AdminVideoWallDetail;
}): JSX.Element {
  const { virtualW, virtualH } = wall;
  const pct = (n: number, total: number): string =>
    total > 0 ? `${(n / total) * 100}%` : '0%';
  return (
    <div className="flex flex-col gap-4">
      <div className="relative aspect-video w-full overflow-hidden rounded-md border border-border bg-bg-tertiary">
        <div
          className="absolute inset-0"
          style={{ aspectRatio: `${virtualW} / ${virtualH}` }}
        >
          {wall.zones.map((z) => (
            <div
              key={`zone-${z.id}`}
              className="absolute flex items-center justify-center overflow-hidden bg-[color:var(--tone-info-bg)] text-[color:var(--tone-info-fg)]"
              style={{
                left: pct(z.rect.x, virtualW),
                top: pct(z.rect.y, virtualH),
                width: pct(z.rect.w, virtualW),
                height: pct(z.rect.h, virtualH),
              }}
              title={z.name}
            >
              <span className="truncate px-1 text-3xs font-medium">
                {z.name}
              </span>
            </div>
          ))}
          {wall.elements.map((e) => (
            <div
              key={`el-${e.id}`}
              className="absolute border border-border bg-bg-secondary/60"
              style={{
                left: pct(e.rect.x, virtualW),
                top: pct(e.rect.y, virtualH),
                width: pct(e.rect.w, virtualW),
                height: pct(e.rect.h, virtualH),
              }}
              title={e.kind}
            />
          ))}
        </div>
      </div>
      <ViewerContext
        organizationId={wall.organizationId}
        organizationName={wall.organizationName}
        owner={wall.owner}
      />
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
        <Field label="Canvas" value={`${virtualW}×${virtualH}`} />
        <Field label="Zones" value={String(wall.zones.length)} />
        <Field label="Elements" value={String(wall.elements.length)} />
        <Field label="Tiles" value={String(wall.tileCount)} />
      </dl>
      {/* Open the wall in the real editor (admin-scoped save + the full tile
          model via the admin tile routes; only device pairing stays tenant). */}
      <div className="flex justify-end">
        <Button variant="secondary" size="sm" asChild>
          <Link
            href={`/admin/orgs/${wall.organizationId}/video-walls/${wall.id}`}
            data-testid="admin-video-wall-viewer-edit"
          >
            <Pencil className="h-4 w-4" aria-hidden />
            Edit video wall
          </Link>
        </Button>
      </div>
    </div>
  );
}

// ── Playlist ─────────────────────────────────────────────────────────────

function PlaylistViewer({
  id,
  open,
}: {
  id: string;
  open: boolean;
}): JSX.Element {
  const query = useAdminPlaylistDetail(id, open);
  return (
    <QueryGate<AdminPlaylistDetail> query={query} preview={false}>
      {(p) => (
        <div className="flex flex-col gap-4">
          <ViewerContext
            organizationId={p.organizationId}
            organizationName={p.organizationName}
            owner={p.owner}
          />
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
            <Field label="Items" value={String(p.itemCount)} />
            <Field
              label="Total"
              value={formatSeconds(p.totalDurationSeconds)}
            />
            <Field
              label="Default item"
              value={formatSeconds(p.defaultItemDurationSeconds)}
            />
          </dl>
          {p.items.length === 0 ? (
            <EmptyState
              icon={ListVideo}
              title="No items in this playlist"
              description="Nothing is scheduled to play here, so a screen bound to this playlist falls through to the next content arm."
              testId="admin-playlist-viewer-empty"
            />
          ) : (
            <>
              {/* Touch gets cards, pointer gets the table (DataCardStack's
                  docblock): this table lives inside a dialog that is only
                  ~366px wide at 390px, so `overflow-x-auto` alone put half
                  the columns permanently off-screen. */}
              <DataCardStack data-testid="admin-playlist-item-cards">
                {p.items.map((item) => (
                  <DataCard
                    key={item.id}
                    data-testid={`admin-playlist-item-card-${item.id}`}
                    title={
                      item.compositionName ??
                      (item.compositionId ? 'Untitled' : '—')
                    }
                    subtitle={`${PLAYLIST_COL.position}${item.position + 1}`}
                    fields={[
                      {
                        label: PLAYLIST_COL.duration,
                        value: formatSeconds(item.durationSeconds),
                      },
                      {
                        label: PLAYLIST_COL.advance,
                        value: item.advance?.mode ?? '—',
                      },
                    ]}
                  />
                ))}
              </DataCardStack>
              <DataTableScroller className="rounded-lg border border-border">
                <table className="w-full min-w-[28rem] border-collapse text-sm">
                  <thead className="bg-bg-tertiary text-left text-xs uppercase tracking-wide text-text-secondary">
                    <tr>
                      <th className="w-px px-3 py-2 font-medium">
                        {PLAYLIST_COL.position}
                      </th>
                      <th className="px-3 py-2 font-medium">
                        {PLAYLIST_COL.composition}
                      </th>
                      <th className="px-3 py-2 font-medium">
                        {PLAYLIST_COL.duration}
                      </th>
                      <th className="px-3 py-2 font-medium">
                        {PLAYLIST_COL.advance}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.items.map((item) => (
                      <tr
                        key={item.id}
                        className="border-t border-border align-middle"
                      >
                        <td className="px-3 py-1.5 text-text-tertiary">
                          {item.position + 1}
                        </td>
                        <td className="px-3 py-1.5">
                          {item.compositionName ?? (
                            <span className="text-text-tertiary">
                              {item.compositionId ? 'Untitled' : '—'}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-1.5 text-text-secondary">
                          {formatSeconds(item.durationSeconds)}
                        </td>
                        <td className="px-3 py-1.5 text-xs text-text-tertiary">
                          {item.advance?.mode ?? '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableScroller>
            </>
          )}
        </div>
      )}
    </QueryGate>
  );
}

// ── Media ────────────────────────────────────────────────────────────────

function MediaViewer({ id, open }: { id: string; open: boolean }): JSX.Element {
  const query = useAdminMediaDetail(id, open);
  return (
    <QueryGate<AdminMediaDetail> query={query}>
      {(m) => (
        <div className="flex flex-col gap-4">
          <MediaPreview media={m} />
          <ViewerContext
            organizationId={m.organizationId}
            organizationName={m.organizationName}
            owner={m.owner}
          />
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
            <Field label="Type" value={m.mediaType} />
            <Field label="MIME" value={m.mimeType || '—'} mono />
            <Field label="Size" value={formatBytes(m.fileSize)} />
            {m.width !== null && m.height !== null ? (
              <Field label="Dimensions" value={`${m.width}×${m.height}`} />
            ) : null}
            {m.duration !== null ? (
              <Field label="Duration" value={formatSeconds(m.duration)} />
            ) : null}
            <Field
              label="Moderation"
              value={
                m.disabledAt !== null ? (
                  <StatusTag tone="error" title={m.disabledReason ?? undefined}>
                    Disabled
                  </StatusTag>
                ) : (
                  <StatusTag tone="success">Live</StatusTag>
                )
              }
            />
          </dl>
        </div>
      )}
    </QueryGate>
  );
}

/** Renders the actual asset for the {@link MediaViewer}, by media type. */
function MediaPreview({ media }: { media: AdminMediaDetail }): JSX.Element {
  const src = media.externalUrl ?? media.url;
  const frame =
    'relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-md border border-border bg-black';

  if (media.mediaType === MediaType.IMAGE) {
    return (
      <div className={frame}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={media.url}
          alt={media.originalName}
          className="h-full w-full object-contain"
        />
      </div>
    );
  }
  if (media.mediaType === MediaType.VIDEO) {
    return (
      <div className={frame}>
        <video
          src={media.url}
          controls
          playsInline
          preload="metadata"
          className="h-full w-full"
        />
      </div>
    );
  }
  if (media.mediaType === MediaType.AUDIO) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-md border border-border bg-bg-tertiary p-6">
        <Music className="h-8 w-8 text-text-tertiary" aria-hidden />
        <audio src={media.url} controls className="w-full" />
      </div>
    );
  }
  // document / embed / stream / font — no inline render; offer the asset link.
  // This was a hand-rolled copy of the shared EmptyState (icon + line + CTA);
  // the CTA goes through `footer` because the target is an external signed URL
  // that needs target/rel, which `primaryCta.href` (a next/link) cannot carry.
  const Icon = media.mediaType === MediaType.DOCUMENT ? FileText : ImageOff;
  return (
    <EmptyState
      icon={Icon}
      title="No inline preview"
      description={`${media.mediaType} assets are not rendered in the console. Open the signed asset to inspect it.`}
      testId="admin-media-viewer-no-preview"
      footer={
        <Button variant="secondary" size="sm" asChild>
          <a href={src} target="_blank" rel="noopener noreferrer">
            <Download className="h-4 w-4" aria-hidden />
            Open asset
          </a>
        </Button>
      }
    />
  );
}

// ── Recording ────────────────────────────────────────────────────────────

function RecordingViewer({
  id,
  open,
}: {
  id: string;
  open: boolean;
}): JSX.Element {
  const query = useAdminRecordingDetail(id, open);
  const { formatDateTime } = useDateFormatter();
  return (
    <QueryGate<AdminRecordingDetail> query={query}>
      {(r) => (
        <div className="flex flex-col gap-4">
          <AdminRecordingViewerBody
            status={r.status}
            playbackUrl={r.playbackUrl}
          />
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
            <Field
              label="Organization"
              value={
                <span title={r.organizationId}>{r.organizationName}</span>
              }
            />
            <Field label="Source" value={r.sourceType} />
            <Field
              label="Status"
              value={<span className="uppercase">{r.status}</span>}
            />
            <Field label="Duration" value={formatSeconds(r.durationSeconds)} />
            <Field label="Size" value={formatBytes(r.fileSize)} />
            <Field label="Captured by" value={r.designerUserId} mono />
            <Field label="Started" value={formatDateTime(r.startedAt)} />
            {r.endedAt ? (
              <Field label="Ended" value={formatDateTime(r.endedAt)} />
            ) : null}
          </dl>
        </div>
      )}
    </QueryGate>
  );
}
