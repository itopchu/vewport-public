import type { OrgRole } from '@vewport/shared-types';
import type { Membership } from '../../modules/organizations/entities/membership.entity';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      orgId?: string;
      orgRole?: OrgRole;
      membership?: Membership;
      /**
       * Active site (location) id, set by SiteGuard on site-scoped routes after
       * validating it belongs to `orgId`. Read via the `@Site()` decorator.
       * Resolves from the `X-Site-Id` header, or the org's default site when the
       * header is absent.
       */
      siteId?: string;
      /** Set by ApiKeyGuard when a request authenticates via X-API-Key. */
      apiKeyId?: string;
      /**
       * Set by ApiKeyGuard to the key's granted write/publish scopes (P3).
       * Read by ScopesGuard ONLY for key-auth requests; a JWT/web request has
       * no `apiKeyId`, so ScopesGuard bypasses the check entirely.
       */
      apiKeyScopes?: string[];
    }
  }
}

export {};
