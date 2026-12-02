import type {
  AudioTrack,
  Composition,
  CompositionDependents,
  CompositionsListPage,
  CompositionStatus,
  Placement,
} from '@vewport/shared-types';
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from './api-client';

/**
 * Typed client for the org-scoped `/v1/compositions` CRUD surface.
 *
 * A Composition is the "page" layer of the content hierarchy — a
 * reusable canvas of Placements that reference Designs / Media / widgets
 * / livestreams by id. Mirrors `designs-api.ts` / `layouts-api.ts`: thin
 * wrappers over the shared `apiGet/apiPost/apiPatch/apiPut/apiDelete`
 * helpers; the api-client owns auth, the org header, and 401 retries.
 */

export interface ListCompositionsParams {
  pageSize?: number;
  cursor?: string;
  status?: CompositionStatus;
  search?: string;
  /** Include auto-generated (`isAuto`) compositions; hidden by default. */
  includeAuto?: boolean;
}

export interface CreateCompositionPayload {
  name: string;
  description?: string;
  canvasW: number;
  canvasH: number;
  backgroundColor?: string;
}

export interface UpdateCompositionPayload {
  name?: string;
  description?: string | null;
  backgroundColor?: string | null;
  /** Set the background audio track, or null to clear it. */
  audioTrack?: AudioTrack | null;
}

export interface CreateCompositionPayloadWithAudio extends CreateCompositionPayload {
  audioTrack?: AudioTrack;
}

export interface SavePlacementsPayload {
  placements: Placement[];
  expectedVersion: number;
}

export interface DuplicateCompositionPayload {
  name?: string;
}

/** List a page of compositions, newest first (keyset paged). */
export function listCompositions(
  params: ListCompositionsParams = {},
): Promise<CompositionsListPage> {
  return apiGet<CompositionsListPage>('/compositions', {
    query: {
      pageSize: params.pageSize,
      cursor: params.cursor,
      status: params.status,
      search: params.search,
      includeAuto: params.includeAuto,
    },
  });
}

/** Fetch a single composition including its placements. */
export function getComposition(id: string): Promise<Composition> {
  return apiGet<Composition>(`/compositions/${id}`);
}

/** Create a new (empty) composition. */
export function createComposition(
  payload: CreateCompositionPayload,
): Promise<Composition> {
  return apiPost<Composition>('/compositions', payload);
}

/** Update composition metadata (name / description / background). */
export function updateComposition(
  id: string,
  payload: UpdateCompositionPayload,
): Promise<Composition> {
  return apiPatch<Composition>(`/compositions/${id}`, payload);
}

/**
 * Replace the placements array. Optimistic concurrency: the server
 * rejects with 409 if `currentVersion` advanced past `expectedVersion`,
 * and with 422 if a placement references content the editor cannot
 * resolve (cross-owner / missing).
 */
export function savePlacements(
  id: string,
  payload: SavePlacementsPayload,
): Promise<Composition> {
  return apiPut<Composition>(`/compositions/${id}/placements`, payload);
}

/** Duplicate a composition (placements copied verbatim). */
export function duplicateComposition(
  id: string,
  payload: DuplicateCompositionPayload = {},
): Promise<Composition> {
  return apiPost<Composition>(`/compositions/${id}/duplicate`, payload);
}

/** Reverse-dependency snapshot — which playlists reference this composition. */
export function getCompositionDependents(
  id: string,
): Promise<CompositionDependents> {
  return apiGet<CompositionDependents>(`/compositions/${id}/dependents`);
}

/** Permanently delete a composition (409 if referenced by a playlist). */
export function deleteComposition(id: string): Promise<void> {
  return apiDelete(`/compositions/${id}`);
}
