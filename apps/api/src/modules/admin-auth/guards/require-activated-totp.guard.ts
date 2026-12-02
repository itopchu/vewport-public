import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedAdmin } from '../types/authenticated-admin';

/**
 * Server-side enforcement of MANDATORY admin TOTP. Runs AFTER
 * {@link AdminAuthGuard} (which populates `req.user`) and rejects any request
 * whose token is a pre-TOTP `enroll` token (`pendingTotp === true`).
 *
 * This is the real control behind "mandatory TOTP" — the console UI redirect
 * is cosmetic. A freshly-seeded/created admin (totpEnabled=false) receives a
 * restricted token that can ONLY reach the TOTP enroll/activate + profile
 * endpoints (which deliberately omit this guard); it is refused on every
 * privileged data/moderation/account-management route until TOTP is armed.
 */
@Injectable()
export class RequireActivatedTotpGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context
      .switchToHttp()
      .getRequest<Request & { user?: AuthenticatedAdmin }>();
    const admin = req.user;
    if (!admin || admin.pendingTotp) {
      throw new ForbiddenException(
        'Two-factor authentication must be enabled before using the admin console',
      );
    }
    return true;
  }
}
