import type {
  CanvaConnectionStatus,
  CanvaDesignSummary,
  CanvaImportResult,
} from '@vewport/shared-types';
import { apiGet, apiPost } from './api-client';

/**
 * P1a — Canva Connect bridge FE client. The bridge is env-gated/dark on the
 * server: `status.enabled` is false until Canva credentials are configured, so
 * the UI shows a disabled "not configured" affordance rather than a broken
 * connect button.
 */

/** Integration + per-org connection status. */
export async function getCanvaStatus(): Promise<CanvaConnectionStatus> {
  return apiGet<CanvaConnectionStatus>('/canva/status');
}

/**
 * Begin the OAuth connect — returns the Canva authorize URL the browser should
 * be redirected to (the callback completes server-side and redirects back to
 * `/media?canva=connected`).
 */
export async function beginCanvaConnect(): Promise<{ authorizeUrl: string }> {
  return apiPost<{ authorizeUrl: string }>('/canva/connect', {});
}

/** List the connected Canva account's designs for the import picker. */
export async function listCanvaDesigns(): Promise<CanvaDesignSummary[]> {
  return apiGet<CanvaDesignSummary[]>('/canva/designs');
}

/** Import (or re-import) a Canva design into the media library as an image. */
export async function importCanvaDesign(
  designId: string,
  name?: string,
): Promise<CanvaImportResult> {
  return apiPost<CanvaImportResult>(
    `/canva/designs/${encodeURIComponent(designId)}/import`,
    name ? { name } : {},
  );
}
