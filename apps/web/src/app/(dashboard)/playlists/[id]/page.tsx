'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useParams, useRouter } from 'next/navigation';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  GripVertical,
  Loader2,
  Pencil,
  Play,
  Pause,
  Plus,
  Square,
  Trash2,
} from 'lucide-react';
import { notify } from '@/lib/notify';
import {
  TransitionType,
  type AdvanceMode,
  type Design,
  type MediaAsset,
  type PlaylistItem,
  type PlaylistItemAdvance,
  type ResolvedPlaylist,
  type TransitionConfig,
  type Composition,
} from '@vewport/shared-types';
import { PageHeader } from '@/components/shared/PageHeader';
import { QueryError } from '@/components/shared/query-error';
import { useBreadcrumbLabel } from '@/hooks/useBreadcrumbLabel';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import {
  listDesigns,
  ensureBlankDesign,
  isGapDesign,
} from '@/lib/designs-api';
import { listCompositions } from '@/lib/compositions-api';
import { cn } from '@/lib/utils';
import {
  addPlaylistItem,
  getPlaylist,
  removePlaylistItem,
  reorderPlaylistItems,
  updatePlaylist,
  updatePlaylistItem,
} from '@/lib/playlists-api';
import {
  usePlaylist,
  usePlaylistItems,
  usePlaylistsStore,
} from '@/stores/playlistsStore';
import {
  playlistsKeys,
  usePlaylistDetail,
  useResolvedPlaylist,
} from '@/hooks/usePlaylists';
import { useAuthStore } from '@/stores/authStore';
import { PlaylistPreview } from '@/components/playlists/PlaylistPreview';
import { AddContentDialog } from '@/components/playlists/AddContentDialog';
import { wrapMediaInComposition } from '@/lib/wrap-media-in-composition';
import { useTranslations } from 'next-intl';
import { PlaylistTimeline } from '@/components/playlists/PlaylistTimeline';
import { PlaylistItemThumb } from '@/components/playlists/PlaylistItemThumb';
import { DurationInput } from '@/components/playlists/DurationInput';
import { HelpHint } from '@/components/shared/HelpHint';
import {
  indexResolvedCompositions,
  resolveItemDisplay,
  type PlaylistItemDisplay,
} from '@/components/playlists/item-display';
import {
  MAX_DURATION_SECONDS,
  formatDurationCompact,
} from '@/components/playlists/duration-units';

// Transition options surfaced in the per-item and default selects. The
// label is an i18n key suffix under `playlists.editor.transitions.*`;
// callers resolve it through the editor `t()` so the visible copy is
// localized while the persisted value stays the enum.
const SUPPORTED_TRANSITIONS: { value: TransitionType; labelKey: string }[] = [
  { value: TransitionType.FADE, labelKey: 'fade' },
  { value: TransitionType.DISSOLVE, labelKey: 'dissolve' },
  { value: TransitionType.SLIDE_LEFT, labelKey: 'slideLeft' },
  { value: TransitionType.SLIDE_RIGHT, labelKey: 'slideRight' },
  { value: TransitionType.SLIDE_UP, labelKey: 'slideUp' },
  { value: TransitionType.SLIDE_DOWN, labelKey: 'slideDown' },
  { value: TransitionType.ZOOM_IN, labelKey: 'zoomIn' },
  { value: TransitionType.ZOOM_OUT, labelKey: 'zoomOut' },
  { value: TransitionType.WIPE_LEFT, labelKey: 'wipe' },
  { value: TransitionType.WIPE_RIGHT, labelKey: 'wipeRight' },
  { value: TransitionType.FLIP, labelKey: 'flip' },
];

// Defaults cap for the playlist-level duration. Per-item overrides go
// up to MAX_DURATION_SECONDS (90 days), but the "average slide length"
// for a playlist tops out at 24h.
const MAX_DEFAULT_DURATION_SECONDS = 86_400;

/**
 * Autosave status surfaced in the header. The editor persists every
 * action immediately (no save button); this is the standard "Saving… /
 * All changes saved" affordance so the operator knows their edits stuck.
 */
type SaveState = 'idle' | 'saving' | 'saved' | 'error';

export default function PlaylistEditorPage(): JSX.Element {
  const params = useParams<{ id: string }>();
  const id = params?.id;
  const router = useRouter();
  const t = useTranslations('playlists.editor');

  const playlist = usePlaylist(id);
  const items = usePlaylistItems(id);
  const upsertPlaylist = usePlaylistsStore((s) => s.upsertPlaylist);
  const appendItemToStore = usePlaylistsStore((s) => s.appendItem);
  const updateItemInStore = usePlaylistsStore((s) => s.updateItem);
  const removeItemFromStore = usePlaylistsStore((s) => s.removeItem);
  const reorderInStore = usePlaylistsStore((s) => s.reorderItems);

  // TanStack owns the playlist read — it seeds `playlistsStore`, so the
  // `usePlaylist` / `usePlaylistItems` selectors above resolve from the same
  // snapshot. The designs / compositions pickers stay local state because the
  // editor mutates them directly (add-gap / add-media push new rows in), and
  // a separate effect below loads them once on mount.
  const detailQuery = usePlaylistDetail(id);
  const [pickersLoaded, setPickersLoaded] = useState(false);
  const [pickersError, setPickersError] = useState<string | null>(null);
  const loading = detailQuery.isLoading || !pickersLoaded;
  const error = pickersError;
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [designs, setDesigns] = useState<Design[]>([]);
  const [compositions, setCompositions] = useState<Composition[]>([]);
  // The pickers load one keyset page (pageSize 100); these flags surface a
  // "showing the first N" note in the Add-content dialog instead of the old
  // silent cut. Server-side search for designs/compositions is a future
  // enhancement — media already searches server-side.
  const [designsTruncated, setDesignsTruncated] = useState(false);
  const [compositionsTruncated, setCompositionsTruncated] = useState(false);
  const [addContentOpen, setAddContentOpen] = useState(false);
  // Defaults remain in component state — they still feed each new item
  // and the timeline's fallback duration, but they are no longer a
  // visible "Defaults" section. Name editing is a header inline edit;
  // duration / transition tweaks live as a tiny strip near the items
  // list ("New items use …").
  const [name, setName] = useState('');
  const [defaultDuration, setDefaultDuration] = useState(10);
  const [defaultTransition, setDefaultTransition] = useState<TransitionType>(
    TransitionType.FADE,
  );
  const [defaultTransitionMs, setDefaultTransitionMs] = useState(400);
  const [previewPlaying, setPreviewPlaying] = useState(true);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  // Shared playback clock: a single `currentTime` (seconds from the
  // start of the playlist) drives BOTH the Preview panel and the
  // timeline playhead. While playing, a rAF loop advances it; while
  // scrubbing, the timeline writes it directly. One clock → the two
  // surfaces can never drift apart and there is no read-back race.
  const [currentTime, setCurrentTime] = useState(0);

  // Total length of one playlist cycle, in seconds. Unbounded items
  // fall back to the playlist default — the exact value the timeline
  // strip uses for clip widths — so playhead and clips stay aligned.
  const cycleSeconds = useMemo(() => {
    return items.reduce(
      (acc, it) => acc + (it.durationSecondsOverride ?? defaultDuration),
      0,
    );
  }, [items, defaultDuration]);

  // rAF clock. Runs only while the preview is playing; advancing the
  // shared `currentTime` re-renders the playhead and (via index change)
  // the preview. Wraps at the end of the cycle to loop, matching the
  // preview's own modulo-based looping.
  useEffect(() => {
    if (!previewPlaying || cycleSeconds <= 0) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number): void => {
      const deltaSec = (now - last) / 1000;
      last = now;
      setCurrentTime((prev) => {
        const next = prev + deltaSec;
        return next >= cycleSeconds ? next % cycleSeconds : next;
      });
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return (): void => {
      window.cancelAnimationFrame(raf);
    };
  }, [previewPlaying, cycleSeconds]);

  // Keep the playhead inside the cycle if items shrink/are removed.
  useEffect(() => {
    if (cycleSeconds <= 0) {
      setCurrentTime(0);
    } else {
      setCurrentTime((prev) => (prev > cycleSeconds ? cycleSeconds : prev));
    }
  }, [cycleSeconds]);

  // Scrubbing the timeline takes manual control: jump the clock and
  // pause autoplay. Pressing play afterwards resumes from here ("live"
  // again). This is the controlled-seek contract the brief asks for.
  const handleSeek = useCallback((seconds: number): void => {
    setPreviewPlaying(false);
    setCurrentTime(Math.max(0, seconds));
  }, []);

  // Playback and the edit-selection are intentionally DECOUPLED. The Preview
  // pane and the timeline playhead both follow the shared `currentTime`
  // clock, so the operator always sees what is on screen — but autoplay must
  // NOT touch `selectedItemId`. Previously a rAF-driven effect re-selected the
  // item under the playhead on every clip boundary, which yanked the
  // operator's selection away mid-edit (e.g. while changing a clip's
  // transition the timeline would advance and jump the selection to the next
  // item). `selectedItemId` is now set ONLY by an explicit click on a row or
  // a timeline clip; the timeline's own playhead line shows playback position
  // without stealing focus.

  // Stop: freeze playback AND rewind to the start of the cycle. Pause (the
  // other control) freezes in place so the operator can resume from the same
  // spot; Stop is the explicit "halt and reset to the beginning".
  const handleStop = useCallback((): void => {
    setPreviewPlaying(false);
    setCurrentTime(0);
  }, []);

  // Wrap an autosave mutation with the header status lifecycle: flip to
  // 'saving' on entry, 'saved' on success, 'error' (+ a toast) on
  // failure. `action` is a localized verb (e.g. "Save", "Add") composed
  // into the toast copy. Errors are swallowed here (status + toast are the
  // user-facing feedback); callers that need to roll back optimistic UI
  // re-throw inside `fn` before this catch — none currently do.
  const runMutation = useCallback(
    async (action: string, fn: () => Promise<void>): Promise<void> => {
      setSaveState('saving');
      try {
        await fn();
        setSaveState('saved');
      } catch (err: unknown) {
        setSaveState('error');
        const msg = err instanceof Error ? err.message : String(err);
        notify.error(t('mutationFailed', { action, message: msg }));
      }
    },
    [t],
  );

  // Seed the editable header / defaults fields from the TanStack detail read.
  // `usePlaylistDetail` already upserts the playlist + its items into the
  // store (so the `usePlaylist` / `usePlaylistItems` selectors resolve); this
  // effect copies the same payload into the local controlled-input state. It
  // only runs when a NEW id's data arrives (keyed on `detailData?.id`) so live
  // edits to `name` aren't clobbered by a background refetch of the same row.
  const detailData = detailQuery.data;
  useEffect(() => {
    if (!detailData) return;
    setName(detailData.name);
    setDefaultDuration(detailData.defaults.itemDurationSeconds);
    setDefaultTransition(detailData.defaults.transition.type);
    setDefaultTransitionMs(detailData.defaults.transition.durationMs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailData?.id]);

  // Designs + compositions feed the left-hand pickers. They stay local state
  // because the editor mutates them in place (add-gap appends a blank design,
  // add-media appends a wrapper composition); load them once on mount.
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    setPickersLoaded(false);
    Promise.all([
      listDesigns({ pageSize: 100 }),
      listCompositions({ pageSize: 100 }),
    ])
      .then(([designsPage, compositionsPage]) => {
        if (cancelled) return;
        setDesigns(designsPage.data);
        setDesignsTruncated(designsPage.nextCursor !== null);
        setCompositions(compositionsPage.data);
        setCompositionsTruncated(compositionsPage.nextCursor !== null);
        setPickersError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setPickersError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setPickersLoaded(true);
      });
    return (): void => {
      cancelled = true;
    };
  }, [id]);

  // Re-resolve the playlist any time items or defaults change — the preview
  // panel runs off this shape. TanStack keys the read by org + id; we
  // invalidate it from the item mutations so it refetches after every edit.
  const qc = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);
  const resolvedQuery = useResolvedPlaylist(id, items.length > 0);
  const resolved: ResolvedPlaylist | null = resolvedQuery.data ?? null;
  useEffect(() => {
    if (!id || !orgId || items.length === 0) return;
    void qc.invalidateQueries({
      queryKey: playlistsKeys.resolved(orgId, id),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, orgId, items, defaultDuration, defaultTransition, defaultTransitionMs]);

  // Persist whichever subset of the defaults the caller hands in. Each
  // editor takes a slice of (name | duration | transition | ms) and
  // calls back with the same slice; we resolve missing fields from the
  // current component state so a single field edit doesn't accidentally
  // wipe sibling fields if the user is mid-keystroke elsewhere.
  const persistDefaults = useCallback(
    async (overrides: {
      name?: string;
      defaultDuration?: number;
      defaultTransition?: TransitionType;
      defaultTransitionMs?: number;
    }): Promise<void> => {
      if (!id) return;
      const body = {
        name: overrides.name ?? name,
        defaults: {
          itemDurationSeconds: overrides.defaultDuration ?? defaultDuration,
          transition: {
            type: overrides.defaultTransition ?? defaultTransition,
            durationMs:
              overrides.defaultTransitionMs ?? defaultTransitionMs,
          },
        },
      };
      await runMutation(t('actions.save'), async () => {
        const updated = await updatePlaylist(id, body);
        upsertPlaylist(updated);
      });
    },
    [
      id,
      name,
      defaultDuration,
      defaultTransition,
      defaultTransitionMs,
      upsertPlaylist,
      runMutation,
      t,
    ],
  );

  const handleAddDesign = async (designId: string): Promise<void> => {
    if (!id) return;
    await runMutation(t('actions.add'), async () => {
      const item = await addPlaylistItem(id, { designId });
      appendItemToStore(id, item);
      const fresh = await getPlaylist(id);
      upsertPlaylist(fresh);
    });
  };

  const handleAddComposition = async (compositionId: string): Promise<void> => {
    if (!id) return;
    await runMutation(t('actions.add'), async () => {
      const item = await addPlaylistItem(id, { compositionId });
      appendItemToStore(id, item);
      const fresh = await getPlaylist(id);
      upsertPlaylist(fresh);
    });
  };

  // A playlist item references a Composition, never raw media — so a picked
  // Library asset is first wrapped in a fresh single-placement (full-bleed)
  // Composition, which is then added as the item. Both steps run inside one
  // `runMutation` so a failure in either flips the autosave status + toasts,
  // mirroring every other quick-add. The new composition is also pushed into
  // local `compositions` so the sidebar list immediately shows it for re-use.
  const handleAddMedia = async (asset: MediaAsset): Promise<void> => {
    if (!id) return;
    await runMutation(t('actions.addMedia'), async () => {
      const compositionId = await wrapMediaInComposition(asset);
      const item = await addPlaylistItem(id, { compositionId });
      appendItemToStore(id, item);
      const [fresh, compositionsPage] = await Promise.all([
        getPlaylist(id),
        listCompositions({ pageSize: 100 }),
      ]);
      upsertPlaylist(fresh);
      setCompositions(compositionsPage.data);
    });
  };

  const handleAddGap = async (): Promise<void> => {
    if (!id) return;
    await runMutation(t('actions.addGap'), async () => {
      const blank = await ensureBlankDesign();
      // Make sure the blank design is in our local map so the
      // timeline / list can resolve it for rendering.
      setDesigns((prev) =>
        prev.some((d) => d.id === blank.id) ? prev : [...prev, blank],
      );
      const item = await addPlaylistItem(id, { designId: blank.id });
      appendItemToStore(id, item);
      const fresh = await getPlaylist(id);
      upsertPlaylist(fresh);
    });
  };

  /**
   * Insert a fixed-duration blank-screen item at a specific slot in the
   * timeline. Used by the inter-clip "+ Gap" affordance.
   *
   * Steps, in order:
   *   1. Ensure the org's reusable "blank" design exists (creates one
   *      on the API the first time).
   *   2. Append a new playlist item using that design + the operator-
   *      chosen seconds override so the gap is exactly the requested
   *      length and not the playlist default.
   *   3. Reorder the items so the new gap lands at `insertAtIndex`.
   *
   * Any failure surfaces an alert with the upstream message; we do not
   * try to roll back partial mutations because the operator can fix a
   * stray gap by dragging or deleting it.
   */
  const handleInsertGapAt = useCallback(
    async (insertAtIndex: number, durationSeconds: number): Promise<void> => {
      if (!id) return;
      await runMutation(t('actions.insertGap'), async () => {
        const blank = await ensureBlankDesign();
        setDesigns((prev) =>
          prev.some((d) => d.id === blank.id) ? prev : [...prev, blank],
        );
        const added = await addPlaylistItem(id, {
          designId: blank.id,
          durationSecondsOverride: durationSeconds,
        });
        appendItemToStore(id, added);

        // Re-position the freshly-appended item to the requested slot.
        // `items` is the latest store snapshot from this render, so we
        // append the new id and then move it to the target index.
        const withNew = [...items.map((it) => it.id), added.id];
        const insertIndex = Math.max(0, Math.min(withNew.length - 1, insertAtIndex));
        if (insertIndex !== withNew.length - 1) {
          const reordered = arrayMove(withNew, withNew.length - 1, insertIndex);
          reorderInStore(id, reordered);
          await reorderPlaylistItems(id, reordered);
        }

        const fresh = await getPlaylist(id);
        upsertPlaylist(fresh);
      });
    },
    [id, items, appendItemToStore, reorderInStore, upsertPlaylist, runMutation, t],
  );

  const handleRemove = async (itemId: string): Promise<void> => {
    if (!id) return;
    await runMutation(t('actions.remove'), async () => {
      await removePlaylistItem(id, itemId);
      removeItemFromStore(id, itemId);
      const fresh = await getPlaylist(id);
      upsertPlaylist(fresh);
    });
  };

  const handlePatch = async (
    itemId: string,
    patch: {
      durationSecondsOverride?: number | null;
      transitionOverride?: TransitionConfig | null;
      advance?: PlaylistItemAdvance | null;
    },
  ): Promise<void> => {
    if (!id) return;
    await runMutation(t('actions.update'), async () => {
      const item = await updatePlaylistItem(id, itemId, patch);
      updateItemInStore(id, item);
      const fresh = await getPlaylist(id);
      upsertPlaylist(fresh);
    });
  };

  const handleReorder = async (event: DragEndEvent): Promise<void> => {
    if (!id) return;
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = items.findIndex((x) => x.id === active.id);
    const newIndex = items.findIndex((x) => x.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    const nextOrder = arrayMove(items, oldIndex, newIndex).map((x) => x.id);
    // Optimistic reorder happens first, then persist — keep that order
    // so the drop feels instant and a failed persist only flips status.
    reorderInStore(id, nextOrder);
    await runMutation(t('actions.reorder'), async () => {
      await reorderPlaylistItems(id, nextOrder);
    });
  };

  const designsById = useMemo(() => {
    const m = new Map<string, Design>();
    for (const d of designs) m.set(d.id, d);
    return m;
  }, [designs]);

  // Per-item display data (name + gap flag), sourced from each item's
  // resolved Composition rather than a (now-removed) per-item designId.
  // The resolved payload loads asynchronously, so an item briefly maps to
  // a neutral { name: null, isGap: false } until it arrives — the renderers
  // fall back to a "loading" label without crashing.
  const displayByItemId = useMemo(() => {
    const compositionsById = indexResolvedCompositions(resolved);
    const m = new Map<string, PlaylistItemDisplay>();
    for (const item of items) {
      m.set(item.id, resolveItemDisplay(item, compositionsById, designsById));
    }
    return m;
  }, [items, resolved, designsById]);

  useBreadcrumbLabel(playlist?.name);

  if (loading) {
    return (
      <div>
        <PageHeader title={t('loading')} description="" />
      </div>
    );
  }
  if (detailQuery.isError) {
    return (
      <div className="space-y-4">
        <PageHeader title={t('notFound.title')} description="" />
        <QueryError
          testId="playlist-detail-error"
          error={detailQuery.error}
          onRetry={() => void detailQuery.refetch()}
        />
        <Button variant="secondary" onClick={() => router.push('/playlists')}>
          <ArrowLeft className="h-4 w-4" />
          {t('backToPlaylists')}
        </Button>
      </div>
    );
  }
  if (error || !playlist) {
    return (
      <div>
        <PageHeader
          title={t('notFound.title')}
          description={error ?? t('notFound.description')}
        />
        <Button variant="secondary" onClick={() => router.push('/playlists')}>
          <ArrowLeft className="h-4 w-4" />
          {t('backToPlaylists')}
        </Button>
      </div>
    );
  }

  return (
    <div>
      <PlaylistHeader
        playlist={playlist}
        name={name}
        saveState={saveState}
        onNameChange={setName}
        onCommitName={(next) => {
          if (next.trim() && next.trim() !== playlist.name) {
            void persistDefaults({ name: next.trim() });
          } else if (!next.trim()) {
            // Reject empty rename — restore the canonical name.
            setName(playlist.name);
          }
        }}
        onBack={() => router.push('/playlists')}
      />

      <div className="space-y-6">
        <div className="grid gap-6 xl:grid-cols-[240px_minmax(0,1fr)] 2xl:grid-cols-[240px_minmax(0,1fr)_320px]">
          <section
            data-testid="playlist-design-picker"
            className="rounded-xl border border-border bg-bg-secondary p-4"
          >
            <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-text-tertiary">
              {t('sections.addContent')}
            </h3>
            <p className="mb-3 text-xs text-text-tertiary">{t('picker.hint')}</p>
            {/* One unified picker (Compositions / Designs / Media tabs with
                thumbnails + search) replaces the old flat text-only lists. */}
            <Button
              className="w-full"
              onClick={() => setAddContentOpen(true)}
              data-testid="playlist-add-content-button"
            >
              <Plus className="h-4 w-4" aria-hidden />
              {t('addContent')}
            </Button>
            {/* Insert a timed blank (black screen) between slides. */}
            <button
              type="button"
              onClick={() => void handleAddGap()}
              className="mt-2 flex w-full items-center justify-between rounded-md border border-dashed border-border bg-bg-primary px-3 py-2 text-left text-sm text-text-secondary hover:border-accent-primary hover:text-text-primary max-lg:min-h-11"
              data-testid="playlist-add-gap"
            >
              <span className="block truncate">{t('addGap')}</span>
              <Plus className="h-3.5 w-3.5 flex-none text-accent-primary" />
            </button>
          </section>

          <section data-testid="playlist-items" className="min-w-0 space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <h3 className="text-sm font-semibold uppercase tracking-wide text-text-tertiary">
                {t('sections.items')}
              </h3>
              {/* Compact "New items use …" strip — the only surviving
                  visible affordance for the playlist-level defaults.
                  The bigger "Defaults" card was removed in the
                  2026-05-23 cleanup; the values still drive every new
                  item, but they no longer occupy a labeled section. */}
              <DefaultsInlineStrip
                defaultDuration={defaultDuration}
                defaultTransition={defaultTransition}
                defaultTransitionMs={defaultTransitionMs}
                onChangeDuration={(secs) => {
                  setDefaultDuration(secs);
                  void persistDefaults({ defaultDuration: secs });
                }}
                onChangeTransition={(type) => {
                  setDefaultTransition(type);
                  void persistDefaults({ defaultTransition: type });
                }}
                onChangeTransitionMs={(ms) => {
                  setDefaultTransitionMs(ms);
                  void persistDefaults({ defaultTransitionMs: ms });
                }}
              />
            </div>
            {items.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-text-secondary">
                {t('emptyItems')}
              </div>
            ) : (
              <ItemsList
                items={items}
                displayByItemId={displayByItemId}
                playlistDefaultDuration={defaultDuration}
                selectedId={selectedItemId}
                onSelect={setSelectedItemId}
                onReorder={(e) => void handleReorder(e)}
                onPatch={(id2, patch) => void handlePatch(id2, patch)}
                onRemove={(id2) => void handleRemove(id2)}
              />
            )}
          </section>

          <section
            data-testid="playlist-preview-panel"
            className="rounded-xl border border-border bg-bg-secondary p-4 xl:col-span-2 2xl:col-span-1"
          >
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold uppercase tracking-wide text-text-tertiary">
                {t('sections.preview')}
              </h3>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setPreviewPlaying((p) => !p)}
                  className="rounded-md border border-border bg-bg-primary p-1.5 hover:border-accent-primary"
                  data-testid={previewPlaying ? 'playlist-preview-pause' : 'playlist-preview-play'}
                  title={previewPlaying ? t('preview.pause') : t('preview.play')}
                  aria-label={previewPlaying ? t('preview.pause') : t('preview.play')}
                >
                  {previewPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={handleStop}
                  disabled={!previewPlaying && currentTime === 0}
                  className="rounded-md border border-border bg-bg-primary p-1.5 hover:border-accent-primary disabled:cursor-default disabled:opacity-40 disabled:hover:border-border"
                  data-testid="playlist-preview-stop"
                  title={t('preview.stop')}
                  aria-label={t('preview.stop')}
                >
                  <Square className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            <PlaylistPreview
              playlist={resolved}
              playing={previewPlaying}
              currentTime={currentTime}
            />
          </section>
        </div>

        {items.length > 0 && (
          <section data-testid="playlist-timeline" className="space-y-2">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-text-tertiary">
              {t('sections.timeline')}
            </h3>
            {/* Full-width strip: proportional clips on a time axis.
                Drag the grip to reorder, drag a clip's right edge to
                set its duration, click to select it for precise
                transition / duration editing in the Items list above.
                Inter-clip "+ Gap" splitters insert a fixed-duration
                blank between two items without forcing the operator
                back to the list view. */}
            <PlaylistTimeline
              items={items}
              displayByItemId={displayByItemId}
              playlistDefaultDuration={defaultDuration}
              selectedId={selectedItemId}
              onSelect={setSelectedItemId}
              onReorder={(e) => void handleReorder(e)}
              onPatch={(id2, patch) => void handlePatch(id2, patch)}
              currentTime={currentTime}
              onSeek={handleSeek}
              onInsertGap={(idx, secs) => void handleInsertGapAt(idx, secs)}
            />
          </section>
        )}
      </div>

      <AddContentDialog
        open={addContentOpen}
        onOpenChange={setAddContentOpen}
        compositions={compositions}
        compositionsTruncated={compositionsTruncated}
        designs={designs.filter((d) => !isGapDesign(d))}
        designsTruncated={designsTruncated}
        onAddComposition={(cid) => void handleAddComposition(cid)}
        onAddDesign={(did) => void handleAddDesign(did)}
        onAddMedia={(asset) => void handleAddMedia(asset)}
      />
    </div>
  );
}

/**
 * Page header for the editor — replaces the generic `PageHeader` so the
 * playlist name can be edited inline (click the title, type, Enter).
 * The Defaults section was removed in the 2026-05-23 cleanup, so name
 * editing needed a new home; the header is the most discoverable spot
 * and matches how Designs / Screens handle the same affordance.
 */
function PlaylistHeader({
  playlist,
  name,
  saveState,
  onNameChange,
  onCommitName,
  onBack,
}: {
  playlist: { id: string; name: string; itemCount: number; totalDurationSeconds: number };
  name: string;
  saveState: SaveState;
  onNameChange: (next: string) => void;
  onCommitName: (next: string) => void;
  onBack: () => void;
}): JSX.Element {
  const t = useTranslations('playlists.editor');
  const [editing, setEditing] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  const commit = (): void => {
    onCommitName(name);
    setEditing(false);
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onNameChange(playlist.name);
      setEditing(false);
    }
  };

  const description = t('headerDescription', {
    count: playlist.itemCount,
    duration: formatDurationCompact(playlist.totalDurationSeconds),
  });

  return (
    <div className="mb-6 flex flex-col gap-4 border-b border-border pb-6 lg:flex-row lg:items-center lg:justify-between">
      <div className="min-w-0">
        {editing ? (
          <Input
            ref={inputRef}
            value={name}
            onChange={(e) => onNameChange(e.target.value)}
            onBlur={commit}
            onKeyDown={onKey}
            className="h-10 max-w-md text-2xl font-bold"
            data-testid="playlist-name-input"
            aria-label={t('name.fieldAria')}
          />
        ) : (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="group inline-flex items-center gap-2 rounded-md text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary max-lg:min-h-11"
            data-testid="playlist-name-edit-trigger"
            aria-label={t('name.renameAria')}
          >
            <h1 className="font-display text-2xl font-bold text-text-primary">
              {name || playlist.name}
            </h1>
            <Pencil
              className="h-4 w-4 text-text-tertiary opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
              aria-hidden
            />
          </button>
        )}
        <p className="mt-1 text-sm text-text-secondary">{description}</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SaveStatus state={saveState} />
        <Button variant="secondary" onClick={onBack}>
          <ArrowLeft className="h-4 w-4" />
          {t('back')}
        </Button>
      </div>
    </div>
  );
}

/**
 * Subtle autosave affordance shown beside Back. The editor saves every
 * action immediately, so there is no save button — this is the only
 * signal that an edit persisted. Stays out of the way at rest (idle =
 * nothing rendered) and uses a polite live region so the state change is
 * announced without stealing focus.
 */
function SaveStatus({ state }: { state: SaveState }): JSX.Element | null {
  const t = useTranslations('playlists.editor.save');
  if (state === 'idle') return null;
  const tone =
    state === 'error' ? 'text-status-error' : 'text-text-tertiary';
  return (
    <span
      role="status"
      aria-live="polite"
      data-testid="playlist-save-status"
      data-state={state}
      className={cn('inline-flex items-center gap-1.5 text-xs', tone)}
    >
      {state === 'saving' && (
        <>
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          {t('saving')}
        </>
      )}
      {state === 'saved' && (
        <>
          <Check className="h-3.5 w-3.5 text-status-success" aria-hidden />
          {t('saved')}
        </>
      )}
      {state === 'error' && <>{t('error')}</>}
    </span>
  );
}

/**
 * Compact "New items use …" strip. Replaces the old "Defaults" card so
 * the values are still tweakable but no longer dominate the page.
 *
 * Editing any field commits immediately — there is no save button, no
 * blur trap. Duration uses the unit-aware DurationInput; transition
 * uses a tiny native select followed by an "in N ms" stub.
 */
function DefaultsInlineStrip({
  defaultDuration,
  defaultTransition,
  defaultTransitionMs,
  onChangeDuration,
  onChangeTransition,
  onChangeTransitionMs,
}: {
  defaultDuration: number;
  defaultTransition: TransitionType;
  defaultTransitionMs: number;
  onChangeDuration: (seconds: number) => void;
  onChangeTransition: (type: TransitionType) => void;
  onChangeTransitionMs: (ms: number) => void;
}): JSX.Element {
  const t = useTranslations('playlists.editor');
  return (
    <div
      data-testid="playlist-defaults-strip"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-text-tertiary"
    >
      <span className="text-text-tertiary">{t('defaults.newItemsUse')}</span>
      <label
        className="inline-flex items-center gap-1.5"
        aria-label={t('defaults.durationAria')}
      >
        <DurationInput
          valueSeconds={Math.min(defaultDuration, MAX_DEFAULT_DURATION_SECONDS)}
          onCommit={(next) => {
            if (next === null) return;
            const capped = Math.min(next, MAX_DEFAULT_DURATION_SECONDS);
            onChangeDuration(capped);
          }}
          testId="playlist-default-duration"
          ariaLabel={t('defaults.durationFieldAria')}
          compact
        />
      </label>
      <span className="text-text-tertiary">{t('defaults.and')}</span>
      <select
        value={defaultTransition}
        onChange={(e) => onChangeTransition(e.target.value as TransitionType)}
        className="h-7 rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-secondary max-lg:min-h-11"
        data-testid="playlist-default-transition"
        aria-label={t('defaults.transitionAria')}
      >
        {SUPPORTED_TRANSITIONS.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {t('transitions.' + opt.labelKey)}
          </option>
        ))}
      </select>
      <label
        className="inline-flex items-center gap-1"
        aria-label={t('defaults.transitionMsAria')}
      >
        <span>{t('defaults.in')}</span>
        <Input
          type="number"
          min={100}
          max={2000}
          step={50}
          value={defaultTransitionMs}
          onChange={(e) => {
            const v = Math.max(100, Math.min(2000, Number(e.target.value)));
            onChangeTransitionMs(v);
          }}
          className="h-7 w-16 text-xs"
          data-testid="playlist-default-transition-ms"
        />
        <span>{t('defaults.ms')}</span>
      </label>
    </div>
  );
}

function ItemsList({
  items,
  displayByItemId,
  playlistDefaultDuration,
  selectedId,
  onSelect,
  onReorder,
  onPatch,
  onRemove,
}: {
  items: PlaylistItem[];
  displayByItemId: Map<string, PlaylistItemDisplay>;
  playlistDefaultDuration: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onReorder: (event: DragEndEvent) => void;
  onPatch: (
    id: string,
    patch: {
      durationSecondsOverride?: number | null;
      transitionOverride?: TransitionConfig | null;
      advance?: PlaylistItemAdvance | null;
    },
  ) => void;
  onRemove: (id: string) => void;
}): JSX.Element {
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const ids = useMemo(() => items.map((x) => x.id), [items]);
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onReorder}>
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <ul className="space-y-2">
          {items.map((item) => (
            <ItemRow
              key={item.id}
              item={item}
              display={displayByItemId.get(item.id) ?? { name: null, isGap: false, hasVideo: null, composition: null }}
              playlistDefaultDuration={playlistDefaultDuration}
              selected={item.id === selectedId}
              onSelect={onSelect}
              onPatch={onPatch}
              onRemove={onRemove}
            />
          ))}
        </ul>
      </SortableContext>
    </DndContext>
  );
}

function ItemRow({
  item,
  display,
  playlistDefaultDuration,
  selected,
  onSelect,
  onPatch,
  onRemove,
}: {
  item: PlaylistItem;
  display: PlaylistItemDisplay;
  playlistDefaultDuration: number;
  selected: boolean;
  onSelect: (id: string) => void;
  onPatch: (
    id: string,
    patch: {
      durationSecondsOverride?: number | null;
      transitionOverride?: TransitionConfig | null;
      advance?: PlaylistItemAdvance | null;
    },
  ) => void;
  onRemove: (id: string) => void;
}): JSX.Element {
  const t = useTranslations('playlists.editor');
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: item.id });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  const transitionValue = item.transitionOverride?.type ?? '';

  // Per-item Advance conditions are video-only (onEnd / replays / max-time all
  // hinge on a video `ended` event), so the control is offered ONLY for items
  // whose composition contains a video — and even then only when the row is
  // selected/expanded. A typical image/design row therefore shows no Advance
  // affordance at all (Hick's Law: fewer choices on the default scan path).
  const showAdvance = display.hasVideo === true;

  return (
    <li
      ref={setNodeRef}
      style={style}
      onClick={() => onSelect(item.id)}
      className={cn(
        'group flex flex-col rounded-md border transition-colors',
        selected
          ? 'border-accent-primary bg-bg-secondary ring-1 ring-accent-primary-muted'
          : 'border-border bg-bg-primary hover:border-accent-primary/40',
      )}
      data-testid={'playlist-item-' + item.id}
    >
      {/* Default row, one line: drag · index · thumbnail · name · duration ·
          transition · (advance toggle) · remove. The duration unit suffix and
          the transition option value are self-labelling, so the old "Duration"
          / "Transition" text labels are dropped to cut clutter. */}
      {/* `max-lg:flex-wrap` + the `lg:contents` group below give this row a
          second line on touch. Its fixed controls sum to ~549px against ~356px
          of usable width at 390px, so as one line it forced the whole PAGE into
          horizontal overflow — and the 44px floors the drag/remove buttons need
          made that worse, not better. Below `lg` the duration and transition
          selects drop to their own line.
          ⚠ The wrap MUST stay `max-lg:` — the items column is only ~406px even
          at 1440, so an unqualified `flex-wrap` also wraps the desktop row and
          grows it from 58px to 104px. At `lg` the group is `display: contents`,
          so the desktop row is unchanged. */}
      <div className="flex items-center gap-2.5 p-2 max-lg:flex-wrap">
        <button
          type="button"
          {...attributes}
          {...listeners}
          onClick={(e) => e.stopPropagation()}
          // Visible by default, hover-gated only where a pointer exists. Writing
          // `opacity-0` first is how these become unreachable on touch — the
          // handle was invisible AND untappable on a phone (MOBILE.md §3).
          className="flex h-9 w-5 flex-none cursor-grab items-center justify-center rounded text-text-tertiary transition-opacity hover:text-text-primary focus-visible:opacity-100 max-lg:h-11 max-lg:w-11 max-lg:opacity-100 lg:opacity-0 lg:group-hover:opacity-100"
          aria-label={t('item.dragAria')}
          data-testid={'playlist-item-drag-' + item.id}
        >
          <GripVertical className="h-4 w-4" />
        </button>
        <span className="w-5 flex-none text-center font-mono text-xs text-text-tertiary">
          {item.position + 1}
        </span>
        <PlaylistItemThumb
          composition={display.composition}
          isGap={display.isGap}
          className="h-10 w-[4.4375rem]"
        />
        <div
          className="min-w-0 flex-1 truncate text-sm font-medium text-text-primary"
          title={display.name ?? undefined}
        >
          {display.isGap ? (
            <span className="inline-flex items-center gap-1.5 text-text-secondary">
              {t('item.gap')}
              <span className="text-text-tertiary">{t('item.gapBlankScreen')}</span>
            </span>
          ) : (
            display.name ?? (
              <span className="italic text-text-tertiary">{t('item.loading')}</span>
            )
          )}
        </div>
        {/* Duration — unit-aware (s/min/hr/day); clearing commits null =
            "use playlist default". This is the SINGLE authoritative play-length
            for the item: the resolver uses it as the duration / safety-net /
            max-time cap, so editing it always takes effect, including for video. */}
        <div className="flex items-center gap-2.5 max-lg:order-last max-lg:w-full lg:contents">
        <DurationInput
          valueSeconds={item.durationSecondsOverride}
          placeholderSeconds={playlistDefaultDuration}
          onCommit={(next) => {
            if (next === null) {
              onPatch(item.id, { durationSecondsOverride: null });
            } else {
              const clamped = Math.min(next, MAX_DURATION_SECONDS);
              onPatch(item.id, { durationSecondsOverride: clamped });
            }
          }}
          testId={'playlist-item-duration-' + item.id}
          ariaLabel={t('item.durationAria')}
          compact
        />
        <select
          value={transitionValue}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => {
            const value = e.target.value;
            if (value === '') {
              onPatch(item.id, { transitionOverride: null });
            } else {
              onPatch(item.id, {
                transitionOverride: {
                  type: value as TransitionType,
                  durationMs: item.transitionOverride?.durationMs ?? 400,
                },
              });
            }
          }}
          className="h-7 flex-none rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-secondary max-lg:min-h-11"
          data-testid={'playlist-item-transition-' + item.id}
          aria-label={t('item.transitionAria')}
        >
          <option value="">{t('item.sameAsPlaylist')}</option>
          {SUPPORTED_TRANSITIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {t('transitions.' + opt.labelKey)}
            </option>
          ))}
        </select>
        </div>
        {showAdvance ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelect(item.id);
            }}
            className="flex h-9 w-9 flex-none items-center justify-center rounded-md text-text-tertiary hover:bg-bg-tertiary hover:text-text-primary"
            aria-label={t('item.advanceToggleAria')}
            aria-expanded={selected}
            data-testid={'playlist-item-advance-toggle-' + item.id}
          >
            <ChevronDown
              className={cn('h-4 w-4 transition-transform', selected && '-rotate-180')}
              aria-hidden
            />
          </button>
        ) : (
          // Keep the right edge aligned across video / non-video rows.
          <span className="w-9 flex-none" aria-hidden />
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onRemove(item.id);
          }}
          // Same reveal idiom as the drag handle above: "Remove item" was
          // `opacity-0` behind `group-hover`, so on a phone the only way to
          // delete a playlist item did not exist (MOBILE.md §3).
          className="flex h-9 w-9 flex-none items-center justify-center rounded-md text-text-tertiary transition hover:bg-bg-tertiary hover:text-status-error focus-visible:opacity-100 max-lg:h-11 max-lg:w-11 max-lg:opacity-100 lg:opacity-0 lg:group-hover:opacity-100"
          title={t('item.removeAria')}
          aria-label={t('item.removeAria')}
          data-testid={'playlist-item-remove-' + item.id}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
      {/* Advance conditions (video-only), revealed only while the row is
          selected. Indented to align under the name. */}
      {selected && showAdvance && (
        <div
          className="border-t border-border px-2 pb-3 pl-[5.25rem] pt-3"
          onClick={(e) => e.stopPropagation()}
        >
          <AdvanceControl item={item} onPatch={onPatch} />
        </div>
      )}
    </li>
  );
}

// Advance-mode options. `labelKey` resolves under `playlists.advance.modes.*`
// via the editor `t()`; the persisted value remains the AdvanceMode union.
const ADVANCE_MODE_LABELS: { value: AdvanceMode; labelKey: string }[] = [
  { value: 'duration', labelKey: 'duration' },
  { value: 'onEnd', labelKey: 'onEnd' },
  { value: 'replays', labelKey: 'replays' },
  { value: 'maxTimeOrReplays', labelKey: 'maxTimeOrReplays' },
];

/**
 * Per-item "Advance" control (PLAYLIST ADVANCE CONDITIONS). The item's row
 * Duration is now the SINGLE source of the play length / safety-net / max-time
 * cap, so this control only chooses WHEN to advance early — it carries no
 * duration of its own:
 *  - duration         → advance on the row Duration (clears the policy, null);
 *  - onEnd            → advance when the video ends (row Duration = safety net);
 *  - replays          → advance after the video replays N times;
 *  - maxTimeOrReplays → advance at the row Duration OR after N replays.
 *
 * Rendered only for video items (the caller gates on `display.hasVideo`) and
 * only while the row is expanded, so a non-video row never sees it. Removing
 * the old per-mode duration / max-time inputs is what fixes "video duration
 * selection doesn't work": there is now exactly one duration field (the row's),
 * and it always wins.
 */
function AdvanceControl({
  item,
  onPatch,
}: {
  item: PlaylistItem;
  onPatch: (
    id: string,
    patch: { advance?: PlaylistItemAdvance | null },
  ) => void;
}): JSX.Element {
  const tHelp = useTranslations('help');
  const t = useTranslations('playlists.advance');
  const advance = item.advance;
  // `null` advance presents as the "Duration" mode (the legacy default).
  const mode: AdvanceMode = advance?.mode ?? 'duration';
  const replaysValue =
    advance && (advance.mode === 'replays' || advance.mode === 'maxTimeOrReplays')
      ? advance.replays ?? 1
      : 1;

  const handleModeChange = (next: AdvanceMode): void => {
    // None of the policies carry a duration anymore — the resolver derives the
    // cap from the item's durationSecondsOverride (or the playlist default), so
    // we persist only the mode (+ replay count where it applies).
    if (next === 'duration') {
      onPatch(item.id, { advance: null });
      return;
    }
    if (next === 'onEnd') {
      onPatch(item.id, { advance: { mode: 'onEnd' } });
      return;
    }
    if (next === 'replays') {
      onPatch(item.id, { advance: { mode: 'replays', replays: replaysValue } });
      return;
    }
    onPatch(item.id, {
      advance: { mode: 'maxTimeOrReplays', replays: replaysValue },
    });
  };

  return (
    <div className="flex flex-col gap-2" data-testid={'playlist-item-advance-' + item.id}>
      <div className="flex items-center gap-1.5">
        <span className="text-xs font-semibold uppercase tracking-wide text-text-tertiary">
          {t('label')}
        </span>
        <HelpHint
          testId={'playlist-item-advance-help-' + item.id}
          label={tHelp('hints.playlistAdvance.label')}
          title={tHelp('hints.playlistAdvance.title')}
          text={tHelp('hints.playlistAdvance.body')}
          learnMoreHref="/help#playlists"
          learnMoreLabel={tHelp('learnMore')}
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex items-center gap-1.5 text-xs text-text-secondary">
          <span>{t('whenLabel')}</span>
          <select
            value={mode}
            onChange={(e) => handleModeChange(e.target.value as AdvanceMode)}
            className="h-8 rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-secondary max-lg:min-h-11"
            data-testid={'playlist-item-advance-mode-' + item.id}
            aria-label={t('whenAria')}
          >
            {ADVANCE_MODE_LABELS.map((m) => (
              <option key={m.value} value={m.value}>
                {t('modes.' + m.labelKey)}
              </option>
            ))}
          </select>
        </label>

        {(mode === 'replays' || mode === 'maxTimeOrReplays') && (
          <label className="inline-flex items-center gap-1.5 text-xs text-text-secondary">
            <Input
              type="number"
              min={1}
              max={10_000}
              step={1}
              value={replaysValue}
              onChange={(e) => {
                const n = Math.max(1, Math.min(10_000, Math.floor(Number(e.target.value))));
                if (!Number.isFinite(n)) return;
                if (mode === 'replays') {
                  onPatch(item.id, { advance: { mode: 'replays', replays: n } });
                } else {
                  onPatch(item.id, {
                    advance: { mode: 'maxTimeOrReplays', replays: n },
                  });
                }
              }}
              className="h-8 w-14 text-xs"
              data-testid={'playlist-item-advance-replays-' + item.id}
              aria-label={t('replaysAria')}
            />
            <span className="text-text-tertiary">{t('replaysSuffix')}</span>
          </label>
        )}
      </div>
      <p className="text-xs text-text-tertiary">{t('durationFootnote')}</p>
    </div>
  );
}
