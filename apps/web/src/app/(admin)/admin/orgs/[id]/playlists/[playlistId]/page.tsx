'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Loader2,
  Plus,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import {
  ADVANCE_MODES,
  SUPPORTED_TRANSITIONS,
  TransitionType,
  type AdvanceMode,
  type PlaylistItemAdvance,
  type TransitionConfig,
} from '@vewport/shared-types';
import {
  useAddAdminPlaylistItem,
  useAdminOrgSummary,
  useAdminPlaylistDetail,
  useRemoveAdminPlaylistItem,
  useReorderAdminPlaylistItems,
  useUpdateAdminPlaylist,
  useUpdateAdminPlaylistItem,
} from '@/hooks/useAdmin';
import type {
  AdminPlaylistItemDetail,
  AdminUpdatePlaylistItemPayload,
} from '@/lib/admin-api';
import { uuidRegex } from '@/components/designer/designer-utils';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import { Label } from '@/components/shared/label';
import { Select } from '@/components/shared/select';
import { Textarea } from '@/components/shared/textarea';
import { Card } from '@/components/shared/card';
import { QueryError } from '@/components/shared/query-error';
import { formatErrorMessage } from '@/lib/utils';

const DEFAULT_TRANSITION_MS = 400;

/** Human label for a transition type used in the per-item / default pickers. */
function transitionLabel(type: TransitionType): string {
  return type
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/** Human label for an advance mode used in the per-item picker. */
function advanceLabel(mode: AdvanceMode): string {
  switch (mode) {
    case 'duration':
      return 'Fixed duration';
    case 'onEnd':
      return 'When content ends';
    case 'replays':
      return 'After N replays';
    case 'maxTimeOrReplays':
      return 'Max time or replays';
    default:
      return mode;
  }
}

/**
 * Platform-admin PLAYLIST editor wrapper.
 *
 * Edits ANY org's playlist (rename / description / defaults + add / remove /
 * reorder / retime items) from the admin console — admin token, NO `X-Org-Id`,
 * no impersonation. The server reuses the tenant PlaylistsService with a
 * SUPER_ADMIN ownership bypass so a playlist created by another user is still
 * editable and the live-binding screen fan-out fires.
 *
 * Playlists have NO canvas and NO version control, so — like the screen editor
 * — this is a focused viewer-with-edit-affordances form, NOT an embedded
 * editor. Playlist items reference a Composition; the admin cannot edit the
 * composition's content here (the item is an immutable reference) — only its
 * per-item duration / transition / advance, its position, and membership.
 *
 * The org id comes from the SHARED `[id]` slug (Next.js forbids a sibling
 * `[orgId]`); `[playlistId]` is the playlist.
 */
export default function AdminPlaylistEditorPage(): JSX.Element {
  const params = useParams<{ id: string; playlistId: string }>();
  const orgId = params?.id ?? '';
  const playlistId = params?.playlistId ?? '';

  const validIds = uuidRegex.test(orgId) && uuidRegex.test(playlistId);

  const detail = useAdminPlaylistDetail(playlistId, validIds);
  const summary = useAdminOrgSummary(orgId);

  const updatePlaylist = useUpdateAdminPlaylist();
  const addItem = useAddAdminPlaylistItem();
  const updateItem = useUpdateAdminPlaylistItem();
  const removeItem = useRemoveAdminPlaylistItem();
  const reorderItems = useReorderAdminPlaylistItems();

  const playlist = detail.data;
  const orgName = summary.data?.org.name ?? playlist?.organizationName ?? 'account';

  // Local editable metadata form, seeded from the loaded playlist once.
  const [meta, setMeta] = useState({
    name: '',
    description: '',
    defaultDuration: '10',
    defaultTransition: TransitionType.FADE as TransitionType,
  });
  const [seeded, setSeeded] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  // "Add item" composition reference (an item references a Composition).
  const [newCompositionId, setNewCompositionId] = useState('');

  useEffect(() => {
    if (playlist && !seeded) {
      setMeta({
        name: playlist.name,
        description: playlist.description ?? '',
        defaultDuration: String(playlist.defaultItemDurationSeconds),
        // The detail payload does not carry the default transition type, so
        // start from FADE; saving sends an explicit, complete defaults object.
        defaultTransition: TransitionType.FADE,
      });
      setSeeded(true);
    }
  }, [playlist, seeded]);

  const saving =
    updatePlaylist.isPending ||
    addItem.isPending ||
    updateItem.isPending ||
    removeItem.isPending ||
    reorderItems.isPending;

  const mutationError =
    updatePlaylist.error ??
    addItem.error ??
    updateItem.error ??
    removeItem.error ??
    reorderItems.error ??
    null;

  async function handleSaveMeta(): Promise<void> {
    if (!playlist) return;
    setFeedback(null);
    const transition: TransitionConfig = {
      type: meta.defaultTransition,
      durationMs: DEFAULT_TRANSITION_MS,
    };
    const updated = await updatePlaylist.mutateAsync({
      id: playlist.id,
      payload: {
        name: meta.name,
        description: meta.description.trim() === '' ? null : meta.description,
        defaults: {
          itemDurationSeconds: Math.max(1, Number(meta.defaultDuration) || 1),
          transition,
        },
      },
    });
    setMeta((m) => ({
      ...m,
      name: updated.name,
      description: updated.description ?? '',
      defaultDuration: String(updated.defaultItemDurationSeconds),
    }));
    setFeedback('Playlist details saved.');
  }

  async function handleAddItem(): Promise<void> {
    if (!playlist) return;
    setFeedback(null);
    const compositionId = newCompositionId.trim();
    if (!uuidRegex.test(compositionId)) {
      setFeedback('Enter a valid composition UUID to add.');
      return;
    }
    await addItem.mutateAsync({ id: playlist.id, payload: { compositionId } });
    setNewCompositionId('');
    setFeedback('Item added.');
  }

  async function handleUpdateItem(
    itemId: string,
    payload: AdminUpdatePlaylistItemPayload,
  ): Promise<void> {
    if (!playlist) return;
    setFeedback(null);
    await updateItem.mutateAsync({ id: playlist.id, itemId, payload });
    setFeedback('Item updated.');
  }

  async function handleRemoveItem(itemId: string): Promise<void> {
    if (!playlist) return;
    const ok = window.confirm('Remove this item from the playlist?');
    if (!ok) return;
    setFeedback(null);
    await removeItem.mutateAsync({ id: playlist.id, itemId });
    setFeedback('Item removed.');
  }

  /** Move an item one slot up (-1) or down (+1) via the full-list reorder. */
  async function handleMoveItem(index: number, delta: -1 | 1): Promise<void> {
    if (!playlist) return;
    const ids = playlist.items.map((it) => it.id);
    const target = index + delta;
    if (target < 0 || target >= ids.length) return;
    const next = ids.slice();
    const moved = next[index]!;
    next[index] = next[target]!;
    next[target] = moved;
    setFeedback(null);
    await reorderItems.mutateAsync({ id: playlist.id, itemIds: next });
    setFeedback('Order updated.');
  }

  if (!validIds) {
    return (
      <div className="flex flex-col gap-4" data-testid="admin-playlist-editor-invalid">
        <Link
          href="/admin"
          className="inline-flex items-center gap-2 text-sm text-text-secondary transition-colors hover:text-text-primary"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          Back to console
        </Link>
        <p className="text-sm text-status-error">Invalid playlist or organization id.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6" data-testid="admin-playlist-editor">
      <div className="flex flex-wrap items-center gap-3">
        <Link
          href={`/admin/orgs/${orgId}`}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary"
          data-testid="admin-playlist-editor-back"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          <span>Back to {orgName}</span>
        </Link>
        <div className="flex min-w-0 items-center gap-2">
          <ShieldAlert
            className="h-4 w-4 flex-shrink-0 text-status-warning"
            aria-hidden
          />
          <p className="truncate text-sm text-text-primary">
            Editing playlist{' '}
            <span className="font-medium">{playlist?.name ?? 'Playlist'}</span>
            <span className="text-text-tertiary"> · {orgName}</span>
          </p>
        </div>
        <span className="ml-auto flex-shrink-0 rounded-full border border-border bg-bg-tertiary px-2 py-0.5 text-2xs font-medium uppercase tracking-wider text-text-secondary">
          Platform admin
        </span>
      </div>

      {detail.isLoading ? (
        <div
          className="flex items-center justify-center gap-2 py-10 text-sm text-text-secondary"
          data-testid="admin-playlist-editor-loading"
        >
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          Loading playlist…
        </div>
      ) : detail.isError ? (
        <QueryError
          testId="admin-playlist-editor-error"
          message="Couldn't load this playlist."
          error={detail.error}
          onRetry={detail.refetch}
        />
      ) : !playlist ? (
        <Card data-testid="admin-playlist-editor-error">
          <p className="text-sm text-status-error">Playlist not found.</p>
        </Card>
      ) : (
        <>
          {(feedback || mutationError) && (
            <div
              className={
                mutationError
                  ? 'rounded-md border border-status-error/40 bg-status-error/10 px-3 py-2 text-sm text-status-error'
                  : 'rounded-md border border-status-success/40 bg-status-success/10 px-3 py-2 text-sm text-status-success'
              }
              data-testid="admin-playlist-editor-feedback"
              role="status"
            >
              {mutationError ? formatErrorMessage(mutationError) : feedback}
            </div>
          )}

          {/* Details + defaults */}
          <Card className="flex flex-col gap-4">
            <h2 className="text-lg font-semibold text-text-primary">Details</h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="playlist-name">Name</Label>
                <Input
                  id="playlist-name"
                  value={meta.name}
                  onChange={(e) => setMeta((m) => ({ ...m, name: e.target.value }))}
                  data-testid="admin-playlist-name"
                />
              </div>
              <div className="flex flex-col gap-1.5 sm:col-span-2">
                <Label htmlFor="playlist-description">Description</Label>
                <Textarea
                  id="playlist-description"
                  value={meta.description}
                  rows={2}
                  onChange={(e) =>
                    setMeta((m) => ({ ...m, description: e.target.value }))
                  }
                  data-testid="admin-playlist-description"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="playlist-default-duration">
                  Default item duration (seconds)
                </Label>
                <Input
                  id="playlist-default-duration"
                  type="number"
                  min={1}
                  max={7776000}
                  value={meta.defaultDuration}
                  onChange={(e) =>
                    setMeta((m) => ({ ...m, defaultDuration: e.target.value }))
                  }
                  data-testid="admin-playlist-default-duration"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="playlist-default-transition">
                  Default transition
                </Label>
                <Select
                  id="playlist-default-transition"
                  value={meta.defaultTransition}
                  onChange={(e) =>
                    setMeta((m) => ({
                      ...m,
                      defaultTransition: e.target.value as TransitionType,
                    }))
                  }
                  data-testid="admin-playlist-default-transition"
                >
                  <option value={TransitionType.NONE}>None (cut)</option>
                  {SUPPORTED_TRANSITIONS.map((t) => (
                    <option key={t} value={t}>
                      {transitionLabel(t)}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
            <div>
              <Button
                onClick={() => void handleSaveMeta()}
                disabled={saving}
                data-testid="admin-playlist-save-meta"
              >
                {updatePlaylist.isPending ? 'Saving…' : 'Save details'}
              </Button>
            </div>
          </Card>

          {/* Items */}
          <Card className="flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-lg font-semibold text-text-primary">
                Items{' '}
                <span className="text-sm font-normal text-text-tertiary">
                  ({playlist.items.length})
                </span>
              </h2>
            </div>
            <p className="text-xs text-text-tertiary">
              Each item references a composition (its content is not editable
              here). Adjust per-item timing, reorder, or remove items.
            </p>

            {playlist.items.length === 0 ? (
              <p
                className="rounded-md border border-dashed border-border px-3 py-6 text-center text-sm text-text-tertiary"
                data-testid="admin-playlist-no-items"
              >
                This playlist has no items yet.
              </p>
            ) : (
              <ul className="flex flex-col gap-3" data-testid="admin-playlist-items">
                {playlist.items.map((item, index) => (
                  <PlaylistItemRow
                    key={item.id}
                    item={item}
                    index={index}
                    isFirst={index === 0}
                    isLast={index === playlist.items.length - 1}
                    disabled={saving}
                    onMove={(delta) => void handleMoveItem(index, delta)}
                    onSave={(payload) => void handleUpdateItem(item.id, payload)}
                    onRemove={() => void handleRemoveItem(item.id)}
                  />
                ))}
              </ul>
            )}

            {/* Add item by composition id */}
            <div className="flex flex-col gap-1.5 border-t border-border pt-4">
              <Label htmlFor="playlist-add-composition">Add item (composition UUID)</Label>
              <div className="flex items-center gap-2">
                <Input
                  id="playlist-add-composition"
                  value={newCompositionId}
                  onChange={(e) => setNewCompositionId(e.target.value)}
                  placeholder="Composition UUID"
                  data-testid="admin-playlist-add-composition"
                />
                <Button
                  variant="secondary"
                  onClick={() => void handleAddItem()}
                  disabled={saving || newCompositionId.trim() === ''}
                  data-testid="admin-playlist-add-item"
                >
                  <Plus className="h-4 w-4" aria-hidden />
                  <span>Add</span>
                </Button>
              </div>
              <p className="text-xs text-text-tertiary">
                Appends the composition to the end of the playlist.
              </p>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}

/**
 * One editable playlist-item row: composition name + position, per-item
 * duration / transition / advance controls, up/down reorder, and remove. The
 * item references a composition (immutable here) — only its timing + position
 * are editable.
 */
function PlaylistItemRow({
  item,
  index,
  isFirst,
  isLast,
  disabled,
  onMove,
  onSave,
  onRemove,
}: {
  item: AdminPlaylistItemDetail;
  index: number;
  isFirst: boolean;
  isLast: boolean;
  disabled: boolean;
  onMove: (delta: -1 | 1) => void;
  onSave: (payload: AdminUpdatePlaylistItemPayload) => void;
  onRemove: () => void;
}): JSX.Element {
  // Local draft so the inputs are responsive; saving sends the full payload.
  const [duration, setDuration] = useState(
    item.durationSeconds !== null ? String(item.durationSeconds) : '',
  );
  const [transition, setTransition] = useState<TransitionType>(
    item.transitionOverride?.type ?? TransitionType.NONE,
  );
  const [advanceMode, setAdvanceMode] = useState<AdvanceMode | ''>(
    item.advance?.mode ?? '',
  );
  const [replays, setReplays] = useState(
    item.advance?.replays !== undefined ? String(item.advance.replays) : '1',
  );

  const needsReplays = advanceMode === 'replays' || advanceMode === 'maxTimeOrReplays';

  function buildPayload(): AdminUpdatePlaylistItemPayload {
    const durationSecondsOverride =
      duration.trim() === '' ? null : Math.max(1, Number(duration) || 1);

    const transitionOverride: TransitionConfig | null =
      transition === TransitionType.NONE
        ? null
        : { type: transition, durationMs: DEFAULT_TRANSITION_MS };

    let advance: PlaylistItemAdvance | null = null;
    if (advanceMode !== '') {
      advance = needsReplays
        ? { mode: advanceMode, replays: Math.max(1, Number(replays) || 1) }
        : { mode: advanceMode };
    }

    return { durationSecondsOverride, transitionOverride, advance };
  }

  return (
    <li
      className="flex flex-col gap-3 rounded-md border border-border bg-bg-tertiary/40 p-3"
      data-testid={`admin-playlist-item-${item.id}`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-bg-tertiary text-xs font-medium text-text-secondary">
            {index + 1}
          </span>
          <span className="truncate text-sm font-medium text-text-primary">
            {item.compositionName ?? 'Composition'}
          </span>
        </div>
        <div className="flex flex-shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled || isFirst}
            onClick={() => onMove(-1)}
            aria-label="Move up"
            data-testid={`admin-playlist-item-up-${item.id}`}
          >
            <ArrowUp className="h-4 w-4" aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled || isLast}
            onClick={() => onMove(1)}
            aria-label="Move down"
            data-testid={`admin-playlist-item-down-${item.id}`}
          >
            <ArrowDown className="h-4 w-4" aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled}
            onClick={onRemove}
            aria-label="Remove item"
            data-testid={`admin-playlist-item-remove-${item.id}`}
          >
            <Trash2 className="h-4 w-4 text-status-error" aria-hidden />
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`item-duration-${item.id}`}>Duration (s)</Label>
          <Input
            id={`item-duration-${item.id}`}
            type="number"
            min={1}
            max={7776000}
            value={duration}
            placeholder="default"
            onChange={(e) => setDuration(e.target.value)}
            data-testid={`admin-playlist-item-duration-${item.id}`}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`item-transition-${item.id}`}>Transition</Label>
          <Select
            id={`item-transition-${item.id}`}
            value={transition}
            onChange={(e) => setTransition(e.target.value as TransitionType)}
            data-testid={`admin-playlist-item-transition-${item.id}`}
          >
            <option value={TransitionType.NONE}>Default / none</option>
            {SUPPORTED_TRANSITIONS.map((t) => (
              <option key={t} value={t}>
                {transitionLabel(t)}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`item-advance-${item.id}`}>Advance</Label>
          <Select
            id={`item-advance-${item.id}`}
            value={advanceMode}
            onChange={(e) => setAdvanceMode(e.target.value as AdvanceMode | '')}
            data-testid={`admin-playlist-item-advance-${item.id}`}
          >
            <option value="">Default (duration)</option>
            {ADVANCE_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {advanceLabel(mode)}
              </option>
            ))}
          </Select>
        </div>
        {needsReplays && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`item-replays-${item.id}`}>Replays</Label>
            <Input
              id={`item-replays-${item.id}`}
              type="number"
              min={1}
              value={replays}
              onChange={(e) => setReplays(e.target.value)}
              data-testid={`admin-playlist-item-replays-${item.id}`}
            />
          </div>
        )}
      </div>

      <div>
        <Button
          variant="secondary"
          size="sm"
          disabled={disabled}
          onClick={() => onSave(buildPayload())}
          data-testid={`admin-playlist-item-save-${item.id}`}
        >
          Save item
        </Button>
      </div>
    </li>
  );
}
