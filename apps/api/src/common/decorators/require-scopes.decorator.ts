import { SetMetadata, type CustomDecorator } from '@nestjs/common';
import type { ApiKeyScope } from '@vewport/shared-types';

export const REQUIRE_SCOPES_KEY = 'requireScopes';

/**
 * P3 — declare the API-key scope(s) an endpoint requires. Enforced by
 * {@link ScopesGuard} ONLY for X-API-Key requests; first-party JWT/web requests
 * (no `apiKeyId`) bypass the check. Place on a handler whose mutating action an
 * external agent may invoke, alongside `@Roles(...)` (a write needs BOTH the
 * creator's org role AND the key scope).
 */
export const RequireScopes = (
  ...scopes: ApiKeyScope[]
): CustomDecorator<typeof REQUIRE_SCOPES_KEY> =>
  SetMetadata(REQUIRE_SCOPES_KEY, scopes);
