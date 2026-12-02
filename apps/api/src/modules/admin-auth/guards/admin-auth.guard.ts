import { Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { AuthenticatedAdmin } from '../types/authenticated-admin';

/**
 * Gate for every platform-admin route. Runs the `admin-jwt` passport strategy
 * (separate secret + `aud: vewport-admin`), so it accepts ONLY admin-identity
 * tokens — a valid tenant token is rejected here. Pair it with
 * {@link CfAccessGuard} on the controllers so a request must clear BOTH the
 * Cloudflare edge (email OTP) and the app admin session.
 */
@Injectable()
export class AdminAuthGuard extends AuthGuard('admin-jwt') {
  handleRequest<TUser = AuthenticatedAdmin>(
    err: Error | null,
    user: TUser | false,
    info: unknown,
  ): TUser {
    if (err) {
      throw err;
    }
    if (!user) {
      const reason =
        info instanceof Error ? info.message : 'Invalid or expired admin token';
      throw new UnauthorizedException(reason);
    }
    return user;
  }
}
