import type {
  Playlist as PlaylistDTO,
  PlaylistItem as PlaylistItemDTO,
  PlaylistWithItems,
} from '@vewport/shared-types';
import { Playlist } from '../entities/playlist.entity';
import { PlaylistItem } from '../entities/playlist-item.entity';

export function toPlaylistResponse(entity: Playlist): PlaylistDTO {
  return {
    id: entity.id,
    organizationId: entity.organizationId,
    name: entity.name,
    description: entity.description ?? null,
    defaults: entity.defaults,
    itemCount: entity.itemCount,
    totalDurationSeconds: entity.totalDurationSeconds,
    isSample: entity.isSample,
    createdAt: entity.createdAt.toISOString(),
    updatedAt: entity.updatedAt.toISOString(),
  };
}

export function toPlaylistItemResponse(entity: PlaylistItem): PlaylistItemDTO {
  return {
    id: entity.id,
    playlistId: entity.playlistId,
    compositionId: entity.compositionId,
    position: entity.position,
    durationSecondsOverride: entity.durationSecondsOverride ?? null,
    transitionOverride: entity.transitionOverride ?? null,
    advance: entity.advance ?? null,
    createdAt: entity.createdAt.toISOString(),
    updatedAt: entity.updatedAt.toISOString(),
  };
}

export function toPlaylistWithItemsResponse(
  entity: Playlist,
  items: PlaylistItem[],
): PlaylistWithItems {
  return {
    ...toPlaylistResponse(entity),
    items: items.map(toPlaylistItemResponse),
  };
}
