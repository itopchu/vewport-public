import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import { SystemRole } from '@vewport/shared-types';
import type { AuthenticatedUser } from '../../modules/auth/types/authenticated-user';

/**
 * Platform-level elevation gate for the owner admin console. Runs AFTER
 * JwtAuthGuard (which populates `req.user`), and 403s anyone whose
 * `systemRole` is not SUPER_ADMIN — independent of org membership/role.
 */
@Injectable()
export class SystemRoleGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context
      .switchToHttp()
      .getRequest<Request & { user?: AuthenticatedUser }>();
    const user = req.user;
    if (!user || user.systemRole !== SystemRole.SUPER_ADMIN) {
      throw new ForbiddenException('Platform administrator access required');
    }
    return true;
  }
}
