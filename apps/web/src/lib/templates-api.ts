import type {
  Design,
  DesignTemplate,
  DesignTemplatesListPage,
  TemplateCategory,
} from '@vewport/shared-types';
import { apiDelete, apiGet, apiPatch, apiPost } from './api-client';

export interface ListTemplatesParams {
  category?: TemplateCategory;
  q?: string;
  page?: number;
  pageSize?: number;
}

/**
 * Request body for `POST /templates` - save an existing Design from the
 * caller's organization as a reusable user-level template.
 */
export interface CreateTemplatePayload {
  name: string;
  description?: string;
  category: TemplateCategory;
  fromDesignId: string;
}

function qs(params: Record<string, string | number | undefined>): string {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') s.set(k, String(v));
  }
  const out = s.toString();
  return out ? '?' + out : '';
}

export async function listTemplates(
  params: ListTemplatesParams = {},
): Promise<DesignTemplatesListPage> {
  return apiGet<DesignTemplatesListPage>(
    '/templates' +
      qs({
        category: params.category,
        q: params.q,
        page: params.page,
        pageSize: params.pageSize,
      }),
  );
}

export async function getTemplate(id: string): Promise<DesignTemplate> {
  return apiGet<DesignTemplate>('/templates/' + id);
}

export async function createDesignFromTemplate(
  templateId: string,
  body: { name: string },
): Promise<Design> {
  return apiPost<Design>('/templates/' + templateId + '/create-design', body);
}

/**
 * Create a new user-level template from an existing Design. The server
 * verifies `fromDesignId` belongs to the active organization.
 */
export async function createTemplate(
  payload: CreateTemplatePayload,
): Promise<DesignTemplate> {
  return apiPost<DesignTemplate>('/templates', payload);
}

/**
 * Patch body for `PATCH /templates/:id` — edit metadata on a
 * user-owned template. All fields optional; absent = unchanged. Pass
 * an empty `description` to clear the existing description.
 */
export interface UpdateTemplatePayload {
  name?: string;
  description?: string;
  category?: TemplateCategory;
}

/**
 * Update metadata of a user-owned template. System templates are
 * immutable; the server returns 403 if you try.
 * Requires ADMIN or OWNER membership on the active organization.
 */
export async function updateTemplate(
  id: string,
  payload: UpdateTemplatePayload,
): Promise<DesignTemplate> {
  return apiPatch<DesignTemplate>('/templates/' + id, payload);
}

/**
 * Delete a user-owned template. System templates cannot be deleted.
 * Requires ADMIN or OWNER membership on the active organization.
 */
export async function deleteTemplate(id: string): Promise<void> {
  await apiDelete('/templates/' + id);
}
