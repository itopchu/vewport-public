import type { SavedDataSourceSummary } from '@vewport/shared-types';
import { apiDelete, apiGet, apiPost } from './api-client';

/**
 * P1c managed-auth — saved data-source registry FE client. A saved source can
 * point at an authenticated endpoint; the secret is write-only (never returned).
 * A widget references the source by id (`DataSourceConfig.dataSourceId`); the
 * proxy resolves it server-side.
 */

export interface CreateSavedDataSourceInput {
  name: string;
  kind: 'sheet' | 'csv' | 'json';
  url: string;
  rowsPath?: string;
  hasHeader?: boolean;
  maxRows?: number;
  authType?: 'none' | 'bearer' | 'header';
  authHeaderName?: string;
  secret?: string;
}

export async function listSavedDataSources(): Promise<SavedDataSourceSummary[]> {
  return apiGet<SavedDataSourceSummary[]>('/data-sources');
}

export async function createSavedDataSource(
  input: CreateSavedDataSourceInput,
): Promise<SavedDataSourceSummary> {
  return apiPost<SavedDataSourceSummary>('/data-sources', input);
}

export async function deleteSavedDataSource(id: string): Promise<void> {
  await apiDelete(`/data-sources/${id}`);
}
