import type { ScreenGroup } from '@vewport/shared-types';
import { apiDelete, apiGet, apiPatch, apiPost } from './api-client';

export interface CreateScreenGroupPayload {
  name: string;
  description?: string;
}

export interface UpdateScreenGroupPayload {
  name?: string;
  description?: string | null;
}

/**
 * Server list endpoint returns a lightweight list item (name, description,
 * screenCount). Screens belonging to a group are fetched via `getGroup(id)`.
 */
export interface ScreenGroupListItem {
  id: string;
  organizationId: string;
  name: string;
  description: string | null;
  screenCount: number;
  createdAt: string;
  updatedAt: string;
}

export function listGroups(): Promise<ScreenGroupListItem[]> {
  return apiGet<ScreenGroupListItem[]>('/screen-groups');
}

export function createGroup(dto: CreateScreenGroupPayload): Promise<ScreenGroup> {
  return apiPost<ScreenGroup>('/screen-groups', dto);
}

export function getGroup(id: string): Promise<ScreenGroup> {
  return apiGet<ScreenGroup>(`/screen-groups/${id}`);
}

export function updateGroup(id: string, patch: UpdateScreenGroupPayload): Promise<ScreenGroup> {
  return apiPatch<ScreenGroup>(`/screen-groups/${id}`, patch);
}

export function deleteGroup(id: string): Promise<void> {
  return apiDelete(`/screen-groups/${id}`);
}

/**
 * Adds a screen to a group. The server endpoint (`POST /screen-groups/:id/screens`)
 * accepts `{ screenIds: string[] }` and returns 204. We wrap the single-screen
 * case and refetch the group so callers get the updated membership.
 */
export async function addScreenToGroup(groupId: string, screenId: string): Promise<ScreenGroup> {
  await apiPost<unknown>(`/screen-groups/${groupId}/screens`, { screenIds: [screenId] });
  return getGroup(groupId);
}

/**
 * Removes a screen from a group. Server returns 204, so we refetch the group
 * after removal.
 */
export async function removeScreenFromGroup(
  groupId: string,
  screenId: string,
): Promise<ScreenGroup> {
  await apiDelete(`/screen-groups/${groupId}/screens/${screenId}`);
  return getGroup(groupId);
}
