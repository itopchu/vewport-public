import { Module } from '@nestjs/common';
import { AuthPairCacheService } from './auth-pair-cache.service';

/**
 * Auth-pair cache (SECURITY.md I-32) — deliberately NOT `@Global` (CLAUDE.md:
 * only Config/TypeOrm/Throttler are). Imported explicitly by the modules whose
 * services read or invalidate the cache: `UsersModule` (JwtStrategy user half +
 * token-version/ban/delete invalidation), `OrganizationsModule` (TenantGuard
 * membership half + membership-write invalidation), and `AdminModule`
 * (org-suspension org-wide invalidation). The underlying REDIS_CLIENT comes
 * from the global RedisModule, so this module has no imports of its own.
 */
@Module({
  providers: [AuthPairCacheService],
  exports: [AuthPairCacheService],
})
export class AuthPairModule {}
