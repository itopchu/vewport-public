import type {
  CreateVideoWallTileRequest,
  UpdateVideoWallTileRequest,
  VideoWallTile,
} from '@vewport/shared-types';
import { apiDelete, apiGet, apiPatch, apiPost } from './api-client';

/**
 * Typed client for the wall-scoped `/v1/video-walls/:wallId/tiles` surface.
 *
 * A tile is a first-class, viewport-only camera onto the wall's virtual
 * canvas — its own entity with its own pairing identity, structurally
 * separate from the standalone `screens` system. Tiles are the ONLY way a
 * wall reaches a physical panel (P7 cutover). Mirrors `video-walls-api.ts`:
 * thin wrappers over the shared api-client helpers, no business logic —
 * the api-client owns auth, the org header, and 401 retries.
 */

/** List every tile of a wall, in stable `positionIndex` order. */
export function listTiles(wallId: string): Promise<VideoWallTile[]> {
  return apiGet<VideoWallTile[]>(`/video-walls/${wallId}/tiles`);
}

/**
 * Create a wall-native tile. The "add tile asks ONLY for a name + ratio"
 * contract: the slug, viewport (auto-tiled into the next free slot), native
 * resolution and pairing identity are all derived server-side — the returned
 * row is complete and ready to drop into the editor store.
 */
export function createTile(
  wallId: string,
  payload: CreateVideoWallTileRequest,
): Promise<VideoWallTile> {
  return apiPost<VideoWallTile>(`/video-walls/${wallId}/tiles`, payload);
}

/**
 * Partially update a tile (name / aspect / viewport / physical /
 * positionIndex / enabled). Changing the aspect ratio recomputes the
 * server-side native resolution; org/wall ids are immutable.
 */
export function updateTile(
  wallId: string,
  tileId: string,
  patch: UpdateVideoWallTileRequest,
): Promise<VideoWallTile> {
  return apiPatch<VideoWallTile>(`/video-walls/${wallId}/tiles/${tileId}`, patch);
}

/** Permanently delete a tile (and its pairing identity). */
export function deleteTile(wallId: string, tileId: string): Promise<void> {
  return apiDelete(`/video-walls/${wallId}/tiles/${tileId}`);
}

/**
 * A freshly minted tile pairing challenge. `expiresAt` is ISO-8601; once it
 * lapses the operator regenerates a new code.
 */
export interface TilePairingCode {
  code: string;
  expiresAt: string;
}

/**
 * Issue a wall-native pairing code for a tile. INVERTED direction vs the
 * legacy screen flow: the OPERATOR shows this code on their dashboard and the
 * DEVICE types it into the player — the tile pair-code dialog renders it big
 * with an expiry countdown. Issuing again invalidates the previous code.
 */
export function issueTilePairCode(
  wallId: string,
  tileId: string,
): Promise<TilePairingCode> {
  return apiPost<TilePairingCode>(
    `/video-walls/${wallId}/tiles/${tileId}/pair-code`,
    {},
  );
}
