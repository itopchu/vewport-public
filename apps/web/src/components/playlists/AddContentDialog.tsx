'use client';

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { Check, Plus, Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  MediaAssetStatus,
  MediaType,
  type Composition,
  type Design,
  type MediaAsset,
} from '@vewport/shared-types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { CompositionMiniPreview } from '@/components/compositions/CompositionMiniPreview';
import { DesignPreview } from '@/components/designs/DesignPreview';
import { MediaGrid } from '@/components/media/MediaGrid';
import { flattenMediaPages, useMediaList } from '@/hooks/useMedia';
import { cn } from '@/lib/utils';

type AddContentTab = 'compositions' | 'designs' | 'media';

/** How long the "added ✓" flash stays on a just-clicked card. */
const ADDED_FLASH_MS = 1200;

interface AddContentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The editor's loaded compositions page (auto-wrapped ones excluded upstream). */
  compositions: Composition[];
  /** True when the compositions page was cut at the page size — older rows
   *  exist that the client-side name filter cannot reach. */
  compositionsTruncated: boolean;
  /** The editor's loaded designs page, gap designs excluded upstream. */
  designs: Design[];
  designsTruncated: boolean;
  onAddComposition: (compositionId: string) => void;
  onAddDesign: (designId: string) => void;
  onAddMedia: (asset: MediaAsset) => void;
}

/**
 * Unified "Add content" picker for the playlist editor. One dialog with
 * Compositions / Designs / Media tabs replaces the old flat text-only
 * sidebar lists (no previews, silent 100-row cut). Every entry is a 16:9
 * thumbnail card — compositions render through {@link CompositionMiniPreview},
 * designs through {@link DesignPreview} (server thumbnail → client canvas
 * render fallback), media through the shared {@link MediaGrid} (the designer
 * MediaPickerDialog's asset grid). Clicking a card appends it to the playlist
 * via the editor's existing autosave mutations and flashes a check on the
 * card; the dialog stays open so an operator can build a playlist in one pass.
 *
 * Search: one input filters the active tab. Compositions/designs filter
 * client-side by name over the loaded page (`toLocaleLowerCase('en-US')` for
 * a locale-stable match); media searches server-side through the shared
 * media query. When a loaded page was truncated at the page size, a note
 * says so instead of silently hiding older content (server-side search for
 * compositions/designs is a future enhancement).
 */
export function AddContentDialog({
  open,
  onOpenChange,
  compositions,
  compositionsTruncated,
  designs,
  designsTruncated,
  onAddComposition,
  onAddDesign,
  onAddMedia,
}: AddContentDialogProps): JSX.Element {
  const t = useTranslations('playlists.editor.picker');
  const [tab, setTab] = useState<AddContentTab>('compositions');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  // `kind:id` of the card last clicked — shows the transient ✓ flash.
  const [recentlyAdded, setRecentlyAdded] = useState<string | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  // Reset transient state when the dialog closes so a reopen starts clean.
  useEffect(() => {
    if (!open) {
      setSearch('');
      setDebouncedSearch('');
      setRecentlyAdded(null);
    }
  }, [open]);

  useEffect(() => {
    return (): void => {
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    };
  }, []);

  const flashAdded = (key: string): void => {
    setRecentlyAdded(key);
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    flashTimerRef.current = setTimeout(() => setRecentlyAdded(null), ADDED_FLASH_MS);
  };

  // Locale-stable, case-insensitive name filter over the loaded page.
  const query = search.trim().toLocaleLowerCase('en-US');
  const filteredCompositions = useMemo(
    () =>
      query
        ? compositions.filter((c) =>
            c.name.toLocaleLowerCase('en-US').includes(query),
          )
        : compositions,
    [compositions, query],
  );
  const filteredDesigns = useMemo(
    () =>
      query
        ? designs.filter((d) => d.name.toLocaleLowerCase('en-US').includes(query))
        : designs,
    [designs, query],
  );

  // Media: same cache-backed infinite query the Library + designer picker
  // use (polls while an asset is processing). Only fetch while the dialog
  // is open; images + videos are the playlist-wrappable types.
  const mediaQuery = useMediaList(
    {
      pageSize: 48,
      ...(debouncedSearch ? { search: debouncedSearch } : {}),
    },
    open,
  );
  const mediaAssets = useMemo(() => {
    const all = flattenMediaPages(mediaQuery.data).filter(
      (a) => a.mediaType === MediaType.IMAGE || a.mediaType === MediaType.VIDEO,
    );
    // READY first, then still-processing tiles after them so they read as
    // "incoming" rather than gaps in the grid (selection is gated to READY).
    const ready = all.filter((a) => a.status === MediaAssetStatus.READY);
    const processing = all.filter(
      (a) => a.status === MediaAssetStatus.PROCESSING,
    );
    return [...ready, ...processing];
  }, [mediaQuery.data]);
  const mediaLoading = mediaQuery.isLoading && mediaAssets.length === 0;

  const handlePickMedia = (asset: MediaAsset): void => {
    // Still-processing tiles are shown but not addable.
    if (asset.status !== MediaAssetStatus.READY) return;
    flashAdded('m:' + asset.id);
    onAddMedia(asset);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl" data-testid="playlist-add-content-dialog">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>

        <Tabs.Root
          value={tab}
          onValueChange={(v) => setTab(v as AddContentTab)}
          className="w-full"
        >
          <Tabs.List
            className="mb-3 inline-flex flex-wrap gap-1 rounded-md border border-border bg-bg-tertiary p-1"
            aria-label={t('tabsAriaLabel')}
          >
            <PickerTabTrigger value="compositions" count={filteredCompositions.length}>
              {t('tabs.compositions')}
            </PickerTabTrigger>
            <PickerTabTrigger value="designs" count={filteredDesigns.length}>
              {t('tabs.designs')}
            </PickerTabTrigger>
            <PickerTabTrigger value="media" count={mediaAssets.length}>
              {t('tabs.media')}
            </PickerTabTrigger>
          </Tabs.List>

          <div className="relative mb-3">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-tertiary"
            />
            <Input
              type="search"
              placeholder={t('searchPlaceholder')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
              aria-label={t('searchAria')}
              data-testid="playlist-picker-search"
            />
          </div>

          <Tabs.Content value="compositions" data-testid="playlist-picker-compositions">
            <PickerGrid
              empty={
                compositions.length === 0
                  ? t('empty.compositions')
                  : filteredCompositions.length === 0
                    ? t('noMatches', { query: search.trim() })
                    : null
              }
              truncated={compositionsTruncated}
              truncatedNote={t('truncated', { count: compositions.length })}
            >
              {filteredCompositions.map((c) => (
                <PickerCard
                  key={c.id}
                  name={c.name}
                  addAriaLabel={t('addAria', { name: c.name })}
                  added={recentlyAdded === 'c:' + c.id}
                  testId={'playlist-add-composition-' + c.id}
                  onPick={() => {
                    flashAdded('c:' + c.id);
                    onAddComposition(c.id);
                  }}
                >
                  <CompositionMiniPreview composition={c} />
                </PickerCard>
              ))}
            </PickerGrid>
          </Tabs.Content>

          <Tabs.Content value="designs" data-testid="playlist-picker-designs">
            <PickerGrid
              empty={
                designs.length === 0
                  ? t('empty.designs')
                  : filteredDesigns.length === 0
                    ? t('noMatches', { query: search.trim() })
                    : null
              }
              truncated={designsTruncated}
              truncatedNote={t('truncated', { count: designs.length })}
            >
              {filteredDesigns.map((d) => (
                <PickerCard
                  key={d.id}
                  name={d.name}
                  addAriaLabel={t('addAria', { name: d.name })}
                  added={recentlyAdded === 'd:' + d.id}
                  testId={'playlist-add-design-' + d.id}
                  onPick={() => {
                    flashAdded('d:' + d.id);
                    onAddDesign(d.id);
                  }}
                >
                  <DesignPreview design={d} imgClassName="object-contain" />
                </PickerCard>
              ))}
            </PickerGrid>
          </Tabs.Content>

          <Tabs.Content value="media" data-testid="playlist-picker-media">
            <div className="max-h-[50vh] overflow-y-auto rounded-md border border-border bg-bg-primary">
              {mediaLoading ? (
                <div className="flex items-center justify-center py-12">
                  <LoadingSpinner />
                </div>
              ) : mediaAssets.length === 0 ? (
                <p className="p-8 text-center text-sm text-text-secondary">
                  {debouncedSearch
                    ? t('noMatches', { query: debouncedSearch })
                    : t('empty.media')}
                </p>
              ) : (
                <MediaGrid assets={mediaAssets} onSelect={handlePickMedia} />
              )}
            </div>
          </Tabs.Content>
        </Tabs.Root>

        <DialogFooter>
          <Button
            variant="secondary"
            onClick={() => onOpenChange(false)}
            data-testid="playlist-picker-done"
          >
            {t('done')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface PickerTabTriggerProps {
  value: AddContentTab;
  /** Number of entries currently visible on the tab (post-filter). */
  count: number;
  children: ReactNode;
}

/**
 * Segmented-control tab trigger with a count pill — same visual contract as
 * the Team page / admin console `Tabs.List` so tabbed surfaces read
 * identically across the app.
 */
function PickerTabTrigger({ value, count, children }: PickerTabTriggerProps): JSX.Element {
  return (
    <Tabs.Trigger
      value={value}
      data-testid={'playlist-picker-tab-' + value}
      className={cn(
        'inline-flex items-center gap-2 rounded-sm px-3 py-1.5 text-sm font-medium text-text-secondary transition-colors',
        'hover:text-text-primary',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary-muted',
        'data-[state=active]:bg-bg-secondary data-[state=active]:text-text-primary data-[state=active]:shadow-sm',
      )}
    >
      {children}
      <span className="inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-bg-elevated px-1.5 text-xs font-semibold text-text-secondary">
        {count}
      </span>
    </Tabs.Trigger>
  );
}

interface PickerGridProps {
  /** Empty-state copy; `null` when there are cards to show. */
  empty: string | null;
  /** True when the underlying page was cut at the page size. */
  truncated: boolean;
  truncatedNote: string;
  children: ReactNode;
}

/** Scrollable responsive card grid + the shared empty / truncation states. */
function PickerGrid({ empty, truncated, truncatedNote, children }: PickerGridProps): JSX.Element {
  return (
    <div className="max-h-[50vh] overflow-y-auto rounded-md border border-border bg-bg-primary p-2">
      {empty ? (
        <p className="p-6 text-center text-sm text-text-secondary">{empty}</p>
      ) : (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">{children}</ul>
      )}
      {truncated && (
        <p className="px-1 pb-1 pt-2 text-xs text-text-tertiary">{truncatedNote}</p>
      )}
    </div>
  );
}

interface PickerCardProps {
  name: string;
  addAriaLabel: string;
  /** Shows the transient "added ✓" overlay after a click. */
  added: boolean;
  testId: string;
  onPick: () => void;
  /** The 16:9 visual (mini-preview / design preview). */
  children: ReactNode;
}

/** One 16:9 thumbnail card; the whole card is the add button. */
function PickerCard({
  name,
  addAriaLabel,
  added,
  testId,
  onPick,
  children,
}: PickerCardProps): JSX.Element {
  return (
    <li>
      <button
        type="button"
        onClick={onPick}
        aria-label={addAriaLabel}
        data-testid={testId}
        className="w-full overflow-hidden rounded-md border border-border bg-bg-secondary text-left transition-colors hover:border-accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary-muted"
      >
        <span className="relative block aspect-video overflow-hidden bg-bg-tertiary">
          {children}
          {added && (
            <span
              aria-hidden
              className="absolute inset-0 flex items-center justify-center bg-black/50"
            >
              <Check className="h-5 w-5 text-white" />
            </span>
          )}
        </span>
        <span className="flex items-center justify-between gap-2 px-2 py-1.5">
          <span className="block truncate text-xs text-text-primary">{name}</span>
          <Plus className="h-3.5 w-3.5 flex-none text-accent-primary" aria-hidden />
        </span>
      </button>
    </li>
  );
}
