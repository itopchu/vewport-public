import type {
  CreateVideoWallRequest,
  VideoWall,
  VideoWallsListPage,
  UpdateVideoWallRequest,
} from '@vewport/shared-types';
import { apiDelete, apiGet, apiPatch, apiPost } from './api-client';

/**
 * Typed client for the org-scoped `/v1/video-walls` CRUD surface.
 *
 * A VideoWall is the spatial canvas of a signage installation (the
 * "where things go" surface, as distinct from a Design which is the
 * "what plays" surface). Mirrors `designs-api.ts`: thin wrappers over
 * the shared `apiGet/apiPost/apiPatch/apiDelete` helpers, no business
 * logic — the api-client owns auth, the org header, and 401 retries.
 *
 * A wall's physical panels are wall-native TILES with their own client
 * (`video-wall-tiles-api.ts`, the `/v1/video-walls/:id/tiles` surface) —
 * they are never part of the wall PATCH payload.
 */

/** Query parameters for `GET /v1/video-walls`. */
export interface ListVideoWallsParams {
  /** Page size cap requested from the api (server clamps to its max). */
  pageSize?: number;
  /** Opaque keyset cursor from a prior page's `nextCursor`. */
  cursor?: string;
}

/**
 * List a page of layouts, newest first. The returned envelope carries
 * the opaque `nextCursor` to pass back for the following page, or
 * `null` once the last page was returned.
 */
export function listVideoWalls(
  params: ListVideoWallsParams = {},
): Promise<VideoWallsListPage> {
  return apiGet<VideoWallsListPage>('/video-walls', {
    query: {
      pageSize: params.pageSize,
      cursor: params.cursor,
    },
  });
}

/** Fetch a single layout by id. Throws `ApiError` (404) when missing. */
export function getVideoWall(id: string): Promise<VideoWall> {
  return apiGet<VideoWall>(`/video-walls/${id}`);
}

/** Create a new layout and return the persisted row. */
export function createVideoWall(payload: CreateVideoWallRequest): Promise<VideoWall> {
  return apiPost<VideoWall>('/video-walls', payload);
}

/**
 * Partially update a layout. Only the supplied fields change; the
 * `zones` / `elements` arrays, when supplied, replace the persisted
 * collection wholesale.
 */
export function updateVideoWall(
  id: string,
  payload: UpdateVideoWallRequest,
): Promise<VideoWall> {
  return apiPatch<VideoWall>(`/video-walls/${id}`, payload);
}

/** Permanently delete a layout. */
export function deleteVideoWall(id: string): Promise<void> {
  return apiDelete(`/video-walls/${id}`);
}
