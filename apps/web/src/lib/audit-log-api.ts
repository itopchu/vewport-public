import type {
  AuditLogEntry,
  PaginatedResult,
} from '@vewport/shared-types';
import { apiGetPaginated } from './api-client';

/**
 * Vewport audit-log API client.
 *
 * Mirrors the read-only route mounted on `AuditLogController`
 * (`apps/api/src/modules/audit-log/audit-log.controller.ts`):
 *
 *   GET /audit-log?page=&pageSize=
 *
 * The endpoint is OWNER/ADMIN-only and org-scoped; rows come back
 * newest-first inside a `{ success, data, meta }` envelope, so we use
 * the meta-aware {@link apiGetPaginated} helper to keep the pagination
 * metadata the standard `apiGet` wrapper would otherwise discard.
 */

export interface ListAuditLogParams {
  page?: number;
  pageSize?: number;
}

const BASE = '/audit-log';

/**
 * Lists people-action audit entries for the active organization,
 * newest-first, paginated.
 */
export function listAuditLog(
  params: ListAuditLogParams = {},
): Promise<PaginatedResult<AuditLogEntry>> {
  return apiGetPaginated<AuditLogEntry>(BASE, {
    query: {
      page: params.page,
      pageSize: params.pageSize,
    },
  });
}
