import {
  createParamDecorator,
  ExecutionContext,
  InternalServerErrorException,
} from '@nestjs/common';
import type { Request } from 'express';
import { Screen } from '../../screens/entities/screen.entity';

/**
 * Parameter decorator returning the authenticated {@link Screen} attached to
 * the request by {@link ScreenTokenGuard}. Throws if the guard did not run.
 */
export const CurrentScreen = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): Screen => {
    const request = ctx.switchToHttp().getRequest<Request>();
    if (!request.screen) {
      throw new InternalServerErrorException(
        'CurrentScreen decorator used without ScreenTokenGuard',
      );
    }
    return request.screen;
  },
);
