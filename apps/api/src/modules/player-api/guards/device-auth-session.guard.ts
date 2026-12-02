import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  PairingService,
  type DeviceAuthSession,
} from '../../pairing/pairing.service';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /**
       * The resolved device-claim session (TV sign-in flow) plus the raw
       * Bearer it arrived on — the bind handler revokes exactly that token
       * once the bind succeeds.
       */
      deviceAuth?: DeviceAuthSession & { sessionToken: string };
    }
  }
}

/**
 * Authenticates the TWO post-approval device-auth endpoints (`GET
 * /player/device-auth/screens`, `POST /player/device-auth/bind`) against the
 * short-lived device-claim session minted at approval.
 *
 * This is deliberately NOT a user credential: the session resolves to an
 * `{ organizationId, userId }` pin held in Redis (hashed-token lookup, hard
 * TTL, revoked at bind), and those two endpoints are the ONLY surface it can
 * reach — a leaked session token can enumerate unpaired screen names for a few
 * minutes or bind one display into the approver's org, and nothing else.
 * SECURITY.md I-38.
 */
@Injectable()
export class DeviceAuthSessionGuard implements CanActivate {
  private readonly logger = new Logger(DeviceAuthSessionGuard.name);

  constructor(private readonly pairing: PairingService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const authHeader = request.headers.authorization;
    if (!authHeader || typeof authHeader !== 'string') {
      throw new UnauthorizedException('Missing device session token');
    }
    const [scheme, token] = authHeader.split(' ');
    if (scheme !== 'Bearer' || !token) {
      throw new UnauthorizedException('Invalid authorization header');
    }

    const session = await this.pairing.resolveDeviceAuthSession(token);
    if (!session) {
      this.logger.warn('Rejected unknown/expired device-auth session token');
      throw new UnauthorizedException(
        'Device session is invalid or has expired. Start the sign-in again on the screen.',
      );
    }

    request.deviceAuth = { ...session, sessionToken: token };
    return true;
  }
}
