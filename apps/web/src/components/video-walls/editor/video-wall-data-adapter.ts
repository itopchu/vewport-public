import type {
  CreateVideoWallTileRequest,
  Playlist,
  UpdateVideoWallRequest,
  UpdateVideoWallTileRequest,
  VideoWall,
  VideoWallTile,
} from '@vewport/shared-types';
import {
  createTile,
  deleteTile,
  listTiles,
  updateTile,
} from '@/lib/video-wall-tiles-api';

/**
 * The tile data source the wall editor's tile surfaces run against —
 * list-on-open, per-tile PATCH on save, add-tile create, and the confirmed
 * remove. The tenant editor uses {@link tenantVideoWallTileSource} (the
 * org-scoped `/v1/video-walls/:id/tiles` client); the admin console supplies
 * an admin-scoped implementation via {@link VideoWallDataAdapter.tiles}
 * (`/admin/video-walls/:id/tiles`, admin token, no X-Org-Id) so a platform
 * admin gets the SAME tile model without impersonation.
 *
 * Pairing (`issueTilePairCode`) is deliberately NOT part of this source:
 * pairing a physical device is a tenant lifecycle action with no admin
 * route, so the pair-code affordance is hidden in admin mode instead.
 */
export interface VideoWallTileSource {
  /** List every tile of the wall, in stable `positionIndex` order. */
  listTiles: (wallId: string) => Promise<VideoWallTile[]>;
  /** Create a wall-native tile (the name + ratio contract). */
  createTile: (
    wallId: string,
    payload: CreateVideoWallTileRequest,
  ) => Promise<VideoWallTile>;
  /** Persist one tile's working-copy patch. */
  updateTile: (
    wallId: string,
    tileId: string,
    patch: UpdateVideoWallTileRequest,
  ) => Promise<VideoWallTile>;
  /** Permanently delete a tile (and its pairing identity). */
  deleteTile: (wallId: string, tileId: string) => Promise<void>;
}

/** The tenant (org-scoped) tile source — the editor's default. */
export const tenantVideoWallTileSource: VideoWallTileSource = {
  listTiles,
  createTile,
  updateTile,
  deleteTile,
};

/**
 * Pluggable data layer for the video-wall editor.
 *
 * ADDITIVE seam (mirrors the designer's {@link DesignerDataAdapter} and the
 * composition editor's {@link CompositionDataAdapter}): when a
 * `VideoWallDataAdapter` is NOT provided, the editor uses its tenant api
 * functions (`getVideoWall` / `listPlaylists` / `updateVideoWall` + the
 * tenant tile source). When provided (admin console), the load (wall + its
 * tiles + the org's playlists), the wholesale save, AND the per-tile
 * lifecycle route through the adapter instead — every fetch hitting an
 * admin-scoped endpoint (admin token, NO X-Org-Id). This lets the
 * platform-admin console open ANY org's video wall in the SAME editor and
 * persist it without impersonation and without changing the tenant path.
 *
 * Video walls have NO version column — the save is last-writer-wins, so there
 * is no `expectedVersion` / 409 conflict (unlike the designer / composition
 * editors).
 */
export interface VideoWallDataAdapter {
  /** Load the full video wall (incl. `zones` / `elements` / `tileCount`). */
  loadVideoWall: (id: string) => Promise<VideoWall>;
  /** List the org's playlists (tenant `Playlist` wire shape) for the zone picker. */
  listPlaylists: () => Promise<Playlist[]>;
  /**
   * Persist the wholesale working copy (name / virtual size / zones /
   * elements). Tiles are NEVER part of this payload — they save per-row
   * through {@link tiles}. Resolves to the saved video wall so the editor
   * clears its dirty flag against the server truth.
   */
  saveVideoWall: (
    id: string,
    payload: UpdateVideoWallRequest,
  ) => Promise<VideoWall>;
  /** Tile lifecycle source (list / create / patch / delete). */
  tiles: VideoWallTileSource;
}
