import type {
  DashboardStats,
  PlayEvent,
  ProofOfPlayFilter,
  ScreenActivity,
  ScreenActivityGranularity,
  ScreenUptimeSummary,
} from '@vewport/shared-types';
import { apiGet } from './api-client';
import { env } from './env';
import { useAuthStore } from '@/stores/authStore';

/**
 * Fetch the dashboard roll-up (30s server-cached).
 */
export function getDashboardStats(): Promise<DashboardStats> {
  return apiGet<DashboardStats>('/analytics/dashboard');
}

/**
 * Fetch uptime summary for one screen. `window` picks 24h or 7d focus.
 */
export function getScreenUptime(
  screenId: string,
  window: '24h' | '7d' = '24h',
): Promise<ScreenUptimeSummary> {
  return apiGet<ScreenUptimeSummary>(
    `/analytics/screens/${encodeURIComponent(screenId)}/uptime`,
    { query: { window } },
  );
}

/**
 * Per-screen activity timeline. Granularity selects bucket size +
 * window (hour=last 24h, day=last 30d, week=last 12w).
 */
export function getScreenActivity(
  screenId: string,
  granularity: ScreenActivityGranularity = 'day',
): Promise<ScreenActivity> {
  return apiGet<ScreenActivity>(
    `/analytics/screens/${encodeURIComponent(screenId)}/activity`,
    { query: { granularity } },
  );
}

export interface ProofOfPlayPage {
  items: PlayEvent[];
  nextCursor: string | null;
}

export interface ProofOfPlayQuery extends ProofOfPlayFilter {
  cursor?: string;
  pageSize?: number;
}

/**
 * Fetch one page of proof-of-play events (JSON).
 */
export function getProofOfPlay(query: ProofOfPlayQuery = {}): Promise<ProofOfPlayPage> {
  const q: Record<string, string | number | undefined> = {
    format: 'json',
    from: query.from,
    to: query.to,
    screenId: query.screenId,
    designId: query.designId,
    cursor: query.cursor,
    pageSize: query.pageSize,
  };
  return apiGet<ProofOfPlayPage>('/analytics/proof-of-play', { query: q });
}

/**
 * Build a fully-qualified URL for a CSV export. Includes the current
 * access-token and active-org headers as query params so the browser can
 * open the URL in a new tab / trigger a download without ajax-streaming
 * through JS.
 *
 * We intentionally do NOT put the token in the URL — instead this returns
 * the URL, and the caller kicks off the request via a hidden `<a download>`
 * so the browser uses cookies / auth headers. The UI uses `fetch` + blob()
 * for authenticated downloads when headers are needed; see the
 * `downloadProofOfPlayCsv` helper below.
 */
export function proofOfPlayCsvUrl(filter: ProofOfPlayFilter): string {
  const url = new URL(env.apiBaseUrl + '/analytics/proof-of-play');
  url.searchParams.set('format', 'csv');
  if (filter.from) url.searchParams.set('from', filter.from);
  if (filter.to) url.searchParams.set('to', filter.to);
  if (filter.screenId) url.searchParams.set('screenId', filter.screenId);
  if (filter.designId) url.searchParams.set('designId', filter.designId);
  return url.toString();
}

/**
 * Fetch the CSV with the current auth headers and trigger a browser
 * download. Returns the number of bytes pulled so callers can show a toast.
 */
export async function downloadProofOfPlayCsv(
  filter: ProofOfPlayFilter,
): Promise<number> {
  const url = proofOfPlayCsvUrl(filter);
  const { accessToken, activeOrgId } = useAuthStore.getState();
  const headers: Record<string, string> = {
    Accept: 'text/csv',
  };
  if (accessToken) headers['Authorization'] = 'Bearer ' + accessToken;
  if (activeOrgId) headers['X-Org-Id'] = activeOrgId;

  const response = await fetch(url, { method: 'GET', headers });
  if (!response.ok) {
    throw new Error(
      'CSV export failed: ' + String(response.status) + ' ' + response.statusText,
    );
  }

  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = 'proof-of-play.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
  return blob.size;
}
