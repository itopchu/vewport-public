import {
  BadRequestException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  PipeTransform,
  Scope,
} from '@nestjs/common';
import { REQUEST } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import type { Request } from 'express';
import { Repository } from 'typeorm';
import { Screen } from '../entities/screen.entity';

/**
 * Resolves a screen path parameter that may be EITHER a canonical UUID
 * OR a human-readable slug (e.g. `lobby-A7K3`) to the screen's UUID.
 *
 * The pipe is REQUEST-scoped so it can read `req.orgId` (set by
 * `TenantGuard` before pipes run) and constrain the slug lookup to the
 * caller's organization. Two consequences of that scope:
 *
 *   1. Privacy — a slug that exists in another org is indistinguishable
 *      from a slug that does not exist at all; both yield a canonical
 *      404 with no identifier in the message.
 *   2. Anti-rebind — once a slug is freed in Org A (via rename), Org B
 *      cannot claim that slug to take over Org A's old URL: the lookup
 *      is org-scoped, so each org has its own slug namespace.
 *
 * UUIDs pass through unchanged. Tenant + ownership enforcement on the
 * resolved id is still the service's responsibility (via
 * `findOne(orgId, id, ownership)`), which throws the same canonical 404
 * shape on a tenant miss.
 */
@Injectable({ scope: Scope.REQUEST })
export class ScreenIdPipe implements PipeTransform<string, Promise<string>> {
  // Slug grammar accepted on the wire (matches what `utils/slug.util.ts`
  // can produce):
  //   - alphanumeric runs separated by single dashes
  //   - MIXED CASE allowed — `buildScreenSlug()` appends an UPPERCASE
  //     Crockford suffix to a lowercased stem, e.g. `lobby-A7K3`. A
  //     lowercase-only pattern here would 400 every link the dashboard
  //     renders for an auto-generated slug.
  //   - no leading/trailing dashes, no consecutive dashes
  //   - capped at 64 chars (matches the entity column length)
  //
  // Lookups are case-sensitive (default Postgres text collation), so
  // `lobby-A7K3` and `lobby-a7k3` are distinct identifiers. We do not
  // auto-fold case — the URL must match what is stored.
  private static readonly SLUG_PATTERN = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;

  constructor(
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
    @Inject(REQUEST) private readonly req: Request & { orgId?: string },
  ) {}

  async transform(value: string): Promise<string> {
    if (typeof value !== 'string' || value.length === 0) {
      throw new BadRequestException('Screen identifier is required');
    }
    if (isUUID(value)) {
      return value;
    }
    if (value.length > 64 || !ScreenIdPipe.SLUG_PATTERN.test(value)) {
      throw new BadRequestException(
        'Screen identifier must be a UUID or a valid slug',
      );
    }
    const orgId = this.req.orgId;
    if (!orgId) {
      // Guard against accidental mounting on a route that lacks
      // TenantGuard — better to fail loudly than to fall back to a
      // global lookup that would re-introduce the cross-tenant leak.
      throw new InternalServerErrorException(
        'ScreenIdPipe requires TenantGuard to run before pipes',
      );
    }
    const row = await this.screenRepo.findOne({
      where: { slug: value, organizationId: orgId },
      select: { id: true },
    });
    if (!row) {
      // No identifier in the message — keeps the 404 indistinguishable
      // from the service-side tenant-miss 404 (see screens.service
      // findOne) and from a cross-org slug existing elsewhere.
      throw new NotFoundException('Screen not found in this organization');
    }
    return row.id;
  }
}
