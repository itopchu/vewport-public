import {
  createParamDecorator,
  ExecutionContext,
  InternalServerErrorException,
} from '@nestjs/common';
import type { Request } from 'express';
import '../types/tenant-request';

/**
 * Resolves the active site (location) id set by {@link SiteGuard}. Mirrors
 * `@Org()`: the guard validates the site belongs to the request's organization
 * (or falls back to the org's default site) and stashes it on `req.siteId`.
 */
export const Site = createParamDecorator((_data: unknown, ctx: ExecutionContext): string => {
  const req = ctx.switchToHttp().getRequest<Request>();
  if (!req.siteId) {
    throw new InternalServerErrorException(
      '@Site() decorator requires SiteGuard to run on the route',
    );
  }
  return req.siteId;
});
