import type {
  BulkResult,
  Playlist,
  PlaylistBulkAction,
  PlaylistItem,
  PlaylistItemAdvance,
  PlaylistWithItems,
  ResolvedPlaylist,
  TransitionConfig,
} from '@vewport/shared-types';
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from './api-client';

export interface ListPlaylistsParams {
  pageSize?: number;
  cursor?: string;
  q?: string;
}

export interface ListPlaylistsResponse {
  data: Playlist[];
  meta: { nextCursor: string | null; hasMore: boolean; pageSize: number };
}

function qs(params: Record<string, string | number | undefined>): string {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') s.set(k, String(v));
  }
  const out = s.toString();
  return out ? '?' + out : '';
}

export async function listPlaylists(
  params: ListPlaylistsParams = {},
): Promise<ListPlaylistsResponse> {
  return apiGet<ListPlaylistsResponse>(
    '/playlists' +
      qs({
        pageSize: params.pageSize,
        cursor: params.cursor,
        q: params.q,
      }),
  );
}

export async function getPlaylist(id: string): Promise<PlaylistWithItems> {
  return apiGet<PlaylistWithItems>('/playlists/' + id);
}

export async function createPlaylist(body: {
  name: string;
  description?: string;
  defaults?: {
    itemDurationSeconds: number;
    transition: TransitionConfig;
  };
}): Promise<Playlist> {
  return apiPost<Playlist>('/playlists', body);
}

export async function updatePlaylist(
  id: string,
  body: {
    name?: string;
    description?: string;
    defaults?: {
      itemDurationSeconds: number;
      transition: TransitionConfig;
    };
  },
): Promise<Playlist> {
  return apiPatch<Playlist>('/playlists/' + id, body);
}

export async function deletePlaylist(id: string): Promise<void> {
  await apiDelete('/playlists/' + id);
}

export interface BulkPlaylistsPayload {
  ids: string[];
  action: PlaylistBulkAction;
}

/**
 * Apply a bulk action to a batch of playlists. Returns a per-id
 * success/failure breakdown — some ids may fail (cross-tenant, RBAC,
 * already deleted) while the rest still succeed.
 */
export async function bulkPlaylists(
  payload: BulkPlaylistsPayload,
): Promise<BulkResult> {
  return apiPost<BulkResult>('/playlists/bulk', payload);
}

export async function addPlaylistItem(
  playlistId: string,
  body: {
    /** Preferred since Phase 3. Provide exactly one of compositionId / designId. */
    compositionId?: string;
    /** Legacy: the server auto-wraps the design in a single-placement composition. */
    designId?: string;
    durationSecondsOverride?: number;
    transitionOverride?: TransitionConfig;
    /** Advance policy; null/omitted ⇒ legacy duration behaviour. */
    advance?: PlaylistItemAdvance | null;
  },
): Promise<PlaylistItem> {
  return apiPost<PlaylistItem>('/playlists/' + playlistId + '/items', body);
}

export async function updatePlaylistItem(
  playlistId: string,
  itemId: string,
  body: {
    durationSecondsOverride?: number | null;
    transitionOverride?: TransitionConfig | null;
    /** Explicit null clears the policy (back to legacy duration behaviour). */
    advance?: PlaylistItemAdvance | null;
  },
): Promise<PlaylistItem> {
  return apiPatch<PlaylistItem>(
    '/playlists/' + playlistId + '/items/' + itemId,
    body,
  );
}

export async function removePlaylistItem(
  playlistId: string,
  itemId: string,
): Promise<void> {
  await apiDelete('/playlists/' + playlistId + '/items/' + itemId);
}

export async function reorderPlaylistItems(
  playlistId: string,
  itemIds: string[],
): Promise<PlaylistItem[]> {
  return apiPut<PlaylistItem[]>(
    '/playlists/' + playlistId + '/items/reorder',
    { itemIds },
  );
}

export async function getResolvedPlaylist(id: string): Promise<ResolvedPlaylist> {
  return apiGet<ResolvedPlaylist>('/playlists/' + id + '/resolved');
}

export async function assignPlaylistToScreen(
  screenId: string,
  playlistId: string | null,
): Promise<unknown> {
  return apiPut<unknown>('/screens/' + screenId + '/playlist', { playlistId });
}
