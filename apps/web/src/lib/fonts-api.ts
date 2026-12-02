import type {
  ApiErrorResponse,
  ApiResponse,
  OrgFont,
  OrgFontFormat,
} from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { ApiError, apiDelete, apiGet } from './api-client';
import { env } from './env';

/**
 * ADR 179 — org brand fonts. `OrgFont` / `OrgFontFormat` are the canonical
 * cross-boundary API shapes from `@vewport/shared-types`; re-exported here so
 * the picker + settings card + registration hook import them alongside the
 * client functions.
 */
export type { OrgFont, OrgFontFormat };

/** Accepted upload extensions / MIME hints for a brand font file. */
export const ORG_FONT_ACCEPT =
  '.woff2,.woff,.ttf,.otf,font/woff2,font/woff,font/ttf,font/otf';

/**
 * List the ACTIVE org's uploaded brand fonts. The API returns the full set in
 * one response (no pagination on this surface).
 */
export async function listOrgFonts(): Promise<OrgFont[]> {
  return apiGet<OrgFont[]>('/fonts');
}

/**
 * Upload a font file and name its family. Multipart, mirroring the media
 * upload transport (the API validates the magic bytes + quota, stores the
 * face through the content-addressed blob model, and returns the new
 * OrgFont). EDITOR+ is enforced server-side.
 */
export async function addOrgFont(file: File, family: string): Promise<OrgFont> {
  const { accessToken, activeOrgId } = useAuthStore.getState();
  if (!accessToken) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'No access token available.', null);
  }
  const form = new FormData();
  form.append('file', file, file.name);
  form.append('family', family);
  const res = await fetch(`${env.apiBaseUrl}/fonts`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(activeOrgId ? { 'X-Org-Id': activeOrgId } : {}),
    },
    body: form,
  });
  const payload = (await res.json().catch(() => null)) as
    | ApiResponse<OrgFont>
    | null;
  if (res.ok && payload?.success) {
    return payload.data;
  }
  const errorPayload = (payload as ApiErrorResponse | null)?.error;
  throw new ApiError(
    res.status,
    errorPayload?.code ?? 'FONT_UPLOAD_FAILED',
    errorPayload?.message ?? `Font upload failed with status ${res.status}`,
    errorPayload?.details ?? null,
  );
}

/** Delete an org brand font (EDITOR+ enforced server-side). */
export async function deleteOrgFont(id: string): Promise<void> {
  await apiDelete(`/fonts/${id}`);
}
