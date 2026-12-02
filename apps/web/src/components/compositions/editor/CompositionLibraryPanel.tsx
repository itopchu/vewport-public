'use client';

import { useEffect, useMemo, useState, type DragEvent } from 'react';
import { useTranslations } from 'next-intl';
import {
  ArrowLeftRight,
  BarChart3,
  Bell,
  CalendarDays,
  Clock,
  Code2,
  DoorOpen,
  Hourglass,
  Image as ImageIcon,
  ListOrdered,
  QrCode,
  Radio,
  Rss,
  Shapes,
  Share2,
  Table,
  UtensilsCrossed,
  CloudSun,
} from 'lucide-react';
import {
  ElementType,
  MediaType,
  WIDGET_DESCRIPTORS,
  WIDGET_KINDS,
} from '@vewport/shared-types';
import type {
  MediaAsset,
  PlacementContent,
  WidgetKind,
} from '@vewport/shared-types';
import { Input } from '@/components/shared/input';
import { Button } from '@/components/shared/button';
import { AddStreamDialog } from '@/components/media/AddStreamDialog';
import { smallestOptimizedVariantUrl } from '@/components/media/format';
import { listDesigns } from '@/lib/designs-api';
import { listMedia } from '@/lib/media-api';
import {
  listAdminDesigns,
  listAdminOrgMediaAssets,
} from '@/lib/admin-api';
import { useCompositionEditorStore } from '@/stores/compositionEditorStore';
import { cn } from '@/lib/utils';
import { LIBRARY_DND_MIME, serializePlacementContent } from './library-dnd';
import { useAdminCompositionMediaOrgId } from './AdminCompositionMediaSourceContext';

type Tab = 'designs' | 'media' | 'widgets';

/**
 * The minimal design shape the library renders + drags. Both the tenant
 * `Design` and the admin `AdminDesignRow` are normalised to this so the panel
 * has one type regardless of source.
 */
interface LibraryDesign {
  id: string;
  name: string;
  thumbnailUrl: string | null;
}

/**
 * Icon per widget kind. An exhaustive `Record<WidgetKind, …>` (mirroring the
 * renderer's `WIDGET_RENDERERS` dispatch map) so a newly added widget fails
 * `tsc` here instead of silently shipping a tile without an icon. The tile
 * list itself iterates {@link WIDGET_KINDS}, so it stays in lockstep with the
 * shared-types registry automatically.
 */
const WIDGET_ICONS: Record<WidgetKind, typeof Clock> = {
  [ElementType.WIDGET_CLOCK]: Clock,
  [ElementType.WIDGET_WEATHER]: CloudSun,
  [ElementType.WIDGET_RSS]: Rss,
  [ElementType.WIDGET_QR]: QrCode,
  [ElementType.WIDGET_HTML]: Code2,
  [ElementType.WIDGET_COUNTDOWN]: Hourglass,
  [ElementType.WIDGET_SOCIAL]: Share2,
  [ElementType.WIDGET_TABLE]: Table,
  [ElementType.WIDGET_CALENDAR]: CalendarDays,
  [ElementType.WIDGET_FX]: ArrowLeftRight,
  [ElementType.WIDGET_CHART]: BarChart3,
  [ElementType.WIDGET_QUEUE]: ListOrdered,
  [ElementType.WIDGET_MENU]: UtensilsCrossed,
  [ElementType.WIDGET_ROOM]: DoorOpen,
  [ElementType.WIDGET_BELL]: Bell,
};

/** Library panel — the drag/click source for new placements. */
export function CompositionLibraryPanel(): JSX.Element {
  const t = useTranslations('compositions.editor.library');
  const addPlacement = useCompositionEditorStore((s) => s.addPlacement);
  const hasPlacements = useCompositionEditorStore(
    (s) => s.placements.length > 0,
  );
  // Non-null in the admin console: the library lists THIS org's content via the
  // admin endpoints (admin token, no X-Org-Id) instead of the tenant lists.
  const adminOrgId = useAdminCompositionMediaOrgId();

  const [tab, setTab] = useState<Tab>('designs');
  const [search, setSearch] = useState<string>('');
  const [designs, setDesigns] = useState<LibraryDesign[] | null>(null);
  const [media, setMedia] = useState<MediaAsset[] | null>(null);
  const [streamDialogOpen, setStreamDialogOpen] = useState<boolean>(false);

  useEffect(() => {
    if (tab === 'designs' && designs === null) {
      const designsPromise = adminOrgId
        ? listAdminDesigns({ orgId: adminOrgId, pageSize: 60 }).then((page) =>
            page.data.map((d) => ({
              id: d.id,
              name: d.name,
              thumbnailUrl: d.thumbnailUrl,
            })),
          )
        : listDesigns({ pageSize: 60 }).then((page) =>
            page.data.map((d) => ({
              id: d.id,
              name: d.name,
              thumbnailUrl: d.thumbnailUrl,
            })),
          );
      void designsPromise.then(setDesigns).catch(() => setDesigns([]));
    }
    if (tab === 'media' && media === null) {
      const mediaPromise = adminOrgId
        ? listAdminOrgMediaAssets(adminOrgId, { pageSize: 60 }).then(
            (page) => page.data,
          )
        : listMedia({ pageSize: 60 }).then((page) => page.data);
      void mediaPromise.then(setMedia).catch(() => setMedia([]));
    }
  }, [tab, designs, media, adminOrgId]);

  const tabs: ReadonlyArray<{ id: Tab; label: string }> = [
    { id: 'designs', label: t('tabs.designs') },
    { id: 'media', label: t('tabs.media') },
    { id: 'widgets', label: t('tabs.widgets') },
  ];

  const q = search.trim().toLowerCase();
  const visibleDesigns = useMemo(
    () => (designs ?? []).filter((d) => !q || d.name.toLowerCase().includes(q)),
    [designs, q],
  );
  const visibleMedia = useMemo(
    () =>
      (media ?? []).filter(
        (m) => !q || m.originalName.toLowerCase().includes(q),
      ),
    [media, q],
  );

  const add = (content: PlacementContent, name?: string): void => {
    addPlacement(content, name);
  };

  // A newly created STREAM asset (from AddStreamDialog) is surfaced in the
  // Media list AND dropped straight onto the canvas as an asset-backed
  // `stream` placement — the same shape the Media tab produces for an existing
  // stream. This replaces the old bare-URL `livestream` tab with the
  // asset-backed path (resolved auth, editable connection).
  const handleStreamAdded = (asset: MediaAsset): void => {
    setMedia((prev) => [asset, ...(prev ?? [])]);
    add({ kind: 'stream', mediaAssetId: asset.id }, asset.originalName);
  };

  const onDragStart =
    (content: PlacementContent) =>
    (e: DragEvent): void => {
      e.dataTransfer.setData(LIBRARY_DND_MIME, serializePlacementContent(content));
      e.dataTransfer.effectAllowed = 'copy';
    };

  return (
    <div
      data-tour-id="composition-library"
      className="flex h-full w-52 shrink-0 flex-col border-r border-border bg-bg-secondary sm:w-56"
    >
      <div className="border-b border-border p-2">
        <h2 className="px-1 pb-2 text-xs font-semibold uppercase tracking-wide text-text-tertiary">
          {t('title')}
        </h2>
        <div className="grid grid-cols-2 gap-1" role="tablist" aria-label={t('title')}>
          {tabs.map((tb) => (
            <button
              key={tb.id}
              type="button"
              role="tab"
              aria-selected={tab === tb.id}
              onClick={() => setTab(tb.id)}
              data-testid={`library-tab-${tb.id}`}
              className={cn(
                'rounded px-2 py-1 text-xs font-medium transition-colors',
                tab === tb.id
                  ? 'bg-accent-primary text-[color:var(--accent-on)]'
                  : 'bg-bg-tertiary text-text-secondary hover:text-text-primary',
              )}
            >
              {tb.label}
            </button>
          ))}
        </div>
      </div>

      {(tab === 'designs' || tab === 'media') && (
        <div className="border-b border-border p-2">
          <Input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('searchPlaceholder')}
            className="h-8 text-xs"
            data-testid="library-search"
          />
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto p-2">
        {tab === 'designs' && (
          <LibraryGrid
            loading={designs === null}
            empty={visibleDesigns.length === 0}
            loadingLabel={t('loading')}
            emptyLabel={t('empty')}
          >
            {visibleDesigns.map((d) => {
              const content: PlacementContent = { kind: 'design', designId: d.id };
              return (
                <LibraryItem
                  key={d.id}
                  label={d.name}
                  addAria={t('addAria', { name: d.name })}
                  Icon={Shapes}
                  thumbnailUrl={d.thumbnailUrl}
                  testId={`library-design-${d.id}`}
                  onAdd={() => add(content, d.name)}
                  onDragStart={onDragStart(content)}
                />
              );
            })}
          </LibraryGrid>
        )}

        {tab === 'media' && (
          <div className="space-y-2">
            <Button
              size="sm"
              variant="secondary"
              className="w-full"
              data-testid="library-add-stream"
              onClick={() => setStreamDialogOpen(true)}
            >
              <Radio className="h-3.5 w-3.5" aria-hidden />
              {t('addStream')}
            </Button>
            <LibraryGrid
              loading={media === null}
              empty={visibleMedia.length === 0}
              loadingLabel={t('loading')}
              emptyLabel={t('empty')}
            >
              {visibleMedia.map((m) => {
              // An external STREAM asset becomes a `stream` placement (real
              // <video> + resolved auth); an EMBED asset becomes an `embed`
              // placement (iframe); everything else is a plain `media`
              // placement. Each carries only an id reference so an edit to the
              // saved asset (URL / protocol / auth) propagates.
              const content: PlacementContent =
                m.mediaType === MediaType.STREAM
                  ? { kind: 'stream', mediaAssetId: m.id }
                  : m.mediaType === MediaType.EMBED
                    ? { kind: 'embed', mediaAssetId: m.id, url: m.externalUrl ?? m.url }
                    : { kind: 'media', mediaAssetId: m.id };
              return (
                <LibraryItem
                  key={m.id}
                  label={m.originalName}
                  addAria={t('addAria', { name: m.originalName })}
                  Icon={ImageIcon}
                  // ~110px tile: prefer the smallest optimized WebP rung over
                  // the JPEG thumbnail — falls through to it automatically
                  // for non-image / no-manifest assets.
                  thumbnailUrl={smallestOptimizedVariantUrl(m.optimizedVariants) ?? m.thumbnailUrl}
                  testId={`library-media-${m.id}`}
                  onAdd={() => add(content, m.originalName)}
                  onDragStart={onDragStart(content)}
                />
              );
            })}
            </LibraryGrid>
          </div>
        )}

        {tab === 'widgets' && (
          <div className="grid grid-cols-2 gap-2">
            {WIDGET_KINDS.map((kind) => {
              const descriptor = WIDGET_DESCRIPTORS[kind];
              // Per-widget i18n key derived from the ElementType value
              // ('widget_clock' → 'widget.clock'); the descriptor's English
              // name is the fallback until a locale carries the key.
              const labelKey = `widget.${kind.replace(/^widget_/, '')}`;
              const label = t.has(labelKey) ? t(labelKey) : descriptor.name;
              // Mirror EXACTLY what a design-embedded widget produces: the
              // widgetType is the ElementType value the renderer's
              // WIDGET_RENDERERS dispatch is keyed by, and config starts
              // from the registry default so the widget renders immediately.
              // (The old presets wrote bare types like 'clock' with an empty
              // config — the renderer rejected them as "Widget unavailable".)
              const content: PlacementContent = {
                kind: 'widget',
                widgetType: kind,
                config: { ...descriptor.defaultConfig },
              };
              const Icon = WIDGET_ICONS[kind];
              return (
                <LibraryItem
                  key={kind}
                  label={label}
                  addAria={t('addAria', { name: label })}
                  Icon={Icon}
                  testId={`library-widget-${kind}`}
                  onAdd={() => add(content, label)}
                  onDragStart={onDragStart(content)}
                />
              );
            })}
          </div>
        )}
      </div>

      {/* "Drag onto the canvas" is a lesson, not a permanent label: once the
          composition has a single placement the operator has demonstrably done
          it, so the hint retires instead of occupying panel space forever. It
          returns for the next empty composition, where it is useful again. */}
      {hasPlacements ? null : (
        <p
          className="border-t border-border p-2 text-2xs text-text-tertiary"
          data-testid="composition-library-drag-hint"
        >
          {t('dragHint')}
        </p>
      )}

      <AddStreamDialog
        open={streamDialogOpen}
        onOpenChange={setStreamDialogOpen}
        onAdded={handleStreamAdded}
      />
    </div>
  );
}

function LibraryGrid({
  loading,
  empty,
  loadingLabel,
  emptyLabel,
  children,
}: {
  loading: boolean;
  empty: boolean;
  loadingLabel: string;
  emptyLabel: string;
  children: React.ReactNode;
}): JSX.Element {
  if (loading) {
    return <p className="p-2 text-xs text-text-tertiary">{loadingLabel}</p>;
  }
  if (empty) {
    return <p className="p-2 text-xs text-text-tertiary">{emptyLabel}</p>;
  }
  return <div className="grid grid-cols-2 gap-2">{children}</div>;
}

function LibraryItem({
  label,
  addAria,
  Icon,
  thumbnailUrl,
  testId,
  onAdd,
  onDragStart,
}: {
  label: string;
  addAria: string;
  Icon: typeof Clock;
  thumbnailUrl?: string | null;
  testId: string;
  onAdd: () => void;
  onDragStart: (e: DragEvent) => void;
}): JSX.Element {
  return (
    <button
      type="button"
      draggable
      onDragStart={onDragStart}
      onClick={onAdd}
      aria-label={addAria}
      data-testid={testId}
      className="group flex cursor-grab flex-col items-center gap-1 rounded-md border border-border bg-bg-tertiary p-2 text-center transition-colors hover:border-accent-primary active:cursor-grabbing"
    >
      <span className="flex aspect-video w-full items-center justify-center overflow-hidden rounded bg-bg-primary">
        {thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={thumbnailUrl} alt="" className="h-full w-full object-contain" />
        ) : (
          <Icon className="h-5 w-5 text-text-tertiary" aria-hidden />
        )}
      </span>
      <span className="max-w-full truncate text-2xs text-text-secondary" title={label}>
        {label}
      </span>
    </button>
  );
}
