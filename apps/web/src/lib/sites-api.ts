import type {
  CreateSitePayload,
  Site,
  UpdateSitePayload,
} from '@vewport/shared-types';
import { apiDelete, apiGet, apiPatch, apiPost } from './api-client';

/** List the org's sites (the default site first). */
export function listSites(): Promise<Site[]> {
  return apiGet<Site[]>('/sites');
}

/** Create a site in the active org. */
export function createSite(payload: CreateSitePayload): Promise<Site> {
  return apiPost<Site>('/sites', payload);
}

/** Update a site's name / timezone / metadata. */
export function updateSite(
  id: string,
  patch: UpdateSitePayload,
): Promise<Site> {
  return apiPatch<Site>(`/sites/${id}`, patch);
}

/**
 * Make a site the org's default. The server demotes the prior default and
 * returns the now-default site.
 */
export function makeDefaultSite(id: string): Promise<Site> {
  return apiPost<Site>(`/sites/${id}/make-default`, {});
}

/** Delete a site (the default site cannot be deleted). */
export function deleteSite(id: string): Promise<void> {
  return apiDelete(`/sites/${id}`);
}
