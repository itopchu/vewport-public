import type {
  ScheduleContentType,
  ScheduleOccupancy,
  ScheduleRecurrence,
  ScheduleRule,
  ScheduleTargetType,
  ScreenContentPayload,
  TransitionConfig,
} from '@vewport/shared-types';
import type { ApiErrorResponse, ApiResponse } from '@vewport/shared-types';
import { ApiError, apiDelete, apiGet, apiPatch, apiPost, refreshAccessToken } from './api-client';
import { useAuthStore } from '@/stores/authStore';
import { env } from './env';

export interface ListSchedulesParams {
  pageSize?: number;
  cursor?: string;
  q?: string;
  targetType?: ScheduleTargetType;
  targetId?: string;
  contentType?: ScheduleContentType;
  contentId?: string;
}

export interface ListSchedulesResponse {
  data: ScheduleRule[];
  meta: { nextCursor: string | null; hasMore: boolean; pageSize: number };
}

export interface CreateScheduleBody {
  name: string;
  targetType: ScheduleTargetType;
  targetId: string;
  contentType: ScheduleContentType;
  /**
   * Content target id. Required for PLAYLIST / LIVESTREAM; omit it for a
   * SLEEP schedule (a content-less window that blanks the screen) — the
   * API fills a zero-UUID sentinel when it is absent.
   */
  contentId?: string;
  recurrence: ScheduleRecurrence;
  startsAt?: string | null;
  endsAt?: string | null;
  startTimeOfDay?: string | null;
  endTimeOfDay?: string | null;
  daysOfWeek?: number[];
  monthlyDayOfMonth?: number | null;
  /**
   * MONTHLY last-day-of-month lift. When true the rule fires on the last
   * calendar day of the month and `monthlyDayOfMonth` must be null. Mutually
   * exclusive with `monthlyDayOfMonth`.
   */
  monthlyLastDayOfMonth?: boolean;
  /**
   * IANA timezone override for this rule's recurring day-parting (one of
   * {@link SUPPORTED_TIMEZONES}). Null / omitted inherits the org timezone.
   */
  timezone?: string | null;
  priority?: number;
}

export interface ActiveContentResponse {
  payload: ScreenContentPayload | null;
  scheduleId: string | null;
  nextBoundaryAt: string | null;
}

// Resolved-occupancy shapes are canonical in `@vewport/shared-types` (the API
// returns them verbatim); re-export here so schedule UI callers keep importing
// from this cluster's api-client without re-declaring the cross-boundary type.
export type {
  ScheduleOccupancy,
  ScheduleOccupancyDay,
  ScheduleOccupancySegment,
} from '@vewport/shared-types';

function qs(params: Record<string, string | number | undefined>): string {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') s.set(k, String(v));
  }
  const out = s.toString();
  return out ? '?' + out : '';
}

export async function listSchedules(
  params: ListSchedulesParams = {},
): Promise<ListSchedulesResponse> {
  return apiGet<ListSchedulesResponse>(
    '/schedules' +
      qs({
        pageSize: params.pageSize,
        cursor: params.cursor,
        q: params.q,
        targetType: params.targetType,
        targetId: params.targetId,
        contentType: params.contentType,
        contentId: params.contentId,
      }),
  );
}

export async function getSchedule(id: string): Promise<ScheduleRule> {
  return apiGet<ScheduleRule>('/schedules/' + id);
}

export async function createSchedule(body: CreateScheduleBody): Promise<ScheduleRule> {
  return apiPost<ScheduleRule>('/schedules', body);
}

export async function updateSchedule(
  id: string,
  body: Partial<CreateScheduleBody>,
): Promise<ScheduleRule> {
  return apiPatch<ScheduleRule>('/schedules/' + id, body);
}

export async function deleteSchedule(id: string): Promise<void> {
  await apiDelete('/schedules/' + id);
}

export async function listSchedulesForScreen(screenId: string): Promise<ScheduleRule[]> {
  return apiGet<ScheduleRule[]>('/screens/' + screenId + '/schedules');
}

/**
 * Resolved weekly occupancy for one screen: the winning schedule per interval
 * across the 7-day week starting `weekStart` (`YYYY-MM-DD`), computed server-
 * side by the same resolver players use. This is the single source of truth for
 * the calendar so the grid matches what actually plays.
 */
export async function getScheduleOccupancy(
  screenId: string,
  weekStart: string,
): Promise<ScheduleOccupancy> {
  return apiGet<ScheduleOccupancy>(
    '/schedules/occupancy' + qs({ screenId, weekStart }),
  );
}

export async function getActiveContentForScreen(
  screenId: string,
): Promise<ActiveContentResponse> {
  return apiGet<ActiveContentResponse>('/screens/' + screenId + '/active-content');
}

// TransitionConfig re-export for convenience in UI callers.
export type { TransitionConfig };

export interface ImportSchedulesResult {
  imported: number;
  ids: string[];
}

/**
 * Send a multipart/form-data upload of an .ics file to `POST /schedules/import`.
 * Every produced schedule targets `targetScreenId` with `contentDesignId` as
 * the driven design. The browser sets the Content-Type + boundary for us; we
 * only attach auth headers. 401 responses transparently refresh + retry.
 */
export async function importSchedulesIcs(
  file: File,
  targetScreenId: string,
  contentDesignId: string,
): Promise<ImportSchedulesResult> {
  const { accessToken, activeOrgId } = useAuthStore.getState();
  if (!accessToken) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'No access token available.', null);
  }
  return sendImport(file, targetScreenId, contentDesignId, accessToken, activeOrgId)
    .catch(async (error: unknown) => {
      if (error instanceof ApiError && error.status === 401) {
        const refreshed = await refreshAccessToken();
        if (!refreshed) throw error;
        const { activeOrgId: retryOrgId } = useAuthStore.getState();
        return sendImport(file, targetScreenId, contentDesignId, refreshed, retryOrgId);
      }
      throw error;
    });
}

async function sendImport(
  file: File,
  targetScreenId: string,
  contentDesignId: string,
  accessToken: string,
  activeOrgId: string | null,
): Promise<ImportSchedulesResult> {
  const url = new URL(env.apiBaseUrl + '/schedules/import');
  url.searchParams.set('targetScreenId', targetScreenId);
  url.searchParams.set('contentDesignId', contentDesignId);

  const headers: Record<string, string> = {
    Authorization: 'Bearer ' + accessToken,
  };
  if (activeOrgId) headers['X-Org-Id'] = activeOrgId;

  const form = new FormData();
  form.append('file', file, file.name);

  const response = await fetch(url.toString(), {
    method: 'POST',
    headers,
    body: form,
    credentials: 'omit',
  });

  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    throw new ApiError(
      response.status,
      'NON_JSON_RESPONSE',
      'Expected JSON, got ' + (contentType || 'unknown'),
      null,
    );
  }
  const payload = (await response.json()) as ApiResponse<ImportSchedulesResult>;
  if (payload.success) {
    return payload.data;
  }
  const errorPayload = (payload as ApiErrorResponse).error;
  throw new ApiError(
    response.status,
    errorPayload.code,
    errorPayload.message,
    errorPayload.details,
  );
}

/**
 * Direct download URL for a single schedule's .ics export. Rendered as the
 * `href` of an anchor with the `download` attribute so the browser attaches
 * the server's `Content-Disposition` filename. Browsers include the auth
 * session only if we hit the same origin — for cross-origin setups the
 * caller should prefer `downloadScheduleIcs` which uses the fetch client.
 */
export function getScheduleIcsUrl(id: string): string {
  return env.apiBaseUrl + '/schedules/' + id + '.ics';
}

/**
 * Fetch the .ics body authenticated and hand back a Blob the caller can
 * wire into an invisible `<a download>` element. This is the safe option
 * across every deployment topology.
 */
export async function downloadScheduleIcs(id: string): Promise<Blob> {
  const { accessToken, activeOrgId } = useAuthStore.getState();
  if (!accessToken) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'No access token available.', null);
  }
  const headers: Record<string, string> = {
    Authorization: 'Bearer ' + accessToken,
    Accept: 'text/calendar',
  };
  if (activeOrgId) headers['X-Org-Id'] = activeOrgId;

  const url = env.apiBaseUrl + '/schedules/' + id + '.ics';
  const response = await fetch(url, { method: 'GET', headers, credentials: 'omit' });
  if (!response.ok) {
    throw new ApiError(
      response.status,
      'EXPORT_FAILED',
      'Could not download schedule .ics (HTTP ' + response.status + ')',
      null,
    );
  }
  return response.blob();
}
