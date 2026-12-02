import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { OrgRole } from '@vewport/shared-types';
import { ROLES_KEY } from '../decorators/roles.decorator';
import '../types/tenant-request';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<OrgRole[] | undefined>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!required || required.length === 0) {
      return true;
    }

    const req = context.switchToHttp().getRequest<Request>();
    const role = req.orgRole;
    if (!role) {
      throw new ForbiddenException(
        'No organization role resolved — TenantGuard must run before RolesGuard',
      );
    }

    if (!required.includes(role)) {
      throw new ForbiddenException(
        'Role "' + role + '" is not permitted (requires one of: ' + required.join(', ') + ')',
      );
    }
    return true;
  }
}
