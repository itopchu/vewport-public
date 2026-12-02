/**
 * API key domain types shared between API, web, and integration plugins
 * (Odoo, WordPress) AND external AI agents (P3 — agent-buildable Vewport).
 *
 * Keys are issued per-organization and inherit the creating member's org role.
 * READ access to org resources (screens, designs, media, playlists, schedules)
 * needs only a valid key (role-gated as before). WRITE / publish actions
 * additionally require an explicit {@link ApiKeyScope} — so a key with no scopes
 * stays read-only (the historical behaviour; zero regression for existing keys).
 */

/**
 * P3 — the write/publish capabilities a key can grant an external agent. Reads
 * are NOT scope-gated (a valid key + the creator's role suffice, as before), so
 * the set is intentionally write-only. Enforced by `ScopesGuard` ONLY for
 * X-API-Key requests; first-party JWT/web requests bypass scope checks.
 */
export type ApiKeyScope =
  | 'widgets:write'
  | 'media:write'
  | 'designs:write'
  | 'playlists:write'
  | 'compositions:write'
  | 'screens:write'
  | 'screens:publish';

/** All assignable scopes, for validation + the mint UI picker. */
export const API_KEY_SCOPES: readonly ApiKeyScope[] = [
  'widgets:write',
  'media:write',
  'designs:write',
  'playlists:write',
  'compositions:write',
  'screens:write',
  'screens:publish',
] as const;

export interface ApiKey {
  id: string;
  organizationId: string;
  name: string;
  /** First 12 chars of the full key — safe to display for identification. */
  prefix: string;
  /**
   * The write/publish scopes this key grants (P3). Empty array ⇒ read-only
   * (the legacy default). Validated against {@link API_KEY_SCOPES}.
   */
  scopes: ApiKeyScope[];
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  createdByUserId: string;
}

export interface CreateApiKeyRequest {
  name: string;
  /** Optional write/publish scopes to grant (P3). Omit/empty ⇒ read-only. */
  scopes?: ApiKeyScope[];
}

/**
 * Response body returned by POST /v1/api-keys. The `key` field is the full
 * plaintext key (format: `sc_live_<28-char-base64url>`) and is only ever
 * returned once — it cannot be retrieved later. The API stores only a
 * SHA-256 hash of the key.
 */
export interface CreateApiKeyResponse extends ApiKey {
  key: string;
}

export interface ListApiKeysResponse {
  apiKeys: ApiKey[];
}

export const API_KEY_PREFIX = 'sc_live_' as const;
export const API_KEY_INVALID_CODE = 'API_KEY_INVALID' as const;
