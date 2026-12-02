import type {
  ApiErrorResponse,
  ApiResponse,
  WidgetPlugin,
  WidgetPluginManifest,
} from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { ApiError, apiDelete, apiGet, apiPatch } from './api-client';
import { env } from './env';

/**
 * ADR 183 — third-party widget plugins (SW3 authoring/management client).
 *
 * `WidgetPlugin` / `WidgetPluginManifest` are the canonical cross-boundary API
 * shapes from `@vewport/shared-types` (Rule 3 — never re-declared here); the
 * management card, designer palette, and config-form hooks import them alongside
 * these client functions. Reads are ALL-roles; mutations are ADMIN+ (enforced
 * server-side, mirrored in the UI gate).
 */
export type { WidgetPlugin, WidgetPluginManifest };

/** Accepted upload extension / MIME hints for a plugin bundle (.zip). */
export const WIDGET_PLUGIN_ACCEPT = '.zip,application/zip,application/octet-stream';

/**
 * List the ACTIVE org's installed widget plugins (all statuses). The API
 * returns the full set in one response (no pagination on this surface).
 */
export async function listWidgetPlugins(): Promise<WidgetPlugin[]> {
  return apiGet<WidgetPlugin[]>('/widget-plugins');
}

/**
 * Fetch a single plugin's manifest — the authoring-only `configSchema` the
 * designer renders as its host-drawn config form. Any role may read.
 */
export async function getWidgetPluginManifest(
  id: string,
): Promise<WidgetPluginManifest> {
  return apiGet<WidgetPluginManifest>(`/widget-plugins/${id}/manifest`);
}

/**
 * Upload a plugin bundle (.zip: manifest.json + entry HTML + assets). Multipart,
 * mirroring the media/fonts upload transport (the API validates the manifest,
 * size cap, and zip path-traversal, unpacks to content-addressed media, and
 * returns the new plugin row). ADMIN+ is enforced server-side.
 */
export async function uploadWidgetPlugin(file: File): Promise<WidgetPlugin> {
  const { accessToken, activeOrgId } = useAuthStore.getState();
  if (!accessToken) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'No access token available.', null);
  }
  const form = new FormData();
  form.append('file', file, file.name);
  const res = await fetch(`${env.apiBaseUrl}/widget-plugins`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(activeOrgId ? { 'X-Org-Id': activeOrgId } : {}),
    },
    body: form,
  });
  const payload = (await res.json().catch(() => null)) as
    | ApiResponse<WidgetPlugin>
    | null;
  if (res.ok && payload?.success) {
    return payload.data;
  }
  const errorPayload = (payload as ApiErrorResponse | null)?.error;
  throw new ApiError(
    res.status,
    errorPayload?.code ?? 'WIDGET_PLUGIN_UPLOAD_FAILED',
    errorPayload?.message ??
      `Widget plugin upload failed with status ${res.status}`,
    errorPayload?.details ?? null,
  );
}

/** Enable/disable or rename an installed plugin (ADMIN+ enforced server-side). */
export async function updateWidgetPlugin(
  id: string,
  patch: { name?: string; status?: 'active' | 'disabled' },
): Promise<WidgetPlugin> {
  return apiPatch<WidgetPlugin>(`/widget-plugins/${id}`, patch);
}

/** Delete an installed plugin + GC its bundle (ADMIN+ enforced server-side). */
export async function deleteWidgetPlugin(id: string): Promise<void> {
  await apiDelete(`/widget-plugins/${id}`);
}
