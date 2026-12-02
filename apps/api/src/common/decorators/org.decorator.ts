import {
  createParamDecorator,
  ExecutionContext,
  InternalServerErrorException,
} from '@nestjs/common';
import type { Request } from 'express';
import '../types/tenant-request';

export const Org = createParamDecorator((_data: unknown, ctx: ExecutionContext): string => {
  const req = ctx.switchToHttp().getRequest<Request>();
  if (!req.orgId) {
    throw new InternalServerErrorException(
      '@Org() decorator requires TenantGuard to run on the route',
    );
  }
  return req.orgId;
});
