import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedAdmin } from '../types/authenticated-admin';

/**
 * Resolves the {@link AuthenticatedAdmin} that {@link AdminJwtStrategy} placed
 * on `req.user`. Used by the admin controllers exactly like the tenant
 * `@CurrentUser()` — `admin.id` / `admin.email` feed the platform audit log.
 */
export const CurrentAdmin = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedAdmin => {
    const req = ctx
      .switchToHttp()
      .getRequest<Request & { user?: AuthenticatedAdmin }>();
    return req.user as AuthenticatedAdmin;
  },
);
