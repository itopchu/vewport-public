import {
  createParamDecorator,
  ExecutionContext,
  InternalServerErrorException,
} from '@nestjs/common';
import type { Request } from 'express';
import type { Membership } from '../../modules/organizations/entities/membership.entity';
import '../types/tenant-request';

export const CurrentMembership = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): Membership => {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (!req.membership) {
      throw new InternalServerErrorException(
        '@CurrentMembership() decorator requires TenantGuard to run on the route',
      );
    }
    return req.membership;
  },
);
