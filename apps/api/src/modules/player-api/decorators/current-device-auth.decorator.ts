import {
  createParamDecorator,
  ExecutionContext,
  InternalServerErrorException,
} from '@nestjs/common';
import type { Request } from 'express';
import type { DeviceAuthSession } from '../../pairing/pairing.service';

/**
 * Injects the device-claim session the {@link DeviceAuthSessionGuard} attached
 * to the request (plus the raw Bearer, so the bind handler can revoke it).
 * Throwing (not returning undefined) on a missing session keeps a
 * mis-composed route (decorator without the guard) loudly broken instead of
 * silently unauthenticated.
 */
export const CurrentDeviceAuth = createParamDecorator(
  (
    _data: unknown,
    ctx: ExecutionContext,
  ): DeviceAuthSession & { sessionToken: string } => {
    const request = ctx.switchToHttp().getRequest<Request>();
    if (!request.deviceAuth) {
      throw new InternalServerErrorException(
        'Device-auth session missing — route must be guarded by DeviceAuthSessionGuard',
      );
    }
    return request.deviceAuth;
  },
);
