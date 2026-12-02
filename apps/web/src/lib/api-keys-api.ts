import type {
  ApiKey,
  ApiKeyScope,
  CreateApiKeyResponse,
} from '@vewport/shared-types';
import { apiDelete, apiGet, apiPost } from './api-client';

export interface ListApiKeysOptions {
  includeRevoked?: boolean;
}

export interface ListApiKeysResponse {
  apiKeys: ApiKey[];
}

export async function listApiKeys(
  options: ListApiKeysOptions = {},
): Promise<ApiKey[]> {
  const res = await apiGet<ListApiKeysResponse>('/api-keys', {
    query: options.includeRevoked ? { includeRevoked: 'true' } : undefined,
  });
  return res.apiKeys;
}

export async function createApiKey(input: {
  name: string;
  scopes?: ApiKeyScope[];
}): Promise<CreateApiKeyResponse> {
  return apiPost<CreateApiKeyResponse>('/api-keys', {
    name: input.name,
    scopes: input.scopes ?? [],
  });
}

export async function revokeApiKey(id: string): Promise<void> {
  await apiDelete('/api-keys/' + encodeURIComponent(id));
}
